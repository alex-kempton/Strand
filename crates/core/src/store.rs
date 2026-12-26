//! The project's own storage on this computer.

use std::collections::HashSet;
use std::fs::{self, File, TryLockError};
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};

use crate::change::{time_text, FORMAT};
use crate::error::{msg, Error, Result};
use crate::folder::place;
use crate::id::{random_name, Id};

const DATABASE: &str = "project.db";
const COPIES: &str = "copies";
const PDFS: &str = "pdfs";
const KEEP_COPIES: usize = 5;

/// `changes` is what may leave this computer; `private` never does. `old` marks
/// earlier versions of an interpretation that was private until it was shared.
/// `notes` holds field notes that are being written, and `source` what a finished one became.
const TABLES: &str = "
    CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE TABLE changes (
        id TEXT PRIMARY KEY, line TEXT NOT NULL,
        sent INTEGER NOT NULL, in_folder INTEGER NOT NULL, file TEXT) STRICT;
    CREATE TABLE private (id TEXT PRIMARY KEY, line TEXT NOT NULL, old INTEGER NOT NULL) STRICT;
    CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT NOT NULL, source TEXT) STRICT;
    CREATE TABLE texts (sha256 TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT;
    CREATE TABLE files (
        name TEXT PRIMARY KEY, person TEXT NOT NULL, device TEXT NOT NULL,
        number INTEGER NOT NULL, checksum TEXT NOT NULL, previous TEXT, size INTEGER NOT NULL) STRICT;
    CREATE TABLE outgoing (number INTEGER PRIMARY KEY, name TEXT NOT NULL, body BLOB NOT NULL) STRICT;
";

pub(crate) struct Store {
    pub root: PathBuf,
    pub db: Connection,
    _lock: File,
}

/// A share file that has been used.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct UsedFile {
    pub name: String,
    pub person: Id,
    pub device: String,
    pub number: u64,
    pub checksum: Id,
    pub previous: Option<Id>,
    pub size: u64,
}

pub(crate) struct Stored {
    pub id: Id,
    pub line: String,
}

impl Store {
    pub fn create(root: &Path) -> Result<Store> {
        if root.exists() && fs::read_dir(root)?.next().is_some() {
            return msg("There is already something in that place.");
        }
        create_private_dir(root)?;
        let store = connect(root)?;
        store.db.execute_batch(TABLES)?;
        store.set("format", &FORMAT.to_string())?;
        Ok(store)
    }

    pub fn open(root: &Path) -> Result<Store> {
        if !root.join(DATABASE).is_file() {
            return msg(if is_old_project(root) { OLD_PROJECT } else { "There is no Strand project there." });
        }
        let store = connect(root)?;
        check_format(&store.db)?;
        // A crash can only cost what a copy doesn't have; damage is noticed here.
        let sound: String = store.db.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
        if sound != "ok" {
            return msg(format!(
                "This project's storage is damaged. Earlier copies are in {}.",
                root.join(COPIES).display()
            ));
        }
        store.copy_daily()?;
        Ok(store)
    }

    /// A look at a project without opening it.
    pub fn peek(root: &Path) -> Result<Connection> {
        let db = Connection::open_with_flags(root.join(DATABASE), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        check_format(&db)?;
        Ok(db)
    }

    fn copy_daily(&self) -> Result<()> {
        let dir = self.root.join(COPIES);
        create_private_dir(&dir)?;
        let today = &time_text(time::OffsetDateTime::now_utc())[..10];
        let target = dir.join(format!("{today}.db"));
        if !target.exists() {
            let tmp = dir.join("unfinished");
            let _ = fs::remove_file(&tmp);
            self.copy_to(&tmp)?;
            fs::rename(&tmp, &target)?;
        }
        let mut copies: Vec<PathBuf> = fs::read_dir(&dir)?.flatten().map(|e| e.path()).collect();
        copies.retain(|p| p.extension().is_some_and(|e| e == "db"));
        copies.sort();
        for old in &copies[..copies.len().saturating_sub(KEEP_COPIES)] {
            fs::remove_file(old)?;
        }
        Ok(())
    }

    /// The daily copies would otherwise keep a source that was taken back.
    pub fn renew_copies(&self) -> Result<()> {
        let dir = self.root.join(COPIES);
        if dir.exists() {
            fs::remove_dir_all(&dir)?;
        }
        self.db.execute_batch("VACUUM")?;
        self.copy_daily()
    }

    pub fn copy_to(&self, target: &Path) -> Result<()> {
        let Some(path) = target.to_str() else { return msg("That file name can't be used.") };
        self.db.execute("VACUUM INTO ?1", [path])?;
        Ok(())
    }

    // ---- settings ---------------------------------------------------------

    pub fn get(&self, name: &str) -> Result<Option<String>> {
        setting(&self.db, name)
    }

    pub fn set(&self, name: &str, value: &str) -> Result<()> {
        self.db.execute("INSERT OR REPLACE INTO settings VALUES (?1, ?2)", [name, value])?;
        Ok(())
    }

    pub fn unset(&self, name: &str) -> Result<()> {
        self.db.execute("DELETE FROM settings WHERE name = ?1", [name])?;
        Ok(())
    }

    /// A new name in the shared folder, with its own numbering.
    pub fn become_new_device(&self) -> Result<()> {
        self.set("device", &random_name())?;
        self.set("next", "1")?;
        self.unset("previous")
    }

    pub fn get_id(&self, name: &str) -> Result<Option<Id>> {
        Ok(self.get(name)?.and_then(|v| v.parse().ok()))
    }

    // ---- changes ------------------------------------------------------------

    /// Everything in `work` is saved, or nothing is.
    pub fn at_once<T>(&self, work: impl FnOnce() -> Result<T>) -> Result<T> {
        let tx = self.db.unchecked_transaction()?;
        let result = work()?;
        tx.commit()?;
        Ok(result)
    }

    pub fn add(&self, id: Id, line: &str, private: bool) -> Result<()> {
        let table = if private {
            "INSERT INTO private VALUES (?1, ?2, 0)"
        } else {
            "INSERT INTO changes VALUES (?1, ?2, 0, 0, NULL)"
        };
        self.db.prepare_cached(table)?.execute(params![id.to_string(), line])?;
        Ok(())
    }

    /// Something that is in the shared folder.
    pub fn add_received(&self, id: Id, line: &str, file: &str) -> Result<()> {
        self.db
            .prepare_cached(
                "INSERT INTO changes VALUES (?1, ?2, 1, 1, ?3)
                 ON CONFLICT (id) DO UPDATE SET
                    sent = 1, file = CASE in_folder WHEN 1 THEN file ELSE ?3 END, in_folder = 1",
            )?
            .execute(params![id.to_string(), line, file])?;
        Ok(())
    }

    /// The share file a change came in.
    pub fn file_of(&self, id: Id) -> Result<Option<String>> {
        let sql = "SELECT file FROM changes WHERE id = ?1";
        Ok(self.db.query_row(sql, [id.to_string()], |r| r.get(0)).optional()?.flatten())
    }

    pub fn remove(&self, id: Id) -> Result<()> {
        for table in ["changes", "private"] {
            self.db.execute(&format!("DELETE FROM {table} WHERE id = ?1"), [id.to_string()])?;
        }
        Ok(())
    }

    /// Keep a private change for this computer's history only.
    pub fn set_aside(&self, id: Id) -> Result<()> {
        self.db.execute("UPDATE private SET old = 1 WHERE id = ?1", [id.to_string()])?;
        Ok(())
    }

    pub fn changes(&self) -> Result<Vec<Stored>> {
        self.lines("SELECT id, line FROM changes ORDER BY rowid")
    }

    pub fn private(&self, old: bool) -> Result<Vec<Stored>> {
        self.lines(if old {
            "SELECT id, line FROM private WHERE old = 1 ORDER BY rowid"
        } else {
            "SELECT id, line FROM private WHERE old = 0 ORDER BY rowid"
        })
    }

    pub fn not_in_folder(&self) -> Result<Vec<Stored>> {
        self.lines("SELECT id, line FROM changes WHERE in_folder = 0 ORDER BY rowid")
    }

    pub fn never_sent(&self) -> Result<Vec<Stored>> {
        self.lines("SELECT id, line FROM changes WHERE sent = 0 ORDER BY rowid")
    }

    fn lines(&self, sql: &str) -> Result<Vec<Stored>> {
        let mut query = self.db.prepare_cached(sql)?;
        let rows = query.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get(1)?)))?;
        rows.map(|row| {
            let (id, line) = row?;
            match id.parse() {
                Ok(id) => Ok(Stored { id, line }),
                Err(_) => msg("This project's storage is damaged."),
            }
        })
        .collect()
    }

    pub fn unshared(&self) -> Result<usize> {
        unshared(&self.db)
    }

    pub fn was_sent(&self, id: Id) -> Result<bool> {
        let sql = "SELECT sent FROM changes WHERE id = ?1";
        Ok(self.db.query_row(sql, [id.to_string()], |r| r.get(0)).optional()?.unwrap_or(false))
    }

    // ---- field notes ----------------------------------------------------------

    /// Finished ones are left out.
    pub fn notes(&self) -> Result<Vec<(String, String)>> {
        let mut query = self.db.prepare("SELECT id, body FROM notes WHERE source IS NULL")?;
        let rows = query.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Once colleagues can have a field note, it can't be reopened.
    pub fn drop_sent_notes(&self) -> Result<()> {
        self.db.execute_batch("DELETE FROM notes WHERE source IN (SELECT id FROM changes WHERE sent = 1)")?;
        Ok(())
    }

    // ---- texts ----------------------------------------------------------------

    pub fn add_text(&self, sha256: Id, body: &str) -> Result<()> {
        let sql = "INSERT OR IGNORE INTO texts VALUES (?1, ?2)";
        self.db.execute(sql, params![sha256.to_string(), body])?;
        Ok(())
    }

    /// Only if it still matches its SHA-256.
    pub fn text(&self, sha256: Id) -> Result<Option<String>> {
        let sql = "SELECT body FROM texts WHERE sha256 = ?1";
        let body: Option<String> =
            self.db.query_row(sql, [sha256.to_string()], |r| r.get(0)).optional()?;
        match body {
            Some(body) if Id::of(body.as_bytes()) != sha256 => {
                msg("The text of a source was damaged on this computer. Restore a backup, or join the shared project again.")
            }
            body => Ok(body),
        }
    }

    pub fn text_ids(&self) -> Result<Vec<Id>> {
        let mut query = self.db.prepare("SELECT sha256 FROM texts")?;
        let rows = query.query_map([], |r| r.get::<_, String>(0))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?.iter().filter_map(|s| s.parse().ok()).collect())
    }

    // ---- PDFs -----------------------------------------------------------------
    // Beside the database, so that the daily copies stay small.

    pub fn pdf_dir(&self) -> PathBuf {
        self.root.join(PDFS)
    }

    pub fn add_pdf(&self, sha256: Id, bytes: &[u8]) -> Result<()> {
        place(&self.root, &format!("{PDFS}/{sha256}.pdf"), bytes)
    }

    /// Only if it still matches its SHA-256. A damaged one is set aside, so that a
    /// good one can be fetched again and nothing else is held up.
    pub fn pdf(&self, sha256: Id) -> Result<Option<Vec<u8>>> {
        let path = self.pdf_dir().join(format!("{sha256}.pdf"));
        match fs::read(&path) {
            Ok(bytes) if Id::of(&bytes) == sha256 => Ok(Some(bytes)),
            Ok(_) => {
                fs::rename(&path, path.with_extension("damaged"))?;
                Ok(None)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    pub fn remove_pdf(&self, sha256: Id) -> Result<()> {
        for extension in ["pdf", "damaged"] {
            match fs::remove_file(self.pdf_dir().join(format!("{sha256}.{extension}"))) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                _ => {}
            }
        }
        Ok(())
    }

    pub fn pdf_ids(&self) -> Result<HashSet<Id>> {
        let dir = match fs::read_dir(self.pdf_dir()) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(HashSet::new()),
            dir => dir?,
        };
        let id = |e: fs::DirEntry| e.file_name().to_str()?.strip_suffix(".pdf")?.parse().ok();
        Ok(dir.flatten().filter_map(id).collect())
    }

    // ---- share files -----------------------------------------------------------

    pub fn used_files(&self) -> Result<Vec<UsedFile>> {
        let mut query = self.db.prepare(
            "SELECT name, person, device, number, checksum, previous, size FROM files ORDER BY name",
        )?;
        let id = |s: String| s.parse::<Id>().unwrap_or(Id([0; 32]));
        let rows = query.query_map([], |r| {
            Ok(UsedFile {
                name: r.get(0)?,
                person: id(r.get(1)?),
                device: r.get(2)?,
                number: r.get::<_, i64>(3)? as u64,
                checksum: id(r.get(4)?),
                previous: r.get::<_, Option<String>>(5)?.map(id),
                size: r.get::<_, i64>(6)? as u64,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn add_file(&self, f: &UsedFile) -> Result<()> {
        self.db.execute(
            "INSERT OR REPLACE INTO files VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                f.name,
                f.person.to_string(),
                f.device,
                f.number as i64,
                f.checksum.to_string(),
                f.previous.map(|p| p.to_string()),
                f.size as i64
            ],
        )?;
        Ok(())
    }
}

fn connect(root: &Path) -> Result<Store> {
    let lock = File::create(root.join("lock"))?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => {
            return msg("This project is already open in another window.")
        }
        Err(TryLockError::Error(e)) => return Err(Error::Io(e)),
    }
    let db = Connection::open(root.join(DATABASE))?;
    // Saved means on the disk itself, also on a Mac; removed means overwritten.
    db.execute_batch(
        "PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA fullfsync = ON;
         PRAGMA secure_delete = ON; PRAGMA trusted_schema = OFF;",
    )?;
    Ok(Store { root: root.into(), db, _lock: lock })
}

pub(crate) fn setting(db: &Connection, name: &str) -> Result<Option<String>> {
    let sql = "SELECT value FROM settings WHERE name = ?1";
    Ok(db.query_row(sql, [name], |r| r.get(0)).optional()?)
}

pub(crate) fn unshared(db: &Connection) -> Result<usize> {
    let sql = "SELECT count(*) FROM changes WHERE in_folder = 0";
    Ok(db.query_row(sql, [], |r| r.get::<_, i64>(0))? as usize)
}

pub(crate) fn check_format(db: &Connection) -> Result<()> {
    match setting(db, "format").ok().flatten().and_then(|f| f.parse::<u32>().ok()) {
        Some(FORMAT) => Ok(()),
        Some(newer) if newer > FORMAT => {
            msg("This project was made with a newer version of Strand. Please update.")
        }
        Some(_) => msg(OLD_PROJECT),
        None => msg("That isn't a Strand project."),
    }
}

/// The name of a project that only an earlier version of Strand can open.
pub fn old_project(root: &Path) -> Option<String> {
    #[derive(serde::Deserialize)]
    struct Named {
        name: String,
    }
    let named = |json: &[u8]| serde_json::from_slice::<Named>(json).ok().map(|n| n.name);
    if let Ok(json) = fs::read(root.join("project.json")) {
        return named(&json);
    }
    let db = Connection::open_with_flags(root.join(DATABASE), OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    let id = setting(&db, "project").ok()??;
    let sql = "SELECT line FROM changes WHERE id = ?1";
    let line: String = db.query_row(sql, [id], |r| r.get(0)).ok()?;
    let format: u32 = setting(&db, "format").ok()??.parse().ok()?;
    (format < FORMAT).then(|| named(line.as_bytes()))?
}

pub(crate) const OLD_PROJECT: &str = "This project was made with an earlier version of Strand, \
which stored it differently. Nothing has been changed. To keep working on it, use that earlier version.";

/// Version 1: a git repository, or a folder that several people shared one through.
pub(crate) fn is_old_project(folder: &Path) -> bool {
    let bare = folder.join("HEAD").is_file() && folder.join("objects").is_dir();
    let project = folder.join("project.json").is_file();
    bare || project || folder.join(".git").exists()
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
