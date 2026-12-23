//! What may enter or leave a project through sharing.
//!
//! Anyone with access to the shared repository can push whatever they like
//! with plain git, so nothing that arrives is trusted: only files belonging to
//! the format are accepted, and their contents must be consistent. The same
//! rules decide what is sent, so stray files in the folder are never shared.

use std::collections::{BTreeMap, HashMap};

use git2::{Oid, Repository};
use serde::de::DeserializeOwned;
use uuid::Uuid;

use crate::error::{msg, Error, Result};
use crate::freeze::sha256_hex;
use crate::merge::{find_loop, Files};
use crate::model::*;
use crate::project::{GITATTRIBUTES, GITIGNORE};

const MAX_JSON: usize = 1 << 20;
const MAX_TEXT: usize = 50 << 20;

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Kind {
    GitSettings,
    /// A README or similar at the top level.
    Note,
    Project,
    Coder(Uuid),
    Code(Uuid),
    SourceInfo(Uuid),
    SourceText(Uuid),
    MemoInfo(Uuid),
    MemoText(Uuid),
    Coding { source: Uuid, coder: Uuid, id: Uuid },
    Reading { source: Uuid, coder: Uuid, id: Uuid },
}

/// Recognise a path, or `None` if it has no place in a project.
pub(crate) fn kind(path: &str) -> Option<Kind> {
    // Only the canonical spelling, so that each id has exactly one path.
    let id = |s: &str| Uuid::parse_str(s).ok().filter(|u| u.to_string() == s);
    let json = |s: &str| s.strip_suffix(".json").and_then(id);
    let parts: Vec<&str> = path.split('/').collect();
    Some(match parts.as_slice() {
        [".gitignore" | ".gitattributes"] => Kind::GitSettings,
        ["project.json"] => Kind::Project,
        [name] if !name.starts_with('.') && (name.ends_with(".md") || name.ends_with(".txt")) => {
            Kind::Note
        }
        ["coders", file] => Kind::Coder(json(file)?),
        ["codes", file] => Kind::Code(json(file)?),
        ["sources", dir, "source.json"] => Kind::SourceInfo(id(dir)?),
        ["sources", dir, "content.txt"] => Kind::SourceText(id(dir)?),
        ["memos", dir, "memo.json"] => Kind::MemoInfo(id(dir)?),
        ["memos", dir, "text.md"] => Kind::MemoText(id(dir)?),
        ["codings", source, coder, file] => {
            Kind::Coding { source: id(source)?, coder: id(coder)?, id: json(file)? }
        }
        ["readings", source, coder, file] => {
            Kind::Reading { source: id(source)?, coder: id(coder)?, id: json(file)? }
        }
        _ => return None,
    })
}

pub(crate) fn valid_colour(colour: &str) -> bool {
    let hex = colour.strip_prefix('#').unwrap_or("");
    hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit())
}

/// What makes this the same project; fixed when it is created.
pub(crate) fn same_settings(a: &ProjectInfo, b: &ProjectInfo) -> bool {
    (a.id, a.format) == (b.id, b.format)
}

/// Check that a complete version of a project is well-formed.
pub(crate) fn check_project(repo: &Repository, files: &Files) -> Result<ProjectInfo> {
    let Some(id) = files.get("project.json") else {
        return msg("There is no Strand project at that location.");
    };
    let info: ProjectInfo = json(repo, "project.json", *id)?;
    check_format(&info)?;

    let mut texts: HashMap<Uuid, Vec<char>> = HashMap::new();
    let mut codes = BTreeMap::new();
    for (path, blob) in files {
        let ok = match kind(path) {
            None => {
                return msg(format!(
                    "The shared project contains a file that doesn't belong there: {path}"
                ))
            }
            Some(Kind::GitSettings) => {
                let expected = if path == ".gitignore" { GITIGNORE } else { GITATTRIBUTES };
                read(repo, path, *blob, MAX_JSON)? == expected.as_bytes()
            }
            Some(Kind::Coder(id)) => json::<Coder>(repo, path, *blob)?.id == id,
            Some(Kind::Code(id)) => {
                let code: Code = json(repo, path, *blob)?;
                let ok = code.id == id && valid_colour(&code.colour);
                codes.insert(id, code);
                ok
            }
            Some(Kind::SourceInfo(id)) => {
                let source: Source = json(repo, path, *blob)?;
                let Some(text) = files.get(&format!("sources/{id}/content.txt")) else {
                    return damaged(path);
                };
                let bytes = read(repo, path, *text, MAX_TEXT)?;
                if sha256_hex(&bytes) != source.sha256 {
                    return msg(format!(
                        "The text of \u{201c}{}\u{201d} in the shared project doesn't match its fingerprint.",
                        source.title
                    ));
                }
                let Ok(text) = String::from_utf8(bytes) else { return damaged(path) };
                let text: Vec<char> = text.chars().collect();
                let ok = source.id == id
                    && source.length == text.len()
                    && source.pages.is_sorted()
                    && source.pages.last().is_none_or(|p| *p <= text.len());
                texts.insert(id, text);
                ok
            }
            Some(Kind::SourceText(id)) => {
                files.contains_key(&format!("sources/{id}/source.json"))
            }
            Some(Kind::MemoInfo(id)) => {
                json::<MemoInfo>(repo, path, *blob)?.id == id
                    && files.contains_key(&format!("memos/{id}/text.md"))
            }
            Some(Kind::MemoText(id)) => {
                String::from_utf8(read(repo, path, *blob, MAX_TEXT)?).is_ok()
                    && files.contains_key(&format!("memos/{id}/memo.json"))
            }
            Some(Kind::Note | Kind::Project | Kind::Coding { .. } | Kind::Reading { .. }) => true,
        };
        if !ok {
            return damaged(path);
        }
    }

    let parents_exist = codes.values().all(|c| c.parent.is_none_or(|p| codes.contains_key(&p)));
    if !parents_exist || find_loop(&codes).is_some() {
        return damaged("codes");
    }
    for (path, blob) in files {
        let is_quote = |source: Uuid, start: usize, end: usize, quote: &str| {
            let quoted = texts.get(&source).and_then(|t| t.get(start..end));
            quoted.is_some_and(|q| !q.is_empty() && q.iter().copied().eq(quote.chars()))
        };
        let ok = match kind(path) {
            Some(Kind::Coding { source, coder, id }) => {
                let coding: CodingFile = json(repo, path, *blob)?;
                coding.id == id
                    && files.contains_key(&format!("coders/{coder}.json"))
                    && codes.contains_key(&coding.code)
                    && is_quote(source, coding.start, coding.end, &coding.quote)
            }
            Some(Kind::Reading { source, coder, id }) => {
                let reading: ReadingFile = json(repo, path, *blob)?;
                reading.id == id
                    && files.contains_key(&format!("coders/{coder}.json"))
                    && is_quote(source, reading.start, reading.end, &reading.quote)
            }
            _ => continue,
        };
        if !ok {
            return damaged(path);
        }
    }
    Ok(info)
}

/// Frozen sources never change, whichever version `theirs` is compared with.
pub(crate) fn check_frozen(base: &Files, ours: &Files, theirs: &Files) -> Result<()> {
    let is_source = |p: &str| p.starts_with("sources/");
    let removed = base.keys().find(|p| is_source(p) && !theirs.contains_key(*p));
    let changed = theirs.iter().find(|(p, id)| {
        is_source(p) && [base, ours].iter().any(|f| f.get(*p).is_some_and(|known| known != *id))
    });
    match removed.or(changed.map(|(p, _)| p)) {
        Some(path) => msg(format!(
            "A frozen source was changed or removed in the shared project ({path})."
        )),
        None => Ok(()),
    }
}

pub(crate) fn check_format(info: &ProjectInfo) -> Result<()> {
    if info.format > FORMAT {
        return msg("This project was made with a newer version of Strand. Please update.");
    }
    Ok(())
}

/// Refuse addresses that would send texts or passwords unencrypted, or that
/// have a password written into them (it would be saved in plain sight).
pub(crate) fn check_address(address: &str) -> Result<()> {
    if cfg!(target_os = "ios") && !address.contains("://") && !address.starts_with('/') {
        return msg("On iPad, use an address that starts with https://");
    }
    let Some((scheme, rest)) = address.split_once("://") else { return Ok(()) };
    let authority = rest.split(['/', '?', '#', '\\']).next().unwrap_or("");
    let (user, host) = authority.rsplit_once('@').unwrap_or(("", authority));
    let this_computer = ["localhost", "127.0.0.1", "[::1]"]
        .iter()
        .any(|h| host == *h || host.strip_prefix(h).is_some_and(|r| r.starts_with(':')));
    match scheme.to_ascii_lowercase().as_str() {
        "http" | "git" if !this_computer => {
            return msg("That address isn't encrypted. Use one that starts with https:// or an SSH address.")
        }
        "ssh" if cfg!(target_os = "ios") => {
            return msg("On iPad, use an address that starts with https://")
        }
        _ => {}
    }
    if user.contains(':') {
        return msg("Leave the password out of the address, like https://example.org/team/study.git. Strand will ask you to sign in.");
    }
    Ok(())
}

fn damaged<T>(path: &str) -> Result<T> {
    msg(format!("The shared project contains damaged data ({path})."))
}

fn read(repo: &Repository, path: &str, id: Oid, limit: usize) -> Result<Vec<u8>> {
    let (size, _) = repo.odb()?.read_header(id)?;
    if size > limit {
        return msg(format!("The shared project contains an unreasonably large file: {path}"));
    }
    Ok(repo.find_blob(id)?.content().to_vec())
}

fn json<T: DeserializeOwned>(repo: &Repository, path: &str, id: Oid) -> Result<T> {
    serde_json::from_slice(&read(repo, path, id, MAX_JSON)?)
        .map_err(|e| Error::Message(format!("{path} in the shared project is damaged: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses() {
        for ssh in ["ssh://git@example.org:22/a.git", "git@example.org:team/a.git"] {
            assert_eq!(check_address(ssh).is_ok(), !cfg!(target_os = "ios"), "{ssh}");
        }
        for ok in [
            "https://example.org/a.git",
            "https://ana@example.org/a.git",
            "/mnt/shared",
            "http://127.0.0.1:8080/a.git",
        ] {
            assert!(check_address(ok).is_ok(), "{ok}");
        }
        for bad in [
            "http://example.org/a.git",
            "HTTP://example.org/a.git",
            "http://localhost.example.org/a.git",
            "http://localhost@example.org/a.git",
            "http://localhost:x@example.org/a.git",
            "git://example.org/a.git",
            "https://ana:pw@example.org/a.git",
        ] {
            assert!(check_address(bad).is_err(), "{bad}");
        }
    }
}
