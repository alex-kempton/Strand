//! The shared folder: reading and writing the files in it.
//!
//! OneDrive or Nextcloud copy this folder between computers, so files can be
//! late, incomplete, duplicated or missing at any moment. And anyone with
//! access can put anything here, so nothing in it is trusted.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::change::{is_device, Change, What, FORMAT, MAX_SOURCE, OLDEST};
use crate::error::{msg, Result};
use crate::id::{is_hex, random_name, Id};
use crate::store::{is_old_project, UsedFile, OLD_PROJECT};

pub(crate) const PEOPLE: &str = "people";
const TEXTS: &str = "texts";
const PDFS: &str = "pdfs";
/// Room for a scanned book, but not for filling a colleague's disk in one go.
pub(crate) const MAX_PDF: usize = 200 << 20;
/// Larger shares are divided over several files well before this.
const MAX_SHARE: usize = 200 << 20;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Header {
    pub strand: u32,
    pub project: Id,
    pub person: Id,
    pub device: String,
    pub number: u64,
    pub previous: Option<Id>,
}

#[derive(Serialize, Deserialize)]
struct Trailer {
    changes: usize,
    sha256: Id,
}

/// One share file, whose checksum is right and whose every line is understood.
#[derive(Debug)]
pub(crate) struct ShareFile {
    pub header: Header,
    pub checksum: Id,
    pub changes: Vec<(Id, Change, String)>,
}

#[derive(Debug, PartialEq)]
pub(crate) enum Unreadable {
    /// Not all here yet, or damaged.
    Incomplete,
    /// Made by a newer version of Strand.
    Newer,
    /// Made by an earlier version of Strand.
    Older,
}

pub(crate) fn write_share(header: &Header, lines: &[String]) -> Result<(Id, Vec<u8>)> {
    let mut body = serde_json::to_string(header)?;
    body.push('\n');
    for line in lines {
        body.push_str(line);
        body.push('\n');
    }
    let sha256 = Id::of(body.as_bytes());
    body.push_str(&serde_json::to_string(&Trailer { changes: lines.len(), sha256 })?);
    body.push('\n');
    Ok((sha256, body.into_bytes()))
}

pub(crate) fn read_share(bytes: &[u8]) -> std::result::Result<ShareFile, Unreadable> {
    use Unreadable::*;
    let text = std::str::from_utf8(bytes).map_err(|_| Incomplete)?;
    let body = text.strip_suffix('\n').ok_or(Incomplete)?;
    let end = body.rfind('\n').ok_or(Incomplete)? + 1;
    let trailer: Trailer = serde_json::from_str(&body[end..]).map_err(|_| Incomplete)?;
    if Id::of(&bytes[..end]) != trailer.sha256 {
        return Err(Incomplete);
    }
    // From here on the file is as it was written.
    let mut lines = body[..end - 1].split('\n');
    let first = lines.next().unwrap_or_default();
    let header: Header = serde_json::from_str(first).map_err(|_| Newer)?;
    if header.strand < OLDEST {
        return Err(Older);
    }
    if header.strand > FORMAT || serde_json::to_string(&header).ok().as_deref() != Some(first) {
        return Err(Newer);
    }
    let changes = lines
        .map(|line| {
            let change = Change::parse(line).ok_or(Newer)?;
            Ok((Id::of(line.as_bytes()), change, line.to_string()))
        })
        .collect::<std::result::Result<Vec<_>, _>>()?;
    if changes.len() != trailer.changes {
        return Err(Newer);
    }
    Ok(ShareFile { header, checksum: trailer.sha256, changes })
}

pub(crate) fn device_dir(person: Id, device: &str) -> String {
    format!("{PEOPLE}/{}/{device}", person.short())
}

pub(crate) fn share_name(person: Id, device: &str, number: u64, checksum: Id) -> String {
    format!("{}/{number:06}-{}.strand", device_dir(person, device), checksum.short())
}

pub(crate) fn text_name(person: Id, device: &str, sha256: Id) -> String {
    format!("{}/{TEXTS}/{sha256}.txt", device_dir(person, device))
}

pub(crate) fn pdf_name(person: Id, device: &str, sha256: Id) -> String {
    format!("{}/{PDFS}/{sha256}.pdf", device_dir(person, device))
}

/// Write a new file so that it appears under its name only when complete.
/// Something that is already there is never touched.
pub(crate) fn place(root: &Path, name: &str, bytes: &[u8]) -> Result<()> {
    let target = root.join(name);
    if target.symlink_metadata().is_ok() {
        return Ok(());
    }
    let dir = target.parent().expect("names have folders");
    fs::create_dir_all(dir)?;
    // OneDrive leaves out names that end like this, and Strand itself does too.
    let tmp = dir.join(format!("~strand-{}.tmp", random_name()));
    let written = (|| {
        let mut file = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, &target)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    Ok(written?)
}

/// What to look for. Looking can take long, because opening a file may first
/// download it, so it needs nothing of the project itself.
pub struct Search {
    pub(crate) project: Id,
    pub(crate) folder: PathBuf,
    pub(crate) used: HashMap<String, UsedFile>,
    pub(crate) texts: HashSet<Id>,
    pub(crate) wanted: HashSet<Id>,
    /// PDFs that are still missing here, and where to put them.
    pub(crate) wanted_pdfs: HashSet<Id>,
    pub(crate) pdf_dir: PathBuf,
}

#[derive(Default)]
pub struct Found {
    pub(crate) folder: PathBuf,
    pub(crate) unreachable: bool,
    pub(crate) files: Vec<(String, u64, ShareFile)>,
    pub(crate) texts: Vec<(Id, String)>,
    /// How many PDFs were put in place.
    pub(crate) pdfs: usize,
    /// Names of share files.
    pub(crate) incomplete: Vec<String>,
    pub(crate) newer: Vec<String>,
    pub(crate) gone: Vec<String>,
    /// Names that have no place here.
    pub(crate) unexpected: Vec<String>,
}

enum Place {
    Share { person: String, device: String, number: u64, checksum: String },
    Text(Id),
    Pdf(Id),
}

/// Only names that Strand itself would give.
fn place_of(name: &str) -> Option<Place> {
    let short = |s: &str| (s.len() == 16 && is_hex(s)).then(|| s.to_string());
    match name.split('/').collect::<Vec<_>>().as_slice() {
        [PEOPLE, person, device, file] => {
            let (number, checksum) = file.strip_suffix(".strand")?.split_once('-')?;
            let place = Place::Share {
                person: short(person)?,
                device: Some(*device).filter(|d| is_device(d))?.to_string(),
                number: number.parse().ok()?,
                checksum: short(checksum)?,
            };
            let Place::Share { number: n, .. } = &place else { return None };
            (format!("{n:06}") == number).then_some(place)
        }
        [PEOPLE, person, device, TEXTS, file] => {
            short(person)?;
            let id = file.strip_suffix(".txt")?.parse().ok()?;
            is_device(device).then_some(Place::Text(id))
        }
        [PEOPLE, person, device, PDFS, file] => {
            short(person)?;
            let id = file.strip_suffix(".pdf")?.parse().ok()?;
            is_device(device).then_some(Place::Pdf(id))
        }
        _ => None,
    }
}

/// Left behind by systems and sync programs; not worth mentioning.
fn is_clutter(name: &str) -> bool {
    let lower = name.to_lowercase();
    name.starts_with('.')
        || (lower.starts_with('~') && lower.ends_with(".tmp"))
        || ["desktop.ini", "thumbs.db", "icon\r"].contains(&lower.as_str())
}

/// All files, by name. Links are never followed.
fn list(root: &Path) -> io::Result<Vec<(String, u64)>> {
    let mut files = Vec::new();
    let mut todo = vec![(String::new(), 0)];
    while let Some((dir, depth)) = todo.pop() {
        for entry in fs::read_dir(root.join(&dir))? {
            let entry = entry?;
            let file = entry.file_name().to_string_lossy().into_owned();
            if is_clutter(&file) {
                continue;
            }
            let name = if dir.is_empty() { file } else { format!("{dir}/{file}") };
            // It may have been taken away since.
            let Ok(info) = entry.metadata() else { continue };
            if info.is_dir() && depth < 4 {
                todo.push((name, depth + 1));
            } else if info.is_file() {
                files.push((name, info.len()));
            } else {
                files.push((format!("{name}/"), 0));
            }
        }
    }
    files.sort();
    Ok(files)
}

fn read(path: &Path, limit: usize) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    File::open(path)?.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(io::Error::other("too large"));
    }
    Ok(bytes)
}

impl Search {
    pub fn run(self) -> Found {
        let mut found = Found { folder: self.folder.clone(), ..Found::default() };
        let Ok(files) = list(&self.folder) else {
            found.unreachable = true;
            return found;
        };
        let mut texts: HashMap<Id, Vec<String>> = HashMap::new();
        let mut pdfs: HashMap<Id, Vec<String>> = HashMap::new();
        let mut present = HashSet::new();
        for (name, size) in files {
            // Nextcloud on Linux marks files that are only online with a suffix.
            let real = name.strip_suffix(".nextcloud").unwrap_or(&name);
            match place_of(real) {
                None => found.unexpected.push(name),
                Some(Place::Text(id)) if real == name => texts.entry(id).or_default().push(name),
                Some(Place::Pdf(id)) if real == name => pdfs.entry(id).or_default().push(name),
                Some(Place::Text(_) | Place::Pdf(_)) => {}
                Some(Place::Share { person, device, number, checksum }) => {
                    present.insert(real.to_string());
                    if let Some(used) = self.used.get(real) {
                        if real == name && used.size != size {
                            found.incomplete.push(name);
                        }
                        continue;
                    }
                    let bytes = read(&self.folder.join(&name), MAX_SHARE);
                    match bytes.map_err(|_| Unreadable::Incomplete).and_then(|b| read_share(&b)) {
                        Err(Unreadable::Incomplete) => found.incomplete.push(real.to_string()),
                        Err(Unreadable::Newer) => found.newer.push(name),
                        Err(Unreadable::Older) => found.unexpected.push(name),
                        Ok(share) => {
                            let h = &share.header;
                            let fits = h.project == self.project
                                && h.person.short() == person
                                && h.device == device
                                && h.number == number
                                && share.checksum.short() == checksum;
                            if fits {
                                found.files.push((name, size, share));
                            } else {
                                found.unexpected.push(name);
                            }
                        }
                    }
                }
            }
        }
        found.gone = self.used.keys().filter(|n| !present.contains(*n)).cloned().collect();
        found.gone.sort();

        let mut wanted = self.wanted.clone();
        for (_, change, _) in found.files.iter().flat_map(|(_, _, s)| &s.changes) {
            if let What::AddSource { sha256, .. } = change.what {
                wanted.insert(sha256);
            }
        }
        for id in wanted.difference(&self.texts) {
            // Several devices may have one; any that is complete will do.
            for name in texts.get(id).into_iter().flatten() {
                let Ok(bytes) = read(&self.folder.join(name), 4 * MAX_SOURCE) else { continue };
                if Id::of(&bytes) == *id {
                    if let Ok(text) = String::from_utf8(bytes) {
                        found.texts.push((*id, text));
                        break;
                    }
                }
            }
        }
        // PDFs can be big, so whatever else is new goes first.
        if found.files.is_empty() && found.texts.is_empty() {
            for id in &self.wanted_pdfs {
                found.pdfs += usize::from(pdfs.get(id).into_iter().flatten().any(|n| self.take_pdf(*id, n)));
            }
        }
        found
    }

    /// Copy a PDF that has arrived completely. Its name says what it must contain.
    fn take_pdf(&self, id: Id, name: &str) -> bool {
        read(&self.folder.join(name), MAX_PDF).is_ok_and(|bytes| {
            // The project may have been removed in the meantime.
            Id::of(&bytes) == id
                && self.pdf_dir.parent().is_some_and(Path::exists)
                && place(&self.pdf_dir, &format!("{id}.pdf"), &bytes).is_ok()
        })
    }
}

/// Whether a folder can hold this project, or any one project if `None`.
/// Returns the project that is in it.
pub(crate) fn inspect(folder: &Path) -> Result<Option<Id>> {
    if !folder.is_absolute() || !folder.is_dir() {
        return msg("That folder doesn't exist.");
    }
    if is_old_project(folder) {
        return msg(OLD_PROJECT);
    }
    let files = list(folder)?;
    let mut projects = HashSet::new();
    let mut unreadable = false;
    for (name, _) in &files {
        let Some(Place::Share { .. }) = place_of(name.strip_suffix(".nextcloud").unwrap_or(name)) else {
            continue;
        };
        match read(&folder.join(name), MAX_SHARE).ok().map(|b| read_share(&b)) {
            Some(Ok(share)) => {
                projects.insert(share.header.project);
            }
            Some(Err(Unreadable::Newer)) => {
                return msg("This project was shared with a newer version of Strand. Please update.")
            }
            Some(Err(Unreadable::Older)) => return msg(OLD_PROJECT),
            _ => unreadable = true,
        }
    }
    let mut projects = projects.into_iter();
    match (projects.next(), projects.next()) {
        (Some(_), Some(_)) => msg("There are two different Strand projects in that folder. Each needs a folder of its own."),
        (Some(one), None) => Ok(Some(one)),
        (None, _) if unreadable || folder.join(PEOPLE).exists() => {
            msg("There is a Strand project in that folder, but it hasn't finished arriving on this computer. Try again in a while.")
        }
        (None, _) if !files.is_empty() => {
            msg("That folder already has other files in it. Choose an empty folder.")
        }
        (None, _) => Ok(None),
    }
}
