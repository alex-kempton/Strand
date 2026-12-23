use std::cell::Cell;
use std::fs;
use std::path::Path;
use std::sync::Once;

use git2::build::{CheckoutBuilder, CloneLocal, RepoBuilder};
use git2::{
    Commit, Cred, CredentialType, ErrorCode, FetchOptions, Index, IndexEntry, IndexTime,
    PushOptions, RemoteCallbacks, Repository, RepositoryInitMode, RepositoryInitOptions,
};
use serde::{Deserialize, Serialize};

use crate::error::{msg, Result};
use crate::check::{check_address, check_frozen, check_project, same_settings};
use crate::merge::{self, Conflict, Files, Resolution};
use crate::project::{create_private_dir, entry_id, Project, BRANCH, REMOTE_BRANCH};

#[derive(Clone, Deserialize)]
pub struct Credentials {
    pub username: String,
    pub password: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum SyncOutcome {
    Done { received: usize, sent: usize, notices: Vec<String> },
    /// Nothing was changed. Call `sync` again with a resolution for each.
    Conflicts { conflicts: Vec<Conflict> },
}

impl Project {
    /// Copy a shared project onto this computer.
    pub fn clone_from(url: &str, root: &Path, creds: Option<&Credentials>) -> Result<Self> {
        allow_shared_folders();
        check_address(url.trim())?;
        if root.exists() && fs::read_dir(root)?.next().is_some() {
            return msg("That folder is not empty. Choose a new or empty folder.");
        }
        let existed = root.exists();
        let result = Self::clone_into(url.trim(), root, creds);
        if result.is_err() {
            // The folder was missing or empty before, so only our files go.
            let _ = fs::remove_dir_all(root);
            if existed {
                let _ = fs::create_dir(root);
            }
        }
        result
    }

    fn clone_into(url: &str, root: &Path, creds: Option<&Credentials>) -> Result<Self> {
        create_private_dir(root)?;
        let mut fetch = FetchOptions::new();
        fetch.remote_callbacks(callbacks(creds));
        let mut no_checkout = CheckoutBuilder::new();
        no_checkout.dry_run();
        let repo = RepoBuilder::new()
            .fetch_options(fetch)
            .with_checkout(no_checkout)
            // Fetch properly from folders too, rather than copying their files.
            .clone_local(CloneLocal::None)
            .clone(url, root)?;
        {
            // Look at what arrived before writing any of it to disk.
            let Ok(theirs) = repo.find_reference(REMOTE_BRANCH) else {
                return msg("There is no Strand project at that location.");
            };
            let theirs = theirs.peel_to_commit()?;
            let files = merge::list(&theirs.tree()?)?;
            check_project(&repo, &files)?;
            repo.reference(BRANCH, theirs.id(), true, "clone")?;
            repo.set_head(BRANCH)?;
            repo.checkout_head(Some(CheckoutBuilder::new().force()))?;
        }
        Ok(Project { root: root.to_path_buf(), repo })
    }

    /// Set where this project is shared: a git URL, or a folder (such as a
    /// network drive). An empty folder is prepared for sharing.
    pub fn connect(&self, target: &str) -> Result<()> {
        allow_shared_folders();
        let target = target.trim();
        if target.is_empty() {
            return msg("Enter a repository address or a shared folder.");
        }
        check_address(target)?;
        let folder = Path::new(target);
        if folder.is_dir() && Repository::open_bare(folder).is_err() {
            if fs::read_dir(folder)?.next().is_some() {
                return msg("That folder already has other files in it. Choose an empty folder.");
            }
            Repository::init_opts(
                folder,
                RepositoryInitOptions::new()
                    .bare(true)
                    .initial_head("main")?
                    // Colleagues share a group; nobody else gets to read it.
                    .mode(RepositoryInitMode::from_bits_retain(0o2770)),
            )?;
        } else if folder.is_absolute() && !folder.exists() {
            return msg("That folder doesn't exist.");
        }
        if self.repo.find_remote("origin").is_ok() {
            self.repo.remote_delete("origin")?;
        }
        self.repo.remote("origin", target)?;
        Ok(())
    }

    pub(crate) fn remote_url(&self) -> Option<String> {
        let remote = self.repo.find_remote("origin").ok()?;
        Some(String::from_utf8_lossy(remote.url_bytes()).into_owned())
    }

    pub(crate) fn unsynced(&self) -> Result<usize> {
        let head = self.repo.refname_to_id(BRANCH)?;
        let mut walk = self.repo.revwalk()?;
        walk.push(head)?;
        if let Ok(theirs) = self.repo.refname_to_id(REMOTE_BRANCH) {
            walk.hide(theirs)?;
        }
        Ok(walk.count())
    }

    /// Whether this copy holds work that exists nowhere else.
    pub fn has_unshared_work(&self) -> Result<bool> {
        Ok(self.remote_url().is_none() || self.unsynced()? > 0)
    }

    /// Fetch colleagues' work, combine it with ours and send the result.
    pub fn sync(
        &self,
        creds: Option<&Credentials>,
        resolutions: &[Resolution],
    ) -> Result<SyncOutcome> {
        allow_shared_folders();
        self.require_me()?;
        let Some(address) = self.remote_url() else {
            return msg("Choose where to share this project first.");
        };
        // The project folder may have been set up by another program.
        check_address(&address)?;
        if self.repo.find_remote("origin")?.pushurl_bytes().is_some() {
            return msg("This project is set to send to a different place than it receives from. Choose the shared location again.");
        }
        self.commit_outside_edits()?;
        // Never send what colleagues' copies would refuse.
        let head = self.repo.find_reference(BRANCH)?.peel_to_commit()?;
        check_project(&self.repo, &merge::list(&head.tree()?)?)?;

        let (mut received, mut sent) = (0, 0);
        let mut notices = Vec::new();
        // Someone may push between our fetch and our push, so try again.
        for _ in 0..5 {
            self.fetch(creds)?;
            let ours = self.repo.find_reference(BRANCH)?.peel_to_commit()?;
            if let Ok(theirs) = self.repo.find_reference(REMOTE_BRANCH) {
                let theirs = theirs.peel_to_commit()?;
                let (ahead, behind) = self.repo.graph_ahead_behind(ours.id(), theirs.id())?;
                sent = sent.max(ahead);
                received += behind;
                if behind > 0 {
                    match self.integrate(&ours, &theirs, ahead == 0, resolutions)? {
                        Integrated::Conflicts(conflicts) => {
                            return Ok(SyncOutcome::Conflicts { conflicts })
                        }
                        Integrated::Done(more) => notices.extend(more),
                    }
                }
                if ahead == 0 {
                    return Ok(SyncOutcome::Done { received, sent, notices });
                }
            } else {
                sent = self.unsynced()?;
            }
            if self.push(creds)? {
                return Ok(SyncOutcome::Done { received, sent, notices });
            }
        }
        msg("Colleagues are syncing at the same moment. Please try again shortly.")
    }

    fn integrate(
        &self,
        ours: &Commit,
        theirs: &Commit,
        fast_forward: bool,
        resolutions: &[Resolution],
    ) -> Result<Integrated> {
        let repo = &self.repo;
        let their_files = merge::list(&theirs.tree()?)?;
        let (info, our_info) = (check_project(repo, &their_files)?, self.info()?);
        if !same_settings(&info, &our_info) {
            return msg("That location holds a different Strand project.");
        }
        let Ok(base) = repo.merge_base(ours.id(), theirs.id()) else {
            return msg("That location holds an unrelated copy of this project.");
        };
        let base_files = merge::list(&repo.find_commit(base)?.tree()?)?;
        let our_files = merge::list(&ours.tree()?)?;
        check_frozen(&base_files, &our_files, &their_files)?;

        if fast_forward {
            self.move_to(theirs)?;
            return Ok(Integrated::Done(Vec::new()));
        }

        let merged = merge::merge(repo, &base_files, &our_files, &their_files, resolutions, |p| {
            self.last_author(theirs, base, p).unwrap_or_else(|| "A colleague".into())
        })?;
        if !merged.conflicts.is_empty() {
            return Ok(Integrated::Conflicts(merged.conflicts));
        }
        let tree = repo.find_tree(write_tree(repo, &merged.files)?)?;
        let sig = self.signature()?;
        let mut message = String::from(MERGE_MESSAGE);
        if !merged.decisions.is_empty() || !merged.notices.is_empty() {
            let said = merged.decisions.iter().map(|(_, what)| what).chain(&merged.notices);
            message = said.map(String::as_str).collect::<Vec<_>>().join("\n");
            // The paths let a code's own history find this decision.
            for (path, _) in &merged.decisions {
                message.push_str(&format!("\n\nDecided: {path}"));
            }
        }
        let id = repo.commit(
            None,
            &sig,
            &sig,
            &message,
            &tree,
            &[ours, theirs],
        )?;
        self.move_to(&repo.find_commit(id)?)?;
        Ok(Integrated::Done(merged.notices))
    }

    /// Update the files on disk first; the branch only moves if that worked.
    fn move_to(&self, commit: &Commit) -> Result<()> {
        self.repo.checkout_tree(commit.as_object(), Some(CheckoutBuilder::new().safe()))?;
        self.repo.reference(BRANCH, commit.id(), true, "sync")?;
        Ok(())
    }

    /// Who last changed `path` between `base` and `tip`.
    fn last_author(&self, tip: &Commit, base: git2::Oid, path: &str) -> Option<String> {
        let mut walk = self.repo.revwalk().ok()?;
        walk.set_sorting(git2::Sort::TOPOLOGICAL | git2::Sort::TIME).ok()?;
        walk.push(tip.id()).ok()?;
        walk.hide(base).ok()?;
        for id in walk.flatten() {
            let commit = self.repo.find_commit(id).ok()?;
            if commit.parent_count() != 1 {
                continue;
            }
            let after = entry_id(&commit.tree().ok()?, Path::new(path));
            let before = entry_id(&commit.parent(0).ok()?.tree().ok()?, Path::new(path));
            if before != after {
                return commit.author().name().ok().map(String::from);
            }
        }
        None
    }

    fn fetch(&self, creds: Option<&Credentials>) -> Result<()> {
        let mut options = FetchOptions::new();
        options.remote_callbacks(callbacks(creds));
        self.repo.find_remote("origin")?.fetch(
            &["+refs/heads/*:refs/remotes/origin/*"],
            Some(&mut options),
            None,
        )?;
        Ok(())
    }

    /// `false` means someone else got there first.
    fn push(&self, creds: Option<&Credentials>) -> Result<bool> {
        let rejected = Cell::new(None);
        let result = {
            let mut callbacks = callbacks(creds);
            callbacks.push_update_reference(|_, status| {
                rejected.set(status.map(String::from));
                Ok(())
            });
            let mut options = PushOptions::new();
            options.remote_callbacks(callbacks);
            self.repo
                .find_remote("origin")?
                .push(&[format!("{BRANCH}:{BRANCH}")], Some(&mut options))
        };
        match result {
            Err(e) if e.code() == ErrorCode::NotFastForward => return Ok(false),
            other => other?,
        }
        match rejected.take() {
            None => Ok(true),
            Some(why) if why.contains("fast") || why.contains("fetch first") || why.contains("lock") => {
                Ok(false)
            }
            Some(why) => msg(format!("The shared location refused your changes: {why}")),
        }
    }
}

/// For merges where nobody had to decide anything; hidden from the history.
pub(crate) const MERGE_MESSAGE: &str = "Combined work with colleagues";

enum Integrated {
    Done(Vec<String>),
    Conflicts(Vec<Conflict>),
}

fn write_tree(repo: &Repository, files: &Files) -> Result<git2::Oid> {
    let mut index = Index::new()?;
    for (path, id) in files {
        index.add(&IndexEntry {
            ctime: IndexTime::new(0, 0),
            mtime: IndexTime::new(0, 0),
            dev: 0,
            ino: 0,
            mode: 0o100644,
            uid: 0,
            gid: 0,
            file_size: 0,
            id: *id,
            flags: 0,
            flags_extended: 0,
            path: path.clone().into_bytes(),
        })?;
    }
    Ok(index.write_tree_to(repo)?)
}

/// Sign in with, in order: what the user typed, their SSH agent, and any
/// credential helper in their own git settings. Never the project's settings,
/// because a helper is a program that would be run.
fn callbacks(creds: Option<&Credentials>) -> RemoteCallbacks<'_> {
    let mut callbacks = RemoteCallbacks::new();
    let mut attempts = 0;
    callbacks.credentials(move |url, username, allowed| {
        attempts += 1;
        // libgit2 asks again after each failure; don't loop forever.
        if attempts > 3 {
            return Err(auth_error());
        }
        if allowed.contains(CredentialType::USERNAME) {
            return Cred::username(username.unwrap_or("git"));
        }
        #[cfg(not(target_os = "ios"))]
        if attempts <= 2 && allowed.contains(CredentialType::SSH_KEY) {
            return Cred::ssh_key_from_agent(username.unwrap_or("git")).map_err(|_| auth_error());
        }
        if attempts == 1 && allowed.contains(CredentialType::USER_PASS_PLAINTEXT) {
            return match creds {
                Some(c) => Cred::userpass_plaintext(&c.username, &c.password),
                None => git2::Config::open_default()
                    .and_then(|config| Cred::credential_helper(&config, url, username))
                    .map_err(|_| auth_error()),
            };
        }
        Err(auth_error())
    });
    callbacks
}

fn auth_error() -> git2::Error {
    git2::Error::new(ErrorCode::Auth, git2::ErrorClass::Http, "sign-in needed")
}

/// Folders on a shared drive usually belong to another user, which libgit2
/// refuses by default. That check guards against settings that run programs;
/// libgit2 runs no hooks and we read credential helpers only from the user's
/// own settings, so it is safe to turn off here.
fn allow_shared_folders() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| unsafe {
        let _ = git2::opts::set_verify_owner_validation(false);
    });
}

