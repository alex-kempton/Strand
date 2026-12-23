use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use git2::{Repository, RepositoryInitOptions, Signature};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use uuid::Uuid;

use crate::check::{check_format, kind, same_settings, valid_colour, Kind};
use crate::error::{msg, Error, Result};
use crate::freeze::{join_pages, plain, sha256_hex};
use crate::merge::{keep_both, merge_text};
use crate::model::*;

pub(crate) const BRANCH: &str = "refs/heads/main";
pub(crate) const REMOTE_BRANCH: &str = "refs/remotes/origin/main";

/// Per-computer data that must never reach git.
const LOCAL: &str = ".strand";

// `-text` stops git rewriting line endings, which would break frozen hashes.
pub(crate) const GITATTRIBUTES: &str = "* -text\n";
pub(crate) const GITIGNORE: &str = ".strand/\n.DS_Store\nThumbs.db\n";

pub struct Project {
    pub(crate) root: PathBuf,
    pub(crate) repo: Repository,
}

#[derive(Debug, Clone, Deserialize)]
pub struct NewSource {
    pub title: String,
    pub pages: Vec<String>,
    pub extractor: String,
}

#[derive(Serialize, Deserialize)]
struct Me {
    coder: Uuid,
}

/// The one JSON style used everywhere, so equal data means equal bytes.
pub(crate) fn to_json(value: &impl Serialize) -> Result<Vec<u8>> {
    let mut bytes = serde_json::to_vec_pretty(value)?;
    bytes.push(b'\n');
    Ok(bytes)
}

/// To the microsecond, always equally long, so that sorting the text sorts by time.
fn precisely_now() -> String {
    let t = time::OffsetDateTime::now_utc();
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:06}Z",
        t.year(),
        u8::from(t.month()),
        t.day(),
        t.hour(),
        t.minute(),
        t.second(),
        t.microsecond()
    )
}

fn now() -> Result<String> {
    let now = time::OffsetDateTime::now_utc().truncate_to_second();
    now.format(&time::format_description::well_known::Rfc3339)
        .map_err(|e| Error::Message(format!("Could not read the clock: {e}")))
}

fn required(value: &str, what: &str) -> Result<String> {
    let value = value.trim();
    if value.is_empty() {
        return msg(format!("Please enter {what}."));
    }
    Ok(value.to_string())
}

impl Project {
    pub fn create(root: &Path, name: &str, coder: &str) -> Result<Self> {
        let name = required(name, "a project name")?;
        let coder = required(coder, "your name")?;
        if root.exists() && fs::read_dir(root)?.next().is_some() {
            return msg("That folder is not empty. Choose a new or empty folder.");
        }
        create_private_dir(root)?;
        let repo = Repository::init_opts(root, RepositoryInitOptions::new().initial_head("main")?)?;
        let project = Project { root: root.to_path_buf(), repo };
        project.write(".gitattributes", GITATTRIBUTES.as_bytes())?;
        project.write(".gitignore", GITIGNORE.as_bytes())?;
        let info = ProjectInfo { format: FORMAT, id: Uuid::new_v4(), name };
        project.write("project.json", &to_json(&info)?)?;
        let me = project.write_new_coder(&coder)?;
        project.commit(
            &[".gitattributes", ".gitignore", "project.json", &format!("coders/{}.json", me.id)],
            "Created the project",
        )?;
        Ok(project)
    }

    pub fn open(root: &Path) -> Result<Self> {
        if !root.join("project.json").is_file() {
            return msg("That folder is not a Strand project.");
        }
        let project = Project { root: root.to_path_buf(), repo: Repository::open(root)? };
        check_format(&project.info()?)?;
        Ok(project)
    }

    // ---- reading -------------------------------------------------------

    pub fn info(&self) -> Result<ProjectInfo> {
        self.read("project.json")
    }

    pub fn me(&self) -> Result<Option<Coder>> {
        let path = self.root.join(LOCAL).join("me.json");
        if !path.exists() {
            return Ok(None);
        }
        let me: Me = serde_json::from_slice(&fs::read(path)?)?;
        let file = format!("coders/{}.json", me.coder);
        if self.root.join(&file).exists() { self.read(&file).map(Some) } else { Ok(None) }
    }

    pub(crate) fn require_me(&self) -> Result<Coder> {
        match self.me()? {
            Some(me) => Ok(me),
            None => msg("Tell Strand who you are in this project first."),
        }
    }

    pub fn snapshot(&self) -> Result<Snapshot> {
        let mut coders: Vec<Coder> = self.read_dir_json("coders")?;
        coders.sort_by_key(|c| c.name.to_lowercase());
        let mut codes: Vec<Code> = self.read_dir_json("codes")?;
        codes.sort_by_key(|c| (c.name.to_lowercase(), c.id));

        let mut sources = Vec::new();
        for id in self.subdirs("sources")? {
            sources.push(self.source(id)?);
        }
        sources.sort_by_key(|s| (s.title.to_lowercase(), s.id));

        let mut codings = Vec::new();
        for source in self.subdirs("codings")? {
            for coder in self.subdirs(&format!("codings/{source}"))? {
                let files: Vec<CodingFile> =
                    self.read_dir_json(&format!("codings/{source}/{coder}"))?;
                codings.extend(files.into_iter().map(|file| Coding { file, source, coder }));
            }
        }
        codings.sort_by_key(|c| (c.source, c.file.start, c.file.end, c.file.id));

        Ok(Snapshot {
            path: self.root.display().to_string(),
            project: self.info()?,
            me: self.me()?.map(|m| m.id),
            coders,
            sources,
            codes,
            codings,
            memos: self.memos()?,
            readings: self.readings()?,
            remote: self.remote_url(),
            unsynced: self.unsynced()?,
        })
    }

    pub fn source(&self, id: Uuid) -> Result<Source> {
        self.read(&format!("sources/{id}/source.json"))
    }

    /// The frozen text, after checking that it still matches its hash.
    pub fn source_text(&self, id: Uuid) -> Result<String> {
        let source = self.source(id)?;
        let bytes = fs::read(self.root.join(format!("sources/{id}/content.txt")))?;
        if sha256_hex(&bytes) != source.sha256 {
            return msg(format!(
                "The frozen text of \u{201c}{}\u{201d} has been changed outside Strand.",
                source.title
            ));
        }
        String::from_utf8(bytes).map_err(|_| Error::Message("The frozen text is not UTF-8.".into()))
    }

    /// Put back frozen files that were edited or deleted outside Strand.
    pub fn restore_sources(&self) -> Result<()> {
        self.repo.checkout_head(Some(
            git2::build::CheckoutBuilder::new().force().path("sources")?,
        ))?;
        Ok(())
    }

    /// Newest first. With `item`, only changes to that code or memo itself.
    pub fn history(&self, item: Option<Uuid>, limit: usize) -> Result<Vec<HistoryEntry>> {
        let mut walk = self.repo.revwalk()?;
        walk.set_sorting(git2::Sort::TIME | git2::Sort::TOPOLOGICAL)?;
        walk.push_head()?;
        let paths = item.map(|id| {
            [format!("codes/{id}.json"), format!("memos/{id}/memo.json"), format!("memos/{id}/text.md")]
        });
        let mut entries = Vec::new();
        for oid in walk {
            let commit = self.repo.find_commit(oid?)?;
            let message = String::from_utf8_lossy(commit.message_bytes()).into_owned();
            if commit.parent_count() > 1 {
                let relevant = match &paths {
                    Some(paths) => paths.iter().any(|p| message.contains(&format!("Decided: {p}"))),
                    None => message != crate::sync::MERGE_MESSAGE,
                };
                if !relevant {
                    continue;
                }
            } else if let Some(paths) = &paths {
                let after = commit.tree()?;
                let before = commit.parent(0).ok().map(|p| p.tree()).transpose()?;
                let changed = paths.iter().map(Path::new).any(|path| {
                    entry_id(&after, path) != before.as_ref().and_then(|t| entry_id(t, path))
                });
                if !changed {
                    continue;
                }
            }
            entries.push(HistoryEntry {
                author: commit.author().name().unwrap_or("Unknown").to_string(),
                message: message.split("\n\nDecided: ").next().unwrap_or("").trim().to_string(),
                time: commit.time().seconds(),
            });
            if entries.len() == limit {
                break;
            }
        }
        Ok(entries)
    }

    // ---- who am I ------------------------------------------------------

    pub fn join_as_new(&self, name: &str) -> Result<Coder> {
        let name = required(name, "your name")?;
        let coders: Vec<Coder> = self.read_dir_json("coders")?;
        if coders.iter().any(|c| c.name.eq_ignore_ascii_case(&name)) {
            return msg("Someone in this project already has that name. Pick them from the list if that is you.");
        }
        let me = self.write_new_coder(&name)?;
        self.commit(&[&format!("coders/{}.json", me.id)], "Joined the project")?;
        Ok(me)
    }

    /// The same person on another computer.
    pub fn join_as_existing(&self, id: Uuid) -> Result<()> {
        let _: Coder = self.read(&format!("coders/{id}.json"))?;
        self.set_me(id)
    }

    fn write_new_coder(&self, name: &str) -> Result<Coder> {
        let coder = Coder { id: Uuid::new_v4(), name: name.to_string() };
        self.write(&format!("coders/{}.json", coder.id), &to_json(&coder)?)?;
        self.set_me(coder.id)?;
        Ok(coder)
    }

    fn set_me(&self, coder: Uuid) -> Result<()> {
        self.write(&format!("{LOCAL}/me.json"), &to_json(&Me { coder })?)
    }

    // ---- sources -------------------------------------------------------

    /// Freeze cleaned text as a new source.
    pub fn add_source(&self, new: NewSource, original: Option<&[u8]>) -> Result<Source> {
        let me = self.require_me()?;
        let title = required(&new.title, "a title")?;
        let (text, pages) = join_pages(&new.pages);
        if text.trim().is_empty() {
            return msg("There is no text to freeze.");
        }
        let id = Uuid::new_v4();
        let dir = format!("sources/{id}");
        let source = Source {
            id,
            title,
            sha256: sha256_hex(text.as_bytes()),
            length: text.chars().count(),
            pages,
            original_sha256: original.map(sha256_hex),
            extractor: new.extractor,
            added_by: me.id,
            added_at: now()?,
        };
        let paths = [format!("{dir}/content.txt"), format!("{dir}/source.json")];
        self.write(&paths[0], text.as_bytes())?;
        self.write(&paths[1], &to_json(&source)?)?;
        if let Some(bytes) = original {
            // Stays on this computer: it may hold details removed from the text.
            let extension = if bytes.starts_with(b"%PDF-") { "pdf" } else { "txt" };
            self.write(&format!("{LOCAL}/originals/{id}.{extension}"), bytes)?;
        }
        self.commit(&[&paths[0], &paths[1]], &format!("Added source \u{201c}{}\u{201d}", source.title))?;
        Ok(source)
    }

    // ---- memos ---------------------------------------------------------

    fn memos(&self) -> Result<Vec<Memo>> {
        let mut memos = Vec::new();
        for id in self.subdirs("memos")? {
            let dir = self.root.join(format!("memos/{id}"));
            // Git leaves nothing behind for a deleted memo, but another program may.
            if dir.join("memo.json").exists() {
                memos.push(self.memo(id)?);
            }
        }
        memos.sort_by_key(|m| (m.info.title.to_lowercase(), m.info.id));
        Ok(memos)
    }

    fn memo(&self, id: Uuid) -> Result<Memo> {
        let text = fs::read(self.root.join(format!("memos/{id}/text.md")))?;
        Ok(Memo {
            info: self.read(&format!("memos/{id}/memo.json"))?,
            text: String::from_utf8_lossy(&text).into_owned(),
        })
    }

    pub fn add_memo(&self, title: &str, text: &str) -> Result<Memo> {
        let me = self.require_me()?;
        let info = MemoInfo {
            id: Uuid::new_v4(),
            title: required(title, "a title")?,
            created_by: me.id,
            created_at: now()?,
        };
        let memo = Memo { info, text: memo_text(text) };
        self.save_memo(&memo, &format!("Added memo \u{201c}{}\u{201d}", memo.info.title))?;
        Ok(memo)
    }

    /// `before` is the text the user started from. If the memo has changed
    /// since (a sync can do that), both sets of edits are kept.
    pub fn update_memo(&self, id: Uuid, title: &str, text: &str, before: &str) -> Result<Memo> {
        self.require_me()?;
        let old = self.memo(id).map_err(|_| Error::Message("That memo no longer exists.".into()))?;
        let mut new = old.clone();
        new.info.title = required(title, "a title")?;
        let (text, before) = (memo_text(text), memo_text(before));
        new.text = if text == before {
            old.text.clone()
        } else if old.text == before {
            text
        } else {
            match merge_text(&before, &text, &old.text)? {
                Some(merged) => merged,
                None => keep_both(&before, &text, &old.text)?,
            }
        };
        if new == old {
            return Ok(new);
        }
        let message = if new.info.title != old.info.title {
            format!(
                "Memo \u{201c}{}\u{201d}: renamed it to \u{201c}{}\u{201d}",
                old.info.title, new.info.title
            )
        } else {
            format!("Edited memo \u{201c}{}\u{201d}", new.info.title)
        };
        // Saving happens while typing; one spell of writing is one entry.
        self.undo_recent_edit(id, &message)?;
        self.save_memo(&new, &message)?;
        Ok(new)
    }

    pub fn delete_memo(&self, id: Uuid) -> Result<()> {
        self.require_me()?;
        let title = self.memo(id)?.info.title;
        fs::remove_dir_all(self.root.join(format!("memos/{id}")))?;
        let paths = [format!("memos/{id}/memo.json"), format!("memos/{id}/text.md")];
        self.commit(&[&paths[0], &paths[1]], &format!("Deleted memo \u{201c}{title}\u{201d}"))
    }

    fn save_memo(&self, memo: &Memo, message: &str) -> Result<()> {
        let paths =
            [format!("memos/{}/memo.json", memo.info.id), format!("memos/{}/text.md", memo.info.id)];
        self.write(&paths[0], &to_json(&memo.info)?)?;
        self.write(&paths[1], memo.text.as_bytes())?;
        self.commit(&[&paths[0], &paths[1]], message)
    }

    /// If the latest commit is the same person's unshared edit of this memo a
    /// moment ago, step back over it so that the next commit replaces it.
    /// Files on disk and the index are untouched.
    fn undo_recent_edit(&self, id: Uuid, message: &str) -> Result<()> {
        const SPELL: i64 = 10 * 60;
        let head = self.repo.head()?.peel_to_commit()?;
        if head.parent_count() != 1 || head.message().ok() != Some(message) {
            return Ok(());
        }
        let age = time::OffsetDateTime::now_utc().unix_timestamp() - head.time().seconds();
        let shared = match self.repo.refname_to_id(REMOTE_BRANCH) {
            Ok(tip) => tip == head.id() || self.repo.graph_descendant_of(tip, head.id())?,
            Err(_) => false,
        };
        let parent = head.parent(0)?;
        let path = format!("memos/{id}/text.md");
        let same_memo =
            entry_id(&head.tree()?, Path::new(&path)) != entry_id(&parent.tree()?, Path::new(&path));
        if (0..SPELL).contains(&age) && !shared && same_memo {
            self.repo.reference(BRANCH, parent.id(), true, "continue editing")?;
        }
        Ok(())
    }

    // ---- codes ---------------------------------------------------------

    pub fn add_code(&self, name: &str, colour: &str, parent: Option<Uuid>) -> Result<Code> {
        let code = Code {
            id: Uuid::new_v4(),
            name: required(name, "a name for the code")?,
            definition: String::new(),
            colour: colour.to_string(),
            parent,
        };
        self.check_code(&code)?;
        self.save_code(&code, &format!("Added code \u{201c}{}\u{201d}", code.name))?;
        Ok(code)
    }

    pub fn update_code(&self, mut code: Code) -> Result<()> {
        code.name = required(&code.name, "a name for the code")?;
        let old: Code = self.read(&format!("codes/{}.json", code.id))?;
        if old == code {
            return Ok(());
        }
        self.check_code(&code)?;
        let mut changed = Vec::new();
        if old.name != code.name {
            changed.push(format!("renamed it to \u{201c}{}\u{201d}", code.name));
        }
        if old.definition != code.definition {
            changed.push(match code.definition.trim() {
                "" => "removed its definition".into(),
                text => format!("changed its definition to \u{201c}{text}\u{201d}"),
            });
        }
        if old.parent != code.parent {
            changed.push("moved it".into());
        }
        if old.colour != code.colour {
            changed.push("changed its colour".into());
        }
        self.save_code(&code, &format!("Code \u{201c}{}\u{201d}: {}", old.name, changed.join(", ")))
    }

    pub fn delete_code(&self, id: Uuid) -> Result<()> {
        let snapshot = self.snapshot()?;
        let Some(code) = snapshot.codes.iter().find(|c| c.id == id) else {
            return msg("That code no longer exists.");
        };
        let uses = snapshot.codings.iter().filter(|c| c.file.code == id).count();
        if uses > 0 {
            return msg(format!(
                "\u{201c}{}\u{201d} is used on {uses} passage(s), so it can't be deleted.",
                code.name
            ));
        }
        if snapshot.codes.iter().any(|c| c.parent == Some(id)) {
            return msg("Move or delete the codes underneath it first.");
        }
        let path = format!("codes/{id}.json");
        fs::remove_file(self.root.join(&path))?;
        self.commit(&[&path], &format!("Deleted code \u{201c}{}\u{201d}", code.name))
    }

    fn check_code(&self, code: &Code) -> Result<()> {
        if !valid_colour(&code.colour) {
            return msg("That is not a valid colour.");
        }
        let codes: Vec<Code> = self.read_dir_json("codes")?;
        let parents: HashMap<Uuid, Option<Uuid>> = codes.iter().map(|c| (c.id, c.parent)).collect();
        let mut above = code.parent;
        while let Some(id) = above {
            if id == code.id {
                return msg("A code can't be placed underneath itself.");
            }
            match parents.get(&id) {
                Some(next) => above = *next,
                None => return msg("The parent code no longer exists."),
            }
        }
        Ok(())
    }

    fn save_code(&self, code: &Code, message: &str) -> Result<()> {
        self.require_me()?;
        let path = format!("codes/{}.json", code.id);
        self.write(&path, &to_json(code)?)?;
        self.commit(&[&path], message)
    }

    // ---- codings -------------------------------------------------------

    /// Apply a code to `start..end`. `quote` is what the user saw selected;
    /// it must match the frozen text exactly.
    pub fn add_coding(
        &self,
        source: Uuid,
        code: Uuid,
        start: usize,
        end: usize,
        quote: &str,
    ) -> Result<Coding> {
        let me = self.require_me()?;
        let code_info: Code = self.read(&format!("codes/{code}.json"))?;
        self.check_quote(source, start, end, quote)?;
        let dir = format!("codings/{source}/{}", me.id);
        let existing: Vec<CodingFile> = self.read_dir_json(&dir)?;
        if existing.iter().any(|c| (c.code, c.start, c.end) == (code, start, end)) {
            return msg("You have already given this passage that code.");
        }
        let file = CodingFile {
            id: Uuid::new_v4(),
            code,
            start,
            end,
            quote: quote.into(),
            created_at: now()?,
        };
        let path = format!("{dir}/{}.json", file.id);
        self.write(&path, &to_json(&file)?)?;
        self.commit(
            &[&path],
            &format!(
                "Coded a passage in \u{201c}{}\u{201d} as \u{201c}{}\u{201d}",
                self.source(source)?.title,
                code_info.name
            ),
        )?;
        Ok(Coding { file, source, coder: me.id })
    }

    /// Remove one of your own codings. Other people's can't be removed.
    pub fn remove_coding(&self, source: Uuid, id: Uuid) -> Result<()> {
        let me = self.require_me()?;
        let path = format!("codings/{source}/{}/{id}.json", me.id);
        if !self.root.join(&path).exists() {
            return msg("You can only remove your own coding.");
        }
        let coding: CodingFile = self.read(&path)?;
        let code: Code = self.read(&format!("codes/{}.json", coding.code))?;
        fs::remove_file(self.root.join(&path))?;
        self.commit(
            &[&path],
            &format!(
                "Removed \u{201c}{}\u{201d} from a passage in \u{201c}{}\u{201d}",
                code.name,
                self.source(source)?.title
            ),
        )
    }

    fn check_quote(&self, source: Uuid, start: usize, end: usize, quote: &str) -> Result<()> {
        let text = self.source_text(source)?;
        let actual: String = text.chars().skip(start).take(end.saturating_sub(start)).collect();
        if actual.trim().is_empty() || actual != quote {
            return msg("The selection doesn't match the frozen text. Please select it again.");
        }
        Ok(())
    }

    // ---- readings ------------------------------------------------------

    fn readings(&self) -> Result<Vec<Reading>> {
        let mut readings = Vec::new();
        for source in self.subdirs("readings")? {
            for coder in self.subdirs(&format!("readings/{source}"))? {
                let files: Vec<ReadingFile> =
                    self.read_dir_json(&format!("readings/{source}/{coder}"))?;
                readings.extend(files.into_iter().map(|file| Reading { file, source, coder }));
            }
        }
        readings.sort_by(|a, b| {
            (&a.file.created_at, a.file.id).cmp(&(&b.file.created_at, b.file.id))
        });
        Ok(readings)
    }

    /// Always a new reading; earlier ones of the same passage stay.
    pub fn add_reading(
        &self,
        source: Uuid,
        start: usize,
        end: usize,
        quote: &str,
        text: &str,
    ) -> Result<Reading> {
        const LONGEST: usize = 100_000;
        let me = self.require_me()?;
        self.check_quote(source, start, end, quote)?;
        let text = required(&plain(text), "a reading")?;
        if text.len() > LONGEST {
            return msg("That is too long for a reading. Write it in a memo instead.");
        }
        let file = ReadingFile {
            id: Uuid::new_v4(),
            start,
            end,
            quote: quote.into(),
            text,
            created_at: precisely_now(),
        };
        let path = format!("readings/{source}/{}/{}.json", me.id, file.id);
        self.write(&path, &to_json(&file)?)?;
        let title = self.source(source)?.title;
        self.commit(&[&path], &format!("Read a passage in \u{201c}{title}\u{201d}"))?;
        Ok(Reading { file, source, coder: me.id })
    }

    /// Remove one of your own readings. Other people's can't be removed.
    pub fn remove_reading(&self, source: Uuid, id: Uuid) -> Result<()> {
        let me = self.require_me()?;
        let path = format!("readings/{source}/{}/{id}.json", me.id);
        if !self.root.join(&path).exists() {
            return msg("You can only remove your own readings.");
        }
        fs::remove_file(self.root.join(&path))?;
        let title = self.source(source)?.title;
        self.commit(&[&path], &format!("Removed a reading of a passage in \u{201c}{title}\u{201d}"))
    }

    // ---- files and commits ----------------------------------------------

    fn read<T: DeserializeOwned>(&self, path: &str) -> Result<T> {
        let bytes = fs::read(self.root.join(path))?;
        serde_json::from_slice(&bytes).map_err(|e| Error::Message(format!("{path} is damaged: {e}")))
    }

    fn read_dir_json<T: DeserializeOwned>(&self, dir: &str) -> Result<Vec<T>> {
        let full = self.root.join(dir);
        if !full.is_dir() {
            return Ok(Vec::new());
        }
        let mut items = Vec::new();
        for entry in fs::read_dir(full)? {
            let name = entry?.file_name().to_string_lossy().into_owned();
            if name.ends_with(".json") {
                items.push(self.read(&format!("{dir}/{name}"))?);
            }
        }
        Ok(items)
    }

    fn subdirs(&self, dir: &str) -> Result<Vec<Uuid>> {
        let full = self.root.join(dir);
        if !full.is_dir() {
            return Ok(Vec::new());
        }
        let mut ids = Vec::new();
        for entry in fs::read_dir(full)? {
            if let Ok(id) = Uuid::parse_str(&entry?.file_name().to_string_lossy()) {
                ids.push(id);
            }
        }
        Ok(ids)
    }

    /// Write via a temporary file so a crash never leaves half a file.
    fn write(&self, path: &str, bytes: &[u8]) -> Result<()> {
        let target = self.root.join(path);
        fs::create_dir_all(target.parent().expect("project paths have parents"))?;
        let tmp_dir = self.root.join(LOCAL);
        if !tmp_dir.exists() {
            create_private_dir(&tmp_dir)?;
        }
        let tmp = tmp_dir.join(format!("tmp-{}", Uuid::new_v4()));
        fs::write(&tmp, bytes)?;
        fs::rename(&tmp, target)?;
        Ok(())
    }

    fn commit(&self, paths: &[&str], message: &str) -> Result<()> {
        let mut index = self.repo.index()?;
        for path in paths {
            if self.root.join(path).exists() {
                index.add_path(Path::new(path))?;
            } else {
                index.remove_path(Path::new(path))?;
            }
        }
        index.write()?;
        let tree = self.repo.find_tree(index.write_tree()?)?;
        let parent = self.repo.head().ok().and_then(|h| h.peel_to_commit().ok());
        let parents: Vec<&git2::Commit> = parent.iter().collect();
        let sig = self.signature()?;
        self.repo.commit(Some("HEAD"), &sig, &sig, message, &tree, &parents)?;
        Ok(())
    }

    /// Commits carry the coder's chosen name and no real email address.
    pub(crate) fn signature(&self) -> Result<Signature<'static>> {
        let me = self.require_me()?;
        // git forbids these characters in names.
        let name: String = me.name.chars().filter(|c| !"<>\n\0".contains(*c)).collect();
        let name = if name.trim().is_empty() { "Coder" } else { name.trim() };
        Ok(Signature::now(name, &format!("{}@strand.invalid", me.id))?)
    }

    /// Record edits made to project files by other programs, or left behind
    /// by a crash, so that syncing starts from a clean state. Changes to
    /// frozen sources are refused, and files that aren't part of the project
    /// are left alone: they may be private.
    pub(crate) fn commit_outside_edits(&self) -> Result<()> {
        let mut options = git2::StatusOptions::new();
        options.include_untracked(true).recurse_untracked_dirs(true);
        let info = self.info()?;
        let mut paths = Vec::new();
        for entry in self.repo.statuses(Some(&mut options))?.iter() {
            let path = String::from_utf8_lossy(entry.path_bytes()).into_owned();
            let is_new = entry.status().intersects(git2::Status::WT_NEW | git2::Status::INDEX_NEW);
            match kind(&path) {
                None | Some(Kind::GitSettings) => continue,
                Some(Kind::Project) => {
                    let head = self.repo.head()?.peel_to_tree()?;
                    let old = head.get_path(Path::new("project.json"))?.to_object(&self.repo)?;
                    let old = old.peel_to_blob()?;
                    if !same_settings(&serde_json::from_slice(old.content())?, &info) {
                        return msg("The project's id and format can't be changed.");
                    }
                }
                _ => {}
            }
            if path.starts_with("sources/") && !is_new {
                return msg("Frozen source text has been changed outside Strand. Restore it before syncing.");
            }
            paths.push(path);
        }
        if paths.is_empty() {
            return Ok(());
        }
        // Refuse to share anything unreadable.
        let snapshot = self.snapshot()?;
        for source in &snapshot.sources {
            self.source_text(source.id)?;
        }
        let paths: Vec<&str> = paths.iter().map(String::as_str).collect();
        self.commit(&paths, "Changed project files outside Strand")
    }
}

/// Create a folder that other users of this computer can't look into.
/// On Windows, folders inside the user's profile already are.
pub(crate) fn create_private_dir(path: &Path) -> Result<()> {
    fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Text files end with a newline, which also lets git compare their last line.
fn memo_text(text: &str) -> String {
    let mut text = plain(text);
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    text
}

pub(crate) fn entry_id(tree: &git2::Tree, path: &Path) -> Option<git2::Oid> {
    tree.get_path(path).ok().map(|e| e.id())
}
