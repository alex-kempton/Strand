//! Three-way merging that understands the project format.
//!
//! Git's own line-based merge is never used. Files are merged whole, and when
//! both sides changed the same JSON file it is merged field by field. The
//! result is then repaired so that it is always a valid project.

use std::collections::{BTreeMap, BTreeSet};

use git2::{FileFavor, MergeFileInput, MergeFileOptions, ObjectType, Oid, Repository, Tree, TreeWalkMode, TreeWalkResult};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use uuid::Uuid;

use crate::error::{msg, Error, Result};
use crate::check::{kind, Kind};
use crate::model::{Code, CodingFile};
use crate::project::to_json;

pub(crate) type Files = BTreeMap<String, Oid>;

/// Two people changed the same thing in different ways.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Conflict {
    pub path: String,
    /// `None` when the whole file is in dispute.
    pub field: Option<String>,
    /// What the conflict is about, e.g. the code's name.
    pub subject: String,
    pub mine: Value,
    pub theirs: Value,
    pub their_name: String,
    /// For memos: both versions can be kept, one after the other.
    pub can_keep_both: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Mine,
    Theirs,
    Both,
}

/// The user's answer to a `Conflict`. It repeats both values so that an
/// answer is not applied to a disagreement that has since changed.
#[derive(Debug, Clone, Deserialize)]
pub struct Resolution {
    pub path: String,
    pub field: Option<String>,
    pub mine: Value,
    pub theirs: Value,
    pub take: Side,
}

#[derive(Debug, Default)]
pub(crate) struct Merged {
    pub files: Files,
    pub conflicts: Vec<Conflict>,
    /// Plain-language notes about decisions made automatically.
    pub notices: Vec<String>,
    /// The user's own choices, for the project history: (path, sentence).
    pub decisions: Vec<(String, String)>,
}

/// List every file in a tree, refusing anything but ordinary files.
/// (A symlink could point outside the project folder.)
pub(crate) fn list(tree: &Tree) -> Result<Files> {
    let mut files = Files::new();
    let mut bad = None;
    tree.walk(TreeWalkMode::PreOrder, |dir, entry| {
        let path = format!("{dir}{}", String::from_utf8_lossy(entry.name_bytes()));
        match entry.kind() {
            Some(ObjectType::Tree) => {}
            Some(ObjectType::Blob) if entry.filemode() != 0o120000 => {
                files.insert(path, entry.id());
            }
            _ => bad = Some(path),
        }
        TreeWalkResult::Ok
    })?;
    match bad {
        Some(path) => msg(format!("The shared project contains a link, which isn't allowed: {path}")),
        None => Ok(files),
    }
}

pub(crate) fn merge(
    repo: &Repository,
    base: &Files,
    ours: &Files,
    theirs: &Files,
    resolutions: &[Resolution],
    their_name: impl Fn(&str) -> String,
) -> Result<Merged> {
    let mut out = Merged::default();
    let paths: BTreeSet<&String> = base.keys().chain(ours.keys()).chain(theirs.keys()).collect();
    for path in paths {
        let (b, o, t) = (base.get(path), ours.get(path), theirs.get(path));
        let keep = if o == t || t == b {
            o.copied()
        } else if o == b {
            t.copied()
        } else {
            match (o, t) {
                (Some(o), Some(t)) => {
                    let ctx = Fields { repo, path, ours, resolutions, their_name: &their_name };
                    Some(ctx.merge_file(b.copied(), *o, *t, &mut out)?)
                }
                // One side deleted it, the other changed it: keep the change.
                (kept, other) => {
                    let id = *kept.or(other).expect("one side has the file");
                    let files = if kept.is_some() { ours } else { theirs };
                    out.notices.push(format!(
                        "{} was deleted by one person and changed by another, so it was kept.",
                        subject(repo, files, path, id)
                    ));
                    Some(id)
                }
            }
        };
        if let Some(id) = keep {
            out.files.insert(path.clone(), id);
        }
    }
    if out.conflicts.is_empty() {
        repair(repo, ours, theirs, &mut out)?;
    }
    Ok(out)
}

struct Fields<'a, F> {
    repo: &'a Repository,
    path: &'a str,
    ours: &'a Files,
    resolutions: &'a [Resolution],
    their_name: &'a F,
}

impl<F: Fn(&str) -> String> Fields<'_, F> {
    fn merge_file(
        &self,
        base: Option<Oid>,
        ours: Oid,
        theirs: Oid,
        out: &mut Merged,
    ) -> Result<Oid> {
        if let Some(Kind::MemoText(_)) = kind(self.path) {
            return self.merge_memo(base, ours, theirs, out);
        }
        let (Some(mine), Some(other)) = (object(self.repo, ours)?, object(self.repo, theirs)?)
        else {
            // Not JSON (for example a README someone added): choose one whole.
            let text = |id| -> Result<Value> {
                Ok(String::from_utf8_lossy(self.repo.find_blob(id)?.content()).into())
            };
            let side = self.choose(None, ours, text(ours)?, text(theirs)?, out);
            return Ok(if side == Side::Mine { ours } else { theirs });
        };
        let base = match base {
            Some(id) => object(self.repo, id)?.unwrap_or_default(),
            None => Map::new(),
        };
        let mut merged = Map::new();
        for key in mine.keys().chain(other.keys().filter(|k| !mine.contains_key(*k))) {
            let (b, m, t) = (base.get(key), mine.get(key), other.get(key));
            let value = if m == t || t == b {
                m
            } else if m == b {
                t
            } else {
                let show = |v: Option<&Value>| v.cloned().unwrap_or(Value::Null);
                match self.choose(Some(key), ours, show(m), show(t), out) {
                    Side::Mine | Side::Both => m,
                    Side::Theirs => t,
                }
            };
            if let Some(value) = value {
                merged.insert(key.clone(), value.clone());
            }
        }
        Ok(self.repo.blob(&to_json(&merged)?)?)
    }

    /// Edits to different paragraphs combine; the rest is up to the user.
    fn merge_memo(
        &self,
        base: Option<Oid>,
        ours: Oid,
        theirs: Oid,
        out: &mut Merged,
    ) -> Result<Oid> {
        let read = |id: Oid| -> Result<String> {
            Ok(String::from_utf8_lossy(self.repo.find_blob(id)?.content()).into_owned())
        };
        let base = base.map(read).transpose()?.unwrap_or_default();
        let (mine, other) = (read(ours)?, read(theirs)?);
        let merged = match merge_text(&base, &mine, &other)? {
            Some(merged) => merged,
            None => match self.choose(None, ours, mine.clone().into(), other.clone().into(), out) {
                Side::Mine => return Ok(ours),
                Side::Theirs => return Ok(theirs),
                Side::Both => keep_both(&base, &mine, &other)?,
            },
        };
        Ok(self.repo.blob(merged.as_bytes())?)
    }

    fn choose(
        &self,
        field: Option<&str>,
        ours: Oid,
        mine: Value,
        theirs: Value,
        out: &mut Merged,
    ) -> Side {
        let can_keep_both = matches!(kind(self.path), Some(Kind::MemoText(_)));
        let answer = self.resolutions.iter().find(|r| {
            r.path == self.path
                && r.field.as_deref() == field
                && r.mine == mine
                && r.theirs == theirs
                && (r.take != Side::Both || can_keep_both)
        });
        let subject = subject(self.repo, self.ours, self.path, ours);
        let their_name = (self.their_name)(self.path);
        if let Some(answer) = answer {
            let what = match field {
                Some("parent") => "place in the tree",
                Some(field) => field,
                None if can_keep_both => "text",
                None => "version",
            };
            let kept = match answer.take {
                Side::Mine => format!("kept their own {what} over {their_name}'s"),
                Side::Theirs => format!("kept {their_name}'s {what} over their own"),
                Side::Both => format!("kept both their own {what} and {their_name}'s"),
            };
            out.decisions.push((self.path.to_string(), format!("{subject}: {kept}")));
            return answer.take;
        }
        out.conflicts.push(Conflict {
            path: self.path.to_string(),
            field: field.map(String::from),
            subject,
            mine,
            theirs,
            their_name,
            can_keep_both,
        });
        Side::Mine
    }
}

/// Combine two edits of one text, or `None` if they touch the same place.
pub(crate) fn merge_text(base: &str, mine: &str, theirs: &str) -> Result<Option<String>> {
    merge_lines(base, mine, theirs, FileFavor::Normal)
}

/// Combine two edits, keeping both versions wherever they clash.
pub(crate) fn keep_both(base: &str, mine: &str, theirs: &str) -> Result<String> {
    Ok(merge_lines(base, mine, theirs, FileFavor::Union)?.unwrap_or_else(|| format!("{mine}{theirs}")))
}

fn merge_lines(base: &str, mine: &str, theirs: &str, favor: FileFavor) -> Result<Option<String>> {
    fn input(text: &str) -> MergeFileInput<'_> {
        let mut input = MergeFileInput::new();
        input.content(text.as_bytes());
        input
    }
    let mut options = MergeFileOptions::new();
    options.favor(favor);
    let merged = git2::merge_file(&input(base), &input(mine), &input(theirs), Some(&mut options))?;
    Ok(merged
        .is_automergeable()
        .then(|| String::from_utf8_lossy(merged.content()).into_owned()))
}

/// Fix combinations that are fine file by file but broken as a project.
fn repair(repo: &Repository, ours: &Files, theirs: &Files, out: &mut Merged) -> Result<()> {
    let code_path = |id: Uuid| format!("codes/{id}.json");
    let from_either = |path: &str| ours.get(path).or(theirs.get(path)).copied();
    let is_code = |p: &str| p.starts_with("codes/") && p.ends_with(".json");

    // A code one person deleted while someone else was starting to use it.
    let deleted_a_code =
        ours.keys().chain(theirs.keys()).any(|p| is_code(p) && !out.files.contains_key(p));
    if deleted_a_code {
        let mut needed = BTreeSet::new();
        for (path, id) in out.files.iter().filter(|(p, _)| p.starts_with("codings/")) {
            needed.insert(parse::<CodingFile>(repo, path, *id)?.code);
        }
        for id in needed {
            let path = code_path(id);
            if out.files.contains_key(&path) {
                continue;
            }
            if let Some(blob) = from_either(&path) {
                out.notices.push(format!(
                    "{} was deleted by one person but used by another, so it was kept.",
                    subject(repo, ours, &path, blob)
                ));
                out.files.insert(path, blob);
            }
        }
    }

    // A memo one person deleted while someone else was editing half of it.
    let halves: Vec<(String, Oid)> = out
        .files
        .keys()
        .filter_map(|path| match kind(path)? {
            Kind::MemoInfo(id) => Some(format!("memos/{id}/text.md")),
            Kind::MemoText(id) => Some(format!("memos/{id}/memo.json")),
            _ => None,
        })
        .filter(|other| !out.files.contains_key(other))
        .filter_map(|other| from_either(&other).map(|blob| (other, blob)))
        .collect();
    out.files.extend(halves);

    let mut codes = BTreeMap::new();
    for (path, id) in out.files.iter().filter(|(p, _)| is_code(p)) {
        let code: Code = parse(repo, path, *id)?;
        codes.insert(code.id, code);
    }

    // A parent deleted while someone else was putting a code under it.
    while let Some(missing) =
        codes.values().filter_map(|c| c.parent).find(|p| !codes.contains_key(p))
    {
        let path = code_path(missing);
        if let Some(blob) = from_either(&path) {
            let code: Code = parse(repo, &path, blob)?;
            out.notices.push(format!(
                "Code \u{201c}{}\u{201d} was deleted by one person but had codes added under it, so it was kept.",
                code.name
            ));
            out.files.insert(path, blob);
            codes.insert(missing, code);
        } else {
            for code in codes.values_mut().filter(|c| c.parent == Some(missing)) {
                code.parent = None;
                out.files.insert(code_path(code.id), repo.blob(&to_json(code)?)?);
            }
        }
    }

    // A moved under B while someone else moved B under A.
    while let Some(id) = find_loop(&codes) {
        let code = codes.get_mut(&id).expect("loop members exist");
        code.parent = None;
        out.files.insert(code_path(id), repo.blob(&to_json(code)?)?);
        out.notices.push(format!(
            "Code \u{201c}{}\u{201d} was moved in two incompatible ways, so it is now at the top level.",
            code.name
        ));
    }

    // Two people independently created a code with the same name.
    let mut names: BTreeMap<String, Vec<&Code>> = BTreeMap::new();
    for code in codes.values() {
        names.entry(code.name.to_lowercase()).or_default().push(code);
    }
    for same in names.values().filter(|s| s.len() > 1) {
        let has = |files: &Files| same.iter().all(|c| files.contains_key(&code_path(c.id)));
        if !has(ours) && !has(theirs) {
            out.notices.push(format!(
                "You and a colleague each created a code called \u{201c}{}\u{201d}. Both were kept.",
                same[0].name
            ));
        }
    }
    Ok(())
}

/// The smallest id in some parent loop, so every computer picks the same one.
pub(crate) fn find_loop(codes: &BTreeMap<Uuid, Code>) -> Option<Uuid> {
    codes.keys().copied().find(|start| {
        let mut seen = BTreeSet::new();
        let mut at = codes[start].parent;
        while let Some(id) = at {
            if id == *start {
                return true;
            }
            if !seen.insert(id) {
                return false;
            }
            at = codes.get(&id).and_then(|c| c.parent);
        }
        false
    })
}

fn object(repo: &Repository, id: Oid) -> Result<Option<Map<String, Value>>> {
    Ok(serde_json::from_slice(repo.find_blob(id)?.content()).ok())
}

fn parse<T: serde::de::DeserializeOwned>(
    repo: &Repository,
    path: &str,
    id: Oid,
) -> Result<T> {
    serde_json::from_slice(repo.find_blob(id)?.content())
        .map_err(|e| Error::Message(format!("{path} in the shared project is damaged: {e}")))
}

/// A readable name for a file, e.g. `Code “Trust”`.
fn subject(repo: &Repository, files: &Files, path: &str, id: Oid) -> String {
    // A memo's title is in the file beside its text.
    let id = match kind(path) {
        Some(Kind::MemoText(memo)) => *files.get(&format!("memos/{memo}/memo.json")).unwrap_or(&id),
        _ => id,
    };
    let name = object(repo, id)
        .ok()
        .flatten()
        .and_then(|o| o.get("name").or(o.get("title")).and_then(Value::as_str).map(String::from));
    match (path.split('/').next(), name) {
        (Some("codes"), Some(name)) => format!("Code \u{201c}{name}\u{201d}"),
        (Some("coders"), Some(name)) => format!("Coder \u{201c}{name}\u{201d}"),
        (Some("memos"), Some(name)) => format!("Memo \u{201c}{name}\u{201d}"),
        (Some("project.json"), _) => "The project".into(),
        (Some("codings"), _) => "A coded passage".into(),
        _ => path.to_string(),
    }
}
