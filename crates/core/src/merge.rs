//! Three-way merging that understands the project format.
//!
//! Git's own line-based merge is never used. Files are merged whole, and when
//! both sides changed the same JSON file it is merged field by field. The
//! result is then repaired so that it is always a valid project.

use std::collections::{BTreeMap, BTreeSet};

use git2::{ObjectType, Oid, Repository, Tree, TreeWalkMode, TreeWalkResult};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use uuid::Uuid;

use crate::error::{msg, Error, Result};
use crate::freeze::sha256_hex;
use crate::model::{Code, CodingFile, Source};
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
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Mine,
    Theirs,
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

/// Check that a colleague's version left existing frozen sources alone and
/// that any new ones match their hashes.
pub(crate) fn check_sources(repo: &Repository, base: &Files, theirs: &Files) -> Result<()> {
    for (path, id) in base.iter().filter(|(p, _)| p.starts_with("sources/")) {
        if theirs.get(path) != Some(id) {
            return msg(format!(
                "A frozen source was changed or removed in the shared project ({path}). Nothing has been synced."
            ));
        }
    }
    for (path, id) in theirs {
        let Some(dir) = path.strip_suffix("/source.json") else { continue };
        if base.contains_key(path) {
            continue;
        }
        let source: Source = parse(repo, path, *id)?;
        let intact = match theirs.get(&format!("{dir}/content.txt")) {
            Some(text) => sha256_hex(repo.find_blob(*text)?.content()) == source.sha256,
            None => false,
        };
        if !intact {
            return msg(format!(
                "The text of \u{201c}{}\u{201d} in the shared project doesn't match its fingerprint. Nothing has been synced.",
                source.title
            ));
        }
    }
    Ok(())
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
                    let ctx = Fields { repo, path, resolutions, their_name: &their_name };
                    Some(ctx.merge_file(b.copied(), *o, *t, &mut out)?)
                }
                // One side deleted it, the other changed it: keep the change.
                (kept, other) => {
                    let id = *kept.or(other).expect("one side has the file");
                    out.notices.push(format!(
                        "{} was deleted by one person and changed by another, so it was kept.",
                        subject(repo, path, id)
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
                    Side::Mine => m,
                    Side::Theirs => t,
                }
            };
            if let Some(value) = value {
                merged.insert(key.clone(), value.clone());
            }
        }
        Ok(self.repo.blob(&to_json(&merged)?)?)
    }

    fn choose(
        &self,
        field: Option<&str>,
        ours: Oid,
        mine: Value,
        theirs: Value,
        out: &mut Merged,
    ) -> Side {
        let answer = self.resolutions.iter().find(|r| {
            r.path == self.path
                && r.field.as_deref() == field
                && r.mine == mine
                && r.theirs == theirs
        });
        let subject = subject(self.repo, self.path, ours);
        let their_name = (self.their_name)(self.path);
        if let Some(answer) = answer {
            let what = match field {
                Some("parent") => "place in the tree",
                Some(field) => field,
                None => "version",
            };
            let kept = match answer.take {
                Side::Mine => format!("kept their own {what} over {their_name}'s"),
                Side::Theirs => format!("kept {their_name}'s {what} over their own"),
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
        });
        Side::Mine
    }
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
                    subject(repo, &path, blob)
                ));
                out.files.insert(path, blob);
            }
        }
    }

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
fn find_loop(codes: &BTreeMap<Uuid, Code>) -> Option<Uuid> {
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

pub(crate) fn parse<T: serde::de::DeserializeOwned>(
    repo: &Repository,
    path: &str,
    id: Oid,
) -> Result<T> {
    serde_json::from_slice(repo.find_blob(id)?.content())
        .map_err(|e| Error::Message(format!("{path} in the shared project is damaged: {e}")))
}

/// A readable name for a file, e.g. `Code “Trust”`.
fn subject(repo: &Repository, path: &str, id: Oid) -> String {
    let name = object(repo, id)
        .ok()
        .flatten()
        .and_then(|o| o.get("name").and_then(Value::as_str).map(String::from));
    match (path.split('/').next(), name) {
        (Some("codes"), Some(name)) => format!("Code \u{201c}{name}\u{201d}"),
        (Some("coders"), Some(name)) => format!("Coder \u{201c}{name}\u{201d}"),
        (Some("project.json"), _) => "The project".into(),
        (Some("codings"), _) => "A coded passage".into(),
        _ => path.to_string(),
    }
}
