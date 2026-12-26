//! A project on this computer, and everything people can do with it.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use rusqlite::{params, Connection, OpenFlags};
use serde::Deserialize;
use serde_json::Value;
use time::{Duration, OffsetDateTime};

use crate::change::*;
use crate::error::{msg, Error, Result};
use crate::folder::{self, Found, Header, Search};
use crate::freeze::{join_pages, plain};
use crate::history::history;
use crate::id::{random_name, Id};
use crate::known::{Known, Verdict};
use crate::model::*;
use crate::pdf;
use crate::state::{find_loop, work_out};
use crate::store::{check_format, setting, unshared, Store, UsedFile, OLD_PROJECT};

/// Lets the interface tell which of two snapshots is the newer one.
static REVISION: AtomicU64 = AtomicU64::new(1);

/// Share files are kept below this many bytes where possible.
const FULL_SHARE: usize = 50 << 20;

pub struct Project {
    root: PathBuf,
    store: Store,
    known: Known,
    me: Option<Id>,
    device: String,
    /// Worked out from `known`, with what is private.
    state: State,
    fingerprint: String,
    last: OffsetDateTime,
    /// Edits of interpretations that a later save of the same spell of writing replaced.
    swapped: HashMap<Id, Id>,
    /// The latest look at the shared folder.
    seen: Seen,
}

struct Made {
    id: Id,
    change: Change,
    line: String,
    /// Stays on this computer.
    private: bool,
}

#[derive(Default, PartialEq)]
struct Seen {
    unreachable: bool,
    incomplete: Vec<String>,
    newer: Vec<String>,
    gone: Vec<String>,
    unexpected: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct NewSource {
    pub title: String,
    pub pages: Vec<String>,
    pub extractor: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CodeEdit {
    pub name: String,
    pub definition: String,
    pub colour: String,
    pub parent: Option<Id>,
}

/// See `Interpretation`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct InterpretationEdit {
    pub order: String,
    pub title: String,
    pub text: String,
    pub status: String,
}

/// A project seen from outside.
#[derive(Debug, Clone)]
pub struct Glance {
    pub name: String,
    pub unshared: usize,
    /// Private interpretations and unfinished field notes.
    pub private: usize,
    pub has_folder: bool,
}

fn required(value: &str, what: &str) -> Result<String> {
    let value = plain(value).replace(['\n', '\t'], " ").trim().to_string();
    if value.is_empty() {
        return msg(format!("Please enter {what}."));
    }
    Ok(value)
}

/// A short text beside something else. It may be empty.
fn remark(text: &str) -> Result<String> {
    let text = hide_titles(plain(text).trim());
    if text.len() > MAX_FIELD {
        return msg("That is too long. Write it in the interpretation itself instead.");
    }
    Ok(text)
}

/// Texts end with a newline, so that their last line compares like the others.
fn full_text(text: &str) -> String {
    let mut text = hide_titles(&plain(text));
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    text
}

impl Project {
    // ---- opening ------------------------------------------------------------

    pub fn create(root: &Path, name: &str, coder: &str) -> Result<Self> {
        let name = required(name, "a project name")?;
        let coder = required(coder, "your name")?;
        let store = Store::create(root)?;
        let device = random_name();
        let mut last = OffsetDateTime::UNIX_EPOCH;
        let mut change = |what, by| -> Result<(Id, String)> {
            last = later(last);
            let change = Change { what, by, on: device.clone(), at: time_text(last) };
            change.check().or_else(|_| msg("That name can't be used."))?;
            let line = change.line()?;
            Ok((Id::of(line.as_bytes()), line))
        };
        let (me, person) = change(What::AddPerson { name: coder }, None)?;
        let (id, project) = change(What::CreateProject { name }, Some(me))?;
        store.at_once(|| {
            store.add(me, &person, false)?;
            store.add(id, &project, false)?;
            store.set("project", &id.to_string())?;
            store.set("me", &me.to_string())?;
            store.set("device", &device)?;
            store.set("next", "1")
        })?;
        Self::load(store)
    }

    pub fn open(root: &Path) -> Result<Self> {
        Self::load(Store::open(root)?)
    }

    pub fn glance(root: &Path) -> Result<Glance> {
        let db = Store::peek(root)?;
        let id = setting(&db, "project")?.unwrap_or_default();
        let line: String =
            db.query_row("SELECT line FROM changes WHERE id = ?1", [id], |r| r.get(0))?;
        let name = match Change::parse(&line).map(|c| c.what) {
            Some(What::CreateProject { name }) => name,
            _ => return msg("That isn't a Strand project."),
        };
        let private = "SELECT (SELECT count(*) FROM private WHERE old = 0 AND line LIKE '{\"change\":\"add-interpretation\"%')
            + (SELECT count(*) FROM notes WHERE source IS NULL)";
        Ok(Glance {
            name,
            unshared: unshared(&db)?,
            private: db.query_row(private, [], |r| r.get::<_, i64>(0))? as usize,
            has_folder: setting(&db, "folder")?.is_some(),
        })
    }

    fn load(store: Store) -> Result<Self> {
        let Some(id) = store.get_id("project")? else { return msg("That isn't a Strand project.") };
        let mut project = Project {
            root: store.root.clone(),
            me: None,
            device: store.get("device")?.unwrap_or_else(random_name),
            known: Known::new(id),
            state: State::default(),
            fingerprint: String::new(),
            last: OffsetDateTime::UNIX_EPOCH,
            swapped: HashMap::new(),
            seen: Seen::default(),
            store,
        };
        project.reload()?;
        Ok(project)
    }

    /// Start again from what is stored.
    fn reload(&mut self) -> Result<()> {
        let mut known = Known::new(self.id()?);
        for id in self.store.text_ids()? {
            // A damaged text is reported when it is opened.
            if let Ok(Some(text)) = self.store.text(id) {
                known.add_text(id, &text);
            }
        }
        for (rows, private) in [(self.store.changes()?, false), (self.store.private(false)?, true)] {
            for row in rows {
                let change = Change::parse(&row.line).filter(|_| Id::of(row.line.as_bytes()) == row.id);
                let Some(change) = change else {
                    return msg("This project's storage is damaged. Restore a backup, or join the shared project again.");
                };
                known.add(row.id, change, private);
            }
        }
        self.known = known;
        self.refresh()
    }

    fn refresh(&mut self) -> Result<()> {
        self.me = self.store.get_id("me")?.filter(|id| self.known.get(*id).is_some());
        self.state = work_out(&self.known, true);
        let without_private = self.known.has_private().then(|| work_out(&self.known, false));
        let state = without_private.as_ref().unwrap_or(&self.state);
        let hash = Id::of(&serde_json::to_vec(state)?).to_string();
        self.fingerprint = format!("{} {}", &hash[..4], &hash[4..8]);
        Ok(())
    }

    fn id(&self) -> Result<Id> {
        self.store.get_id("project")?.ok_or_else(|| Error::Message("That isn't a Strand project.".into()))
    }

    // ---- reading ------------------------------------------------------------

    pub fn state(&self) -> &State {
        &self.state
    }

    pub fn snapshot(&self) -> Result<Snapshot> {
        let unsent: HashSet<Id> = self.store.never_sent()?.iter().map(|s| s.id).collect();
        let sources = self.state.sources.iter().map(|s| s.id);
        let items = sources.chain(self.state.interpretations.iter().map(|i| i.id));
        let is_private = |id: &Id| self.known.is_private(*id);
        let pdfs = self.store.pdf_ids()?;
        let (private, others): (Vec<Id>, Vec<Id>) = items.partition(is_private);
        Ok(Snapshot {
            path: self.root.display().to_string(),
            id: self.id()?,
            me: self.me,
            state: self.state.clone(),
            drafts: self.drafts()?,
            private,
            unsent: others.into_iter().filter(|id| unsent.contains(id)).collect(),
            without_pdf: self.state.sources.iter().filter(|s| !pdfs.contains(&s.pdf)).map(|s| s.id).collect(),
            folder: self.store.get("folder")?,
            unshared: self.store.unshared()?,
            messages: self.messages()?,
            revision: REVISION.fetch_add(1, Ordering::Relaxed),
            can_share_again: !self.lost_files()?.is_empty(),
            fingerprint: self.fingerprint.clone(),
        })
    }

    /// The frozen text, after checking that it still matches its SHA-256.
    pub fn source_text(&self, id: Id) -> Result<String> {
        let source = self.source(id)?;
        let text = self.store.text(source.sha256)?;
        text.ok_or_else(|| Error::Message("That text isn't on this computer.".into()))
    }

    fn source(&self, id: Id) -> Result<&Source> {
        let source = self.state.sources.iter().find(|s| s.id == id);
        source.ok_or_else(|| Error::Message("That source no longer exists.".into()))
    }

    fn code(&self, id: Id) -> Result<&Code> {
        let code = self.state.codes.iter().find(|c| c.id == id);
        code.ok_or_else(|| Error::Message("That code no longer exists.".into()))
    }

    fn interpretation(&self, id: Id) -> Result<&Interpretation> {
        let interpretation = self.state.interpretations.iter().find(|i| i.id == id);
        interpretation.ok_or_else(|| Error::Message("That interpretation no longer exists.".into()))
    }

    /// Newest first. With `item`, only what happened to that item itself.
    pub fn history(&self, item: Option<Id>, limit: usize) -> Result<Vec<HistoryEntry>> {
        let old = self.store.private(true)?;
        let old: Vec<(Id, Change)> =
            old.iter().filter_map(|s| Some((s.id, Change::parse(&s.line)?))).collect();
        Ok(history(&self.known, &old, item, limit))
    }

    // ---- who am I --------------------------------------------------------------

    fn require_me(&self) -> Result<Id> {
        match self.me {
            Some(me) => Ok(me),
            None => msg("Tell Strand who you are in this project first."),
        }
    }

    pub fn join_as_new(&mut self, name: &str) -> Result<Id> {
        let name = required(name, "your name")?;
        if self.state.coders.iter().any(|c| c.name.to_lowercase() == name.to_lowercase()) {
            return msg("Someone in this project already has that name. Pick them from the list if that is you.");
        }
        let id = self.record(What::AddPerson { name }, None, false)?;
        self.join_as_existing(id)?;
        Ok(id)
    }

    /// The same person on another computer.
    pub fn join_as_existing(&mut self, id: Id) -> Result<()> {
        if !self.state.coders.iter().any(|c| c.id == id) {
            return msg("That person isn't in this project.");
        }
        self.store.set("me", &id.to_string())?;
        self.refresh()
    }

    // ---- recording changes --------------------------------------------------------

    fn make(&mut self, what: What, by: Option<Id>, private: bool) -> Result<Made> {
        self.last = later(self.last);
        let change = Change { what, by, on: self.device.clone(), at: time_text(self.last) };
        let line = change.line()?;
        Ok(Made { id: Id::of(line.as_bytes()), change, line, private })
    }

    /// Save changes together. They go through the same checks as a colleague's.
    fn save(&mut self, made: Vec<Made>, instead_of: Option<Id>) -> Result<()> {
        for m in &made {
            self.known.add(m.id, m.change.clone(), m.private);
        }
        let sound = made.iter().all(|m| self.known.verdict(m.id) == Some(Verdict::Usable));
        let saved = if sound {
            self.store.at_once(|| {
                made.iter().try_for_each(|m| self.store.add(m.id, &m.line, m.private))?;
                instead_of.map_or(Ok(()), |old| self.store.remove(old))
            })
        } else {
            msg("That can't be saved. It may be too long, or refer to something that is gone.")
        };
        if saved.is_err() {
            self.reload()?;
            return saved;
        }
        if let Some(old) = instead_of {
            self.known.forget(old);
        }
        self.refresh()
    }

    fn record(&mut self, what: What, by: Option<Id>, private: bool) -> Result<Id> {
        let made = self.make(what, by, private)?;
        let id = made.id;
        self.save(vec![made], None)?;
        Ok(id)
    }

    fn act(&mut self, what: What) -> Result<Id> {
        let me = self.require_me()?;
        self.record(what, Some(me), false)
    }

    // ---- sources -------------------------------------------------------------------

    /// Add a PDF as a new source, with the text that was read from it.
    pub fn add_source(&mut self, new: NewSource, pdf: &[u8]) -> Result<Id> {
        self.add_pdf(new, None, pdf)
    }

    fn add_pdf(&mut self, new: NewSource, note: Option<Observed>, pdf: &[u8]) -> Result<Id> {
        self.require_me()?;
        let title = required(&new.title, "a title")?;
        let (text, pages) = join_pages(&new.pages);
        if text.trim().is_empty() {
            return msg("This PDF has no text that can be selected.");
        }
        // PDFs may have a few stray bytes before their header.
        if !pdf[..pdf.len().min(1024)].windows(5).any(|w| w == b"%PDF-") {
            return msg("That file isn't a PDF.");
        }
        if pdf.len() > folder::MAX_PDF {
            return msg(format!("This PDF is larger than {} MB, which is too large to share.", folder::MAX_PDF >> 20));
        }
        let sha256 = Id::of(text.as_bytes());
        let pdf_id = Id::of(pdf);
        let what = What::AddSource {
            title,
            pdf: pdf_id,
            sha256,
            length: text.chars().count(),
            pages,
            extractor: required(&new.extractor, "how the text was made")?,
            note,
        };
        self.store.add_text(sha256, &text)?;
        self.known.add_text(sha256, &text);
        self.store.add_pdf(pdf_id, pdf)?;
        let added = self.act(what);
        if added.is_err() && !self.known.pdfs().contains(&pdf_id) {
            self.store.remove_pdf(pdf_id)?;
        }
        added
    }

    /// The PDF, after checking that it still matches its SHA-256.
    pub fn source_pdf(&self, id: Id) -> Result<Vec<u8>> {
        let pdf = self.store.pdf(self.source(id)?.pdf)?;
        pdf.ok_or_else(|| Error::Message("This PDF isn't on this computer yet, or it was damaged.".into()))
    }

    /// Take back a source with all coding and evidence in it. Only possible
    /// while nobody else can have it.
    pub fn remove_source(&mut self, id: Id) -> Result<()> {
        self.take_back(id, "DELETE FROM notes WHERE source = ?1")
    }

    /// `note` is what happens to the field note it was made from.
    fn take_back(&mut self, id: Id, note: &str) -> Result<()> {
        let Source { sha256, pdf, .. } = *self.source(id)?;
        if self.store.was_sent(id)? {
            return msg("This source has been shared, so it can't be taken back.");
        }
        // Nobody can have built on it, so all of this is unshared too.
        let mut gone = HashSet::from([id]);
        for (other, change) in self.known.usable() {
            if change.mentions().iter().any(|m| gone.contains(m)) {
                gone.insert(other);
            }
        }
        let used_elsewhere =
            self.state.sources.iter().any(|s| s.id != id && s.sha256 == sha256);
        self.store.at_once(|| {
            gone.iter().try_for_each(|id| self.store.remove(*id))?;
            self.store.db.execute(note, [id.to_string()])?;
            if !used_elsewhere {
                let sql = "DELETE FROM texts WHERE sha256 = ?1";
                self.store.db.execute(sql, [sha256.to_string()])?;
            }
            Ok(())
        })?;
        if !self.state.sources.iter().any(|s| s.id != id && s.pdf == pdf) {
            self.store.remove_pdf(pdf)?;
        }
        self.store.renew_copies()?;
        self.reload()
    }

    // ---- field notes -------------------------------------------------------------------

    fn drafts(&self) -> Result<Vec<Draft>> {
        let mut drafts = Vec::new();
        for (id, body) in self.store.notes()? {
            drafts.push(Draft { id, note: serde_json::from_str(&body)? });
        }
        drafts.sort_by(|a, b| (&b.note.date, &a.id).cmp(&(&a.note.date, &b.id)));
        Ok(drafts)
    }

    /// Start a field note. It stays on this computer until it is finished and shared.
    pub fn add_note(&mut self, note: &NoteText) -> Result<String> {
        self.require_me()?;
        let id = random_name();
        let sql = "INSERT INTO notes VALUES (?1, ?2, NULL)";
        self.store.db.execute(sql, params![id, serde_json::to_string(note)?])?;
        Ok(id)
    }

    pub fn update_note(&mut self, id: &str, note: &NoteText) -> Result<()> {
        if note.text.len() > MAX_TEXT {
            return msg("That is too long for one field note.");
        }
        let sql = "UPDATE notes SET body = ?2 WHERE id = ?1 AND source IS NULL";
        if self.store.db.execute(sql, params![id, serde_json::to_string(note)?])? == 0 {
            return msg("That field note is already finished, or was deleted.");
        }
        Ok(())
    }

    pub fn delete_note(&mut self, id: &str) -> Result<()> {
        self.store.db.execute("DELETE FROM notes WHERE id = ?1 AND source IS NULL", [id])?;
        Ok(())
    }

    /// Make a field note into a PDF, which is a source like any other from then on.
    pub fn finish_note(&mut self, id: &str) -> Result<Id> {
        let Some(Draft { note, .. }) = self.drafts()?.into_iter().find(|d| d.id == id) else {
            return msg("That field note is already finished, or was deleted.");
        };
        let title = required(&note.title, "a title")?;
        if !is_date(&note.date) {
            return msg("Please enter the date.");
        }
        let text = hide_titles(plain(&note.text).trim_end());
        if text.trim().is_empty() {
            return msg("This field note is still empty.");
        }
        let place = plain(&note.place).replace(['\n', '\t'], " ").trim().to_string();
        let written = in_words(&note.date);
        let about = if place.is_empty() { written } else { format!("{written}, {place}") };
        let (pages, pdf) = pdf::make(&title, &about, &text)?;
        // The text is known already, so it isn't read back from the PDF.
        let new = NewSource { title, pages, extractor: "strand field note".into() };
        let source = self.add_pdf(new, Some(Observed { date: note.date, place }), &pdf)?;
        self.store.db.execute("UPDATE notes SET source = ?2 WHERE id = ?1", [id, &source.to_string()])?;
        Ok(source)
    }

    /// Go on writing a finished field note. What was marked in it goes. Only possible
    /// while nobody else can have it.
    pub fn reopen_note(&mut self, source: Id) -> Result<String> {
        if self.store.was_sent(source)? {
            return msg("This field note has been shared, so it can't be changed. Write a new one instead.");
        }
        let sql = "SELECT id FROM notes WHERE source = ?1";
        let id = self.store.db.query_row(sql, [source.to_string()], |r| r.get(0));
        let Ok(id) = id else { return msg("This field note can't be reopened here.") };
        self.take_back(source, "UPDATE notes SET source = NULL WHERE source = ?1")?;
        Ok(id)
    }

    // ---- codes ------------------------------------------------------------------------

    pub fn add_code(&mut self, name: &str, colour: &str, parent: Option<Id>) -> Result<Id> {
        let name = required(name, "a name for the code")?;
        if let Some(parent) = parent {
            self.code(parent)?;
        }
        if !valid_colour(colour) {
            return msg("That is not a valid colour.");
        }
        self.act(What::AddCode { name, definition: String::new(), colour: colour.into(), parent })
    }

    /// `before` is the code as it was when the user started editing. Only what
    /// differs from it is changed.
    pub fn update_code(&mut self, id: Id, edit: CodeEdit, before: &CodeEdit, heads: &Heads) -> Result<()> {
        self.code(id)?;
        let name = required(&edit.name, "a name for the code")?;
        let definition = hide_titles(&plain(&edit.definition));
        if !valid_colour(&edit.colour) {
            return msg("That is not a valid colour.");
        }
        let mut set = Set::new();
        if name != before.name {
            set.insert(Field::Name, name.into());
        }
        if definition != before.definition {
            set.insert(Field::Definition, definition.into());
        }
        if edit.colour != before.colour {
            set.insert(Field::Colour, edit.colour.into());
        }
        if edit.parent != before.parent {
            if let Some(parent) = edit.parent {
                self.code(parent)?;
                let mut codes: BTreeMap<Id, Code> =
                    self.state.codes.iter().map(|c| (c.id, c.clone())).collect();
                codes.get_mut(&id).expect("checked above").parent = Some(parent);
                if find_loop(&codes).is_some() {
                    return msg("A code can't be placed underneath itself.");
                }
            }
            set.insert(Field::Parent, serde_json::to_value(edit.parent)?);
        }
        if set.is_empty() {
            return Ok(());
        }
        let replaces = self.heads_for(id, &set, heads)?;
        self.act(What::EditCode { code: id, set, replaces }).map(drop)
    }

    pub fn delete_code(&mut self, id: Id) -> Result<()> {
        let code = self.code(id)?;
        let uses = self.state.codings.iter().filter(|c| c.code == id).count();
        if uses > 0 {
            return msg(format!(
                "\u{201c}{}\u{201d} is used on {uses} passage(s), so it can't be deleted.",
                code.name
            ));
        }
        if self.state.codes.iter().any(|c| c.parent == Some(id)) {
            return msg("Move or delete the codes underneath it first.");
        }
        let replaces = code.heads.clone();
        self.act(What::DeleteCode { code: id, replaces }).map(drop)
    }

    /// Decide that something a colleague deleted stays.
    pub fn keep(&mut self, id: Id) -> Result<()> {
        if let Ok(code) = self.code(id) {
            let (set, replaces) = self.undecided_left_alone(id, &code.heads, &[
                (Field::Name, code.name.clone().into()),
                (Field::Definition, code.definition.clone().into()),
                (Field::Colour, code.colour.clone().into()),
                (Field::Parent, serde_json::to_value(code.parent)?),
            ]);
            return self.act(What::EditCode { code: id, set, replaces }).map(drop);
        }
        let i = self.interpretation(id)?;
        let (set, replaces) = self.undecided_left_alone(id, &i.heads, &[
            (Field::Order, i.order.clone().into()),
            (Field::Title, i.title.clone().into()),
            (Field::Text, i.text.clone().into()),
            (Field::Status, i.status.clone().into()),
        ]);
        self.act(What::EditInterpretation { interpretation: id, set, replaces }).map(drop)
    }

    /// Keeping something must not settle a disagreement about it.
    fn undecided_left_alone(&self, id: Id, heads: &Heads, now: &[(Field, Value)]) -> (Set, Heads) {
        let open = |f: &Field| self.state.decisions.iter().any(|d| d.item == id && d.field == *f);
        let mut set = Set::new();
        let mut replaces = Heads::new();
        for (field, value) in now {
            let deletion = |id: &&Id| self.known.get(**id).is_some_and(|c| c.deletes());
            let deletions: Vec<Id> = heads[field].iter().filter(deletion).copied().collect();
            if deletions.is_empty() {
                continue;
            }
            if open(field) {
                // Bring back each side only as far as needed: the shown one.
                replaces.insert(*field, deletions);
            } else {
                replaces.insert(*field, heads[field].clone());
            }
            set.insert(*field, value.clone());
        }
        (set, replaces)
    }

    // ---- decisions ------------------------------------------------------------------------

    /// Settle a disagreement between the versions the user was shown.
    pub fn decide(&mut self, item: Id, field: Field, seen: &[Id], value: Value) -> Result<()> {
        let decision = self.state.decisions.iter().find(|d| d.item == item && d.field == field);
        let Some(decision) = decision else { return msg("That has been settled in the meantime.") };
        let known: HashSet<Id> = decision.versions.iter().flat_map(|v| v.ids.clone()).collect();
        if !seen.iter().all(|id| known.contains(id)) {
            return msg("The versions have changed in the meantime. Please look again.");
        }
        let of_code = CODE_FIELDS.contains(&field);
        let now = if of_code { &self.code(item)?.heads } else { &self.interpretation(item)?.heads };
        // Deletions beside the versions are settled along with them.
        let deletion = |id: &Id| self.known.get(*id).is_some_and(|c| c.deletes());
        let mut ids: Vec<Id> =
            now[&field].iter().copied().filter(|id| seen.contains(id) || deletion(id)).collect();
        ids.sort();
        let value = match (field, value) {
            (Field::Text, Value::String(text)) => full_text(&text).into(),
            (_, value) => value,
        };
        let (set, replaces) = (Set::from([(field, value)]), Heads::from([(field, ids)]));
        let edit = if of_code {
            What::EditCode { code: item, set, replaces }
        } else {
            What::EditInterpretation { interpretation: item, set, replaces }
        };
        self.act(edit).map(drop)
    }

    // ---- interpretations --------------------------------------------------------------------

    /// With `rival_of`, as another interpretation of the same thing.
    pub fn add_interpretation(
        &mut self,
        order: &str,
        title: &str,
        text: &str,
        private: bool,
        rival_of: Option<Id>,
    ) -> Result<Id> {
        let me = self.require_me()?;
        let edit = InterpretationEdit {
            order: order.into(),
            title: required(title, "a first line")?,
            text: full_text(text),
            status: "considering".into(),
        };
        let mut made = self.new_interpretation(me, edit, private)?;
        let id = made[0].id;
        if let Some(other) = rival_of {
            self.interpretation(other)?;
            let private = private || self.known.is_private(other);
            made.push(self.make(rivals(id, other), Some(me), private)?);
        }
        self.save(made, None)?;
        Ok(id)
    }

    fn new_interpretation(&mut self, me: Id, first: InterpretationEdit, private: bool) -> Result<Vec<Made>> {
        let add = self.make(What::AddInterpretation {}, Some(me), private)?;
        let edit = self.make(first_version(add.id, first), Some(me), private)?;
        Ok(vec![add, edit])
    }

    /// Only what differs from `before` is changed, and only the versions the
    /// user was looking at are replaced. What arrived since is combined with it.
    /// Returns the versions that now hold exactly what the user typed.
    pub fn update_interpretation(
        &mut self,
        id: Id,
        edit: InterpretationEdit,
        before: &InterpretationEdit,
        heads: &Heads,
    ) -> Result<Heads> {
        let me = self.require_me()?;
        self.interpretation(id)?;
        let title = required(&edit.title, "a first line")?;
        let text = full_text(&edit.text);
        let status = remark(&edit.status)?;
        let status = match status.split_once('\n') {
            Some((status, why)) => format!("{}\n{}", status.trim(), why.trim()),
            None => status,
        };
        if status == "rejected" {
            return msg("Please write down why you reject this.");
        }
        let mut set = Set::new();
        if edit.order != before.order {
            set.insert(Field::Order, edit.order.into());
        }
        if title != before.title {
            set.insert(Field::Title, title.into());
        }
        if text != full_text(&before.text) {
            set.insert(Field::Text, text.into());
        }
        if status != before.status {
            set.insert(Field::Status, status.into());
        }
        let mut now = heads.clone();
        if set.is_empty() {
            return Ok(now);
        }
        let private = self.known.is_private(id);
        let mut replaces = self.heads_for(id, &set, heads)?;
        // Saving happens while typing; one spell of writing is one change.
        let previous = self.same_spell(id, &set, &replaces)?;
        if let Some((_, old)) = &previous {
            replaces = old.clone();
        }
        let changed: Vec<Field> = set.keys().copied().collect();
        let new = self.make(What::EditInterpretation { interpretation: id, set, replaces }, Some(me), private)?;
        let new_id = new.id;
        let old = previous.map(|(old, _)| old);
        self.save(vec![new], old)?;
        if let Some(old) = old {
            self.swapped.insert(old, new_id);
        }
        now.extend(changed.into_iter().map(|field| (field, vec![new_id])));
        Ok(now)
    }

    /// The change that a new save of this text continues, if it is one's own,
    /// recent, unshared, and nothing builds on it.
    fn same_spell(&self, item: Id, set: &Set, replaces: &Heads) -> Result<Option<(Id, Heads)>> {
        let mut ids = replaces.values().flatten();
        let Some(id) = ids.next().copied().filter(|first| ids.all(|id| id == first)) else {
            return Ok(None);
        };
        let Some(change) = self.known.get(id) else { return Ok(None) };
        let What::EditInterpretation { set: old, replaces: before, .. } = &change.what else { return Ok(None) };
        let now = OffsetDateTime::now_utc();
        let recent = (time_text(now - Duration::minutes(10))..=time_text(now + Duration::minutes(1)))
            .contains(&change.at);
        let first = before.values().any(|ids| ids.contains(&item));
        // A changed view of something is a step worth remembering, not typing.
        let typing = set.keys().all(|f| matches!(f, Field::Title | Field::Text));
        let same = old.keys().eq(set.keys()) && change.on == self.device && change.by == self.me;
        let free = !self.store.was_sent(id)? && !self.known.is_mentioned(id);
        Ok((recent && typing && same && free && !first).then(|| (id, before.clone())))
    }

    /// Own evidence goes with it. If others added some, it can only be rejected.
    pub fn delete_interpretation(&mut self, id: Id) -> Result<()> {
        let me = self.require_me()?;
        let replaces = self.interpretation(id)?.heads.clone();
        if self.known.is_private(id) {
            // Nobody else has it, so nothing needs to know that it is gone.
            let gone = self.about(id);
            self.store.at_once(|| gone.into_iter().try_for_each(|id| self.store.remove(id)))?;
            return self.reload();
        }
        let evidence: Vec<&Evidence> = self.state.evidence.iter().filter(|e| e.interpretation == id).collect();
        if evidence.iter().any(|e| e.coder != me) {
            return msg("Others have linked passages to this interpretation, so it can't be deleted. You can reject it.");
        }
        let mut removes: Vec<Id> = evidence.iter().map(|e| e.id).filter(|e| !self.known.is_private(*e)).collect();
        removes.sort();
        let mut made = Vec::new();
        if !removes.is_empty() {
            made.push(self.make(What::RemoveEvidence { removes }, Some(me), false)?);
        }
        made.push(self.make(What::DeleteInterpretation { interpretation: id, replaces }, Some(me), false)?);
        self.save(made, None)
    }

    /// What is private is never shared, and neither is anything linked to it. Going
    /// back is only possible until it has been shared.
    pub fn set_private(&mut self, id: Id, private: bool) -> Result<()> {
        let me = self.require_me()?;
        let now = self.interpretation(id)?.clone();
        if self.known.is_private(id) == private {
            return Ok(());
        }
        let about = self.about(id);
        if private {
            if self.store.was_sent(id)? {
                return msg("This interpretation has been shared, so it can't be made private again.");
            }
            self.store.at_once(|| about.iter().try_for_each(|id| self.move_to(*id, true)))?;
            // The daily copies are only on this computer, so they can stay.
            return self.reload();
        }
        let first = InterpretationEdit { order: now.order, title: now.title, text: now.text, status: now.status };
        let edit = self.make(first_version(id, first), Some(me), false)?;
        let removed: HashSet<Id> = self.known.usable().flat_map(|(_, c)| c.removes()).copied().collect();
        self.store.at_once(|| {
            for old in about {
                let change = self.known.get(old).expect("listed from there");
                let elsewhere = |m: &Id| *m != id && self.known.is_private(*m);
                if change.edits().is_some() {
                    // Earlier versions stay behind, for this computer's history only.
                    self.store.set_aside(old)?;
                } else if removed.contains(&old) || !change.removes().is_empty() {
                    self.store.remove(old)?;
                } else if !change.mentions().iter().any(elsewhere) {
                    self.move_to(old, false)?;
                }
            }
            self.store.add(edit.id, &edit.line, false)
        })?;
        self.reload()
    }

    fn move_to(&self, id: Id, private: bool) -> Result<()> {
        let line = self.known.get(id).expect("only what is known is moved").line()?;
        self.store.remove(id)?;
        self.store.add(id, &line, private)
    }

    /// Something and all that mentions it, in order.
    fn about(&self, id: Id) -> Vec<Id> {
        let mut found = HashSet::from([id]);
        let mut about = Vec::new();
        for (other, change) in self.known.usable() {
            if other == id || change.mentions().iter().any(|m| found.contains(m)) {
                found.insert(other);
                about.push(other);
            }
        }
        about
    }

    /// The versions being edited, for just the fields that change.
    fn heads_for(&self, item: Id, set: &Set, heads: &Heads) -> Result<Heads> {
        set.keys()
            .map(|field| {
                let mut ids: Vec<Id> = heads.get(field).cloned().unwrap_or_default();
                for id in &mut ids {
                    while let Some(newer) = self.swapped.get(id) {
                        *id = *newer;
                    }
                }
                ids.sort();
                ids.dedup();
                // Editing continues one version. Only `decide` replaces rivals.
                let open = self.state.decisions.iter().find(|d| d.item == item && d.field == *field);
                let among = |v: &&Version| v.ids.iter().any(|id| ids.contains(id));
                if open.is_some_and(|d| d.versions.iter().filter(among).count() > 1) {
                    return msg("There are different versions of this. Decide between them first.");
                }
                Ok((*field, ids))
            })
            .collect()
    }

    // ---- codings ----------------------------------------------------------------------------

    /// Apply a code to `start..end`. `quote` is what the user saw selected; it
    /// must match the frozen text exactly. Only the place is stored.
    pub fn add_coding(&mut self, source: Id, code: Id, start: usize, end: usize, quote: &str) -> Result<Id> {
        let me = self.require_me()?;
        self.code(code)?;
        self.check_quote(source, start, end, quote)?;
        let same = |c: &&Coding| {
            (c.source, c.code, c.coder, c.start, c.end) == (source, code, me, start, end)
        };
        if self.state.codings.iter().find(same).is_some() {
            return msg("You have already given this passage that code.");
        }
        self.act(What::AddCoding { source, code, start, end })
    }

    #[doc(hidden)]
    pub fn add_many_codings_for_tests(&mut self, source: Id, codes: &[Id], count: usize) -> Result<()> {
        let me = self.require_me()?;
        let made = (0..count)
            .map(|i| {
                let code = codes[i % codes.len()];
                self.make(What::AddCoding { source, code, start: i, end: i + 20 }, Some(me), false)
            })
            .collect::<Result<Vec<_>>>()?;
        self.save(made, None)
    }

    /// Remove one of your own codings. Other people's can't be removed.
    pub fn remove_coding(&mut self, id: Id) -> Result<()> {
        let coding = self.state.codings.iter().find(|c| c.id == id && Some(c.coder) == self.me);
        let Some(coding) = coding else { return msg("You can only remove your own coding.") };
        let removes = coding.all.clone();
        self.act(What::RemoveCoding { removes }).map(drop)
    }

    // ---- rivals and evidence ------------------------------------------------------------------

    pub fn add_rival(&mut self, one: Id, other: Id) -> Result<Id> {
        let me = self.require_me()?;
        self.interpretation(one)?;
        self.interpretation(other)?;
        let what = rivals(one, other);
        let What::AddRival { interpretations } = &what else { unreachable!() };
        if one == other || self.state.rivals.iter().any(|r| r.interpretations == *interpretations) {
            return msg("Those are already side by side.");
        }
        let private = self.known.is_private(one) || self.known.is_private(other);
        self.record(what, Some(me), private)
    }

    /// Remove a link you made yourself. Both interpretations stay.
    pub fn remove_rival(&mut self, id: Id) -> Result<()> {
        let rival = self.state.rivals.iter().find(|r| r.id == id && Some(r.coder) == self.me);
        let Some(rival) = rival else { return msg("You can only undo what you put side by side yourself.") };
        // Also what the same person did on another computer.
        let same = |c: &Change| {
            c.by == self.me
                && matches!(&c.what, What::AddRival { interpretations } if *interpretations == rival.interpretations)
        };
        let gone: HashSet<Id> = self.known.usable().flat_map(|(_, c)| c.removes()).copied().collect();
        let removes = self.known.usable().filter(|(id, c)| same(c) && !gone.contains(id)).map(|(id, _)| id);
        let removes = removes.collect();
        self.withdraw(removes, |removes| What::RemoveRival { removes })
    }

    /// Take back one's own changes. Of private ones nothing remains.
    fn withdraw(&mut self, ids: Vec<Id>, what: fn(Vec<Id>) -> What) -> Result<()> {
        let (private, mut shared): (Vec<Id>, Vec<Id>) = ids.into_iter().partition(|id| self.known.is_private(*id));
        if !private.is_empty() {
            self.store.at_once(|| private.into_iter().try_for_each(|id| self.store.remove(id)))?;
            self.reload()?;
        }
        if shared.is_empty() {
            return Ok(());
        }
        shared.sort();
        self.act(what(shared)).map(drop)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn add_evidence(
        &mut self,
        interpretation: Id,
        source: Id,
        start: usize,
        end: usize,
        quote: &str,
        bearing: Bearing,
        why: &str,
    ) -> Result<Id> {
        let me = self.require_me()?;
        self.interpretation(interpretation)?;
        self.check_quote(source, start, end, quote)?;
        let why = remark(why)?;
        let same = |e: &Evidence| {
            (e.interpretation, e.source, e.coder, e.start, e.end) == (interpretation, source, me, start, end)
                && (e.bearing, &e.why) == (bearing, &why)
        };
        if self.state.evidence.iter().any(same) {
            return msg("You have already added this passage in the same way.");
        }
        let private = self.known.is_private(interpretation);
        self.record(What::AddEvidence { interpretation, source, start, end, bearing, why }, Some(me), private)
    }

    /// Remove your own evidence. Other people's can't be removed.
    pub fn remove_evidence(&mut self, id: Id) -> Result<()> {
        if !self.state.evidence.iter().any(|e| e.id == id && Some(e.coder) == self.me) {
            return msg("You can only remove your own evidence.");
        }
        self.withdraw(vec![id], |removes| What::RemoveEvidence { removes })
    }

    fn check_quote(&self, source: Id, start: usize, end: usize, quote: &str) -> Result<()> {
        let text = self.known.text(self.source(source)?.sha256).unwrap_or_default();
        let selected = text.get(start..end).unwrap_or_default();
        if quote.trim().is_empty() || !selected.iter().copied().eq(quote.chars()) {
            return msg("The selection doesn't match the source's text. Please select it again.");
        }
        Ok(())
    }

    // ---- the shared folder ---------------------------------------------------------------------

    /// Choose where this project is shared: an empty folder, or one it is in already.
    pub fn connect(&mut self, folder: &str) -> Result<()> {
        let folder = Path::new(folder.trim());
        if let Some(other) = folder::inspect(folder)? {
            if other != self.id()? {
                return msg("That folder holds a different Strand project.");
            }
        }
        if folder.canonicalize()?.starts_with(self.root.canonicalize()?) {
            return msg("That is where Strand keeps its own files. Choose another folder.");
        }
        let Some(name) = folder.to_str() else { return msg("That folder's name can't be used.") };
        self.store.at_once(|| {
            self.store.set("folder", name)?;
            self.store.db.execute_batch(
                "UPDATE changes SET in_folder = 0, file = NULL; DELETE FROM files; DELETE FROM outgoing;",
            )?;
            Ok(())
        })?;
        self.seen = Seen::default();
        self.receive().map(drop)
    }

    /// Copy a shared project onto this computer. `root` must not exist yet.
    pub fn join(folder: &str, root: &Path) -> Result<Self> {
        let folder = folder.trim();
        let Some(id) = folder::inspect(Path::new(folder))? else {
            return msg("There is no Strand project in that folder. If it was just shared with you, it may still be arriving.");
        };
        if root.exists() {
            return msg("There is already something in that place.");
        }
        let joined = (|| {
            let store = Store::create(root)?;
            store.set("project", &id.to_string())?;
            store.set("folder", folder)?;
            store.set("device", &random_name())?;
            store.set("next", "1")?;
            let mut project = Self::load(store)?;
            // The PDFs can follow while the user is already looking around.
            if let Some(search) = project.search()? {
                project.take_in(search.run())?;
            }
            if project.known.get(id).is_none() {
                return msg("The project hasn't finished arriving on this computer. Try again in a while.");
            }
            Ok(project)
        })();
        if joined.is_err() {
            let _ = fs::remove_dir_all(root);
        }
        joined
    }

    /// Prepare a look at the shared folder, or `None` without one. Running it can
    /// take long, and needs nothing of the project.
    pub fn search(&self) -> Result<Option<Search>> {
        let Some(folder) = self.store.get("folder")? else { return Ok(None) };
        Ok(Some(Search {
            project: self.id()?,
            folder: folder.into(),
            used: self.store.used_files()?.into_iter().map(|f| (f.name.clone(), f)).collect(),
            texts: self.store.text_ids()?.into_iter().collect(),
            wanted: self.known.wanted_texts(),
            wanted_pdfs: self.known.pdfs().difference(&self.store.pdf_ids()?).copied().collect(),
            pdf_dir: self.store.pdf_dir(),
        }))
    }

    /// Look at the shared folder now. Returns whether anything changed.
    pub fn receive(&mut self) -> Result<bool> {
        let mut changed = false;
        // PDFs are only fetched once there is nothing else.
        while let Some(search) = self.search()? {
            if !self.take_in(search.run())? {
                break;
            }
            changed = true;
        }
        Ok(changed)
    }

    /// Use what a search found. Returns whether anything changed.
    pub fn take_in(&mut self, found: Found) -> Result<bool> {
        // The user may have chosen another folder during the search.
        if self.store.get("folder")?.map(PathBuf::from) != Some(found.folder) {
            return Ok(false);
        }
        let files = found.files;
        let seen = Seen {
            unreachable: found.unreachable,
            incomplete: found.incomplete,
            newer: found.newer,
            gone: found.gone,
            unexpected: found.unexpected,
        };
        let changed = !files.is_empty() || !found.texts.is_empty() || found.pdfs > 0 || seen != self.seen;
        self.seen = seen;
        if files.is_empty() && found.texts.is_empty() {
            return Ok(changed);
        }

        let next: u64 = self.next()?;
        let own = self.store.used_files()?;
        // This copy was put back to an earlier state, or copied to another computer.
        let was_copied = files.iter().any(|(_, _, f)| {
            f.header.device == self.device
                && (f.header.number >= next
                    || own.iter().any(|u| {
                        u.device == self.device
                            && u.number == f.header.number
                            && u.checksum != f.checksum
                    }))
        });
        self.store.at_once(|| {
            for (id, text) in &found.texts {
                self.store.add_text(*id, text)?;
            }
            for (name, size, file) in &files {
                let h = &file.header;
                self.store.add_file(&UsedFile {
                    name: name.clone(),
                    person: h.person,
                    device: h.device.clone(),
                    number: h.number,
                    checksum: file.checksum,
                    previous: h.previous,
                    size: *size,
                })?;
                for (id, _, line) in &file.changes {
                    self.store.add_received(*id, line, name)?;
                }
            }
            if was_copied {
                self.store.become_new_device()?;
            }
            self.store.drop_sent_notes()
        })?;
        self.device = self.store.get("device")?.unwrap_or_else(random_name);

        let arrived = files.into_iter().flat_map(|(_, _, f)| f.changes);
        let arrived: Vec<(Id, Change, String)> = arrived.collect();
        if arrived.iter().any(|(id, ..)| self.known.is_private(*id)) {
            self.accept_as_shared(&arrived)?;
        } else {
            for (id, text) in &found.texts {
                self.known.add_text(*id, text);
            }
            for (id, change, _) in arrived {
                self.known.add(id, change, false);
            }
            self.refresh()?;
        }
        Ok(true)
    }

    /// After restoring a backup, something that is private here can turn out to
    /// have been shared since. What differs here goes on as a new, private interpretation,
    /// so that nothing is lost and nothing is shared that wasn't.
    fn accept_as_shared(&mut self, arrived: &[(Id, Change, String)]) -> Result<()> {
        let me = self.me;
        let shared: HashSet<Id> =
            arrived.iter().map(|(id, ..)| *id).filter(|id| self.known.is_private(*id)).collect();
        let here: Vec<Interpretation> =
            self.state.interpretations.iter().filter(|i| shared.contains(&i.id)).cloned().collect();
        // Linked to it here only.
        let of = |i: &Id, id: &Id| shared.contains(i) && !shared.contains(id) && self.known.is_private(*id);
        let evidence: Vec<Evidence> =
            self.state.evidence.iter().filter(|e| of(&e.interpretation, &e.id)).cloned().collect();
        let rival: Vec<Rival> =
            self.state.rivals.iter().filter(|r| r.interpretations.iter().any(|i| of(i, &r.id))).cloned().collect();
        self.store.at_once(|| {
            for (id, change) in self.known.usable().filter(|(id, _)| self.known.is_private(*id)) {
                if shared.contains(&id) {
                    self.store.db.execute("DELETE FROM private WHERE id = ?1", [id.to_string()])?;
                } else if change.edits().is_some_and(|(of, _)| shared.contains(&of)) {
                    self.store.set_aside(id)?;
                }
            }
            Ok(())
        })?;
        self.reload()?;

        let mut copies: HashMap<Id, Id> = HashMap::new();
        let mut made = Vec::new();
        for old in here {
            let edit = |i: &Interpretation| InterpretationEdit {
                order: i.order.clone(),
                title: i.title.clone(),
                text: i.text.clone(),
                status: i.status.clone(),
            };
            let more = evidence.iter().any(|e| e.interpretation == old.id)
                || rival.iter().any(|r| r.interpretations.contains(&old.id));
            if more || !self.interpretation(old.id).is_ok_and(|now| edit(now) == edit(&old)) {
                let copy = self.new_interpretation(me.unwrap_or(old.created_by), edit(&old), true)?;
                copies.insert(old.id, copy[0].id);
                made.extend(copy);
            }
        }
        for e in &evidence {
            let Evidence { source, start, end, bearing, .. } = *e;
            let (interpretation, why) = (copies[&e.interpretation], e.why.clone());
            let what = What::AddEvidence { interpretation, source, start, end, bearing, why };
            made.push(self.make(what, Some(e.coder), true)?);
        }
        for r in &rival {
            let [one, other] = r.interpretations.map(|i| copies.get(&i).copied().unwrap_or(i));
            made.push(self.make(rivals(one, other), Some(r.coder), true)?);
        }
        self.save(made, None)?;
        let replaced = evidence.into_iter().map(|e| e.id).chain(rival.into_iter().map(|r| r.id));
        self.store.at_once(|| replaced.into_iter().try_for_each(|id| self.store.remove(id)))?;
        self.reload()
    }

    fn next(&self) -> Result<u64> {
        Ok(self.store.get("next")?.and_then(|n| n.parse().ok()).unwrap_or(1))
    }

    /// Write everything new to the shared folder, as one file. Returns how many
    /// changes were shared.
    pub fn share(&mut self, note: &str) -> Result<usize> {
        let me = self.require_me()?;
        let Some(folder) = self.store.get("folder")?.map(PathBuf::from) else {
            return msg("Choose a shared folder first.");
        };
        if !folder.is_dir() {
            return msg("The shared folder can't be reached. Your work is safe on this computer.");
        }
        self.finish_sharing(&folder)?;

        // Files with this device's name that it doesn't know: it was put back to
        // an earlier state. Its numbers can't be trusted, so start anew.
        let next = self.next()?;
        let names = fs::read_dir(folder.join(folder::device_dir(me, &self.device)));
        let ahead = names.into_iter().flatten().flatten().any(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            name.get(..6).and_then(|n| n.parse::<u64>().ok()).is_some_and(|n| n >= next)
        });
        if ahead {
            self.store.at_once(|| self.store.become_new_device())?;
            self.device = self.store.get("device")?.unwrap_or_else(random_name);
        }

        let note = hide_titles(plain(note).trim());
        if !note.is_empty() {
            self.act(What::Note { text: note })?;
        }
        let mut waiting = self.store.not_in_folder()?;
        // Don't pass on what colleagues would refuse.
        waiting.retain(|s| self.known.verdict(s.id) == Some(Verdict::Usable));
        let count = waiting.len();
        let mut lines: Vec<String> = Vec::new();
        let mut size = 0;
        let mut files = Vec::new();
        for change in waiting {
            if !lines.is_empty() && size + change.line.len() > FULL_SHARE {
                files.push(std::mem::take(&mut lines));
                size = 0;
            }
            size += change.line.len();
            lines.push(change.line);
        }
        if !lines.is_empty() {
            files.push(lines);
        }
        self.store.at_once(|| files.iter().try_for_each(|lines| self.prepare(me, lines)))?;
        self.finish_sharing(&folder)?;
        Ok(count)
    }

    /// Fix what a share file contains, and use up its number.
    fn prepare(&self, me: Id, lines: &[String]) -> Result<()> {
        let number = self.next()?;
        let header = Header {
            strand: FORMAT,
            project: self.id()?,
            person: me,
            device: self.device.clone(),
            number,
            previous: self.store.get_id("previous")?,
        };
        let (checksum, body) = folder::write_share(&header, lines)?;
        if folder::read_share(&body).is_err() {
            return msg("Strand couldn't read back its own file, so nothing was shared.");
        }
        let name = folder::share_name(me, &self.device, number, checksum);
        let sql = "INSERT INTO outgoing (number, name, body) VALUES ((SELECT ifnull(max(number), 0) + 1 FROM outgoing), ?1, ?2)";
        self.store.db.execute(sql, params![name, body])?;
        self.store.set("next", &(number + 1).to_string())?;
        self.store.set("previous", &checksum.to_string())?;
        for line in lines {
            let sql = "UPDATE changes SET sent = 1 WHERE id = ?1";
            self.store.db.prepare_cached(sql)?.execute([Id::of(line.as_bytes()).to_string()])?;
        }
        self.store.drop_sent_notes()
    }

    /// Write the files that are ready, also after a crash or a full disk.
    fn finish_sharing(&self, folder: &Path) -> Result<()> {
        loop {
            let sql = "SELECT number, name, body FROM outgoing ORDER BY number LIMIT 1";
            let mut query = self.store.db.prepare(sql)?;
            let next = query
                .query_map([], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, Vec<u8>>(2)?))
                })?
                .next()
                .transpose()?;
            let Some((row, name, body)) = next else { return Ok(()) };
            let Ok(file) = folder::read_share(&body) else {
                return msg("This project's storage is damaged.");
            };
            let h = &file.header;
            for (_, change, _) in &file.changes {
                let What::AddSource { sha256, pdf, .. } = &change.what else { continue };
                let Some(text) = self.store.text(*sha256)? else {
                    return msg("A text is missing on this computer, so it can't be shared.");
                };
                let name = folder::text_name(h.person, &h.device, *sha256);
                folder::place(folder, &name, text.as_bytes())?;
                // A colleague's may still be on its way here. Then it is up to them.
                if let Some(bytes) = self.store.pdf(*pdf)? {
                    let name = folder::pdf_name(h.person, &h.device, *pdf);
                    folder::place(folder, &name, &bytes)?;
                }
            }
            folder::place(folder, &name, &body)?;
            self.store.at_once(|| {
                self.store.add_file(&UsedFile {
                    name: name.clone(),
                    person: h.person,
                    device: h.device.clone(),
                    number: h.number,
                    checksum: file.checksum,
                    previous: h.previous,
                    size: body.len() as u64,
                })?;
                for (id, _, line) in &file.changes {
                    self.store.add_received(*id, line, &name)?;
                }
                self.store.db.execute("DELETE FROM outgoing WHERE number = ?1", [row])?;
                Ok(())
            })?;
        }
    }

    /// One's own share files that disappeared or were damaged.
    fn lost_files(&self) -> Result<Vec<String>> {
        let lost: HashSet<&String> = self.seen.gone.iter().chain(&self.seen.incomplete).collect();
        if lost.is_empty() || self.seen.unreachable {
            return Ok(Vec::new());
        }
        let used = self.store.used_files()?;
        let own = used.into_iter().filter(|f| Some(f.person) == self.me);
        Ok(own.map(|f| f.name).filter(|n| lost.contains(n)).collect())
    }

    /// Share the contents of one's lost files once more, in a new file.
    pub fn share_again(&mut self) -> Result<usize> {
        let lost = self.lost_files()?;
        self.store.at_once(|| {
            for name in &lost {
                let sql = "UPDATE changes SET in_folder = 0, file = NULL WHERE file = ?1";
                self.store.db.execute(sql, [name])?;
                self.store.db.execute("DELETE FROM files WHERE name = ?1", [name])?;
            }
            Ok(())
        })?;
        self.seen.gone.retain(|n| !lost.contains(n));
        self.share("")
    }

    fn messages(&self) -> Result<Vec<String>> {
        if self.store.get("folder")?.is_none() {
            return Ok(Vec::new());
        }
        if self.seen.unreachable {
            return Ok(vec!["The shared folder can't be reached. You can keep working.".into()]);
        }
        let used = self.store.used_files()?;
        let who = |person: &str| {
            let coder = self.state.coders.iter().find(|c| c.id.short() == person);
            match coder {
                Some(c) if Some(c.id) == self.me => "you".to_string(),
                Some(c) => c.name.clone(),
                None => "someone new".into(),
            }
        };
        let owner = |name: &String| who(name.split('/').nth(1).unwrap_or_default());
        let count = |names: Vec<String>| {
            let mut counts: BTreeMap<String, usize> = BTreeMap::new();
            names.into_iter().for_each(|n| *counts.entry(n).or_default() += 1);
            counts.into_iter().map(|(who, n)| (who, if n == 1 { "A file".into() } else { format!("{n} files") }, n))
        };
        let mut out = Vec::new();

        let known_files: HashSet<&Id> = used.iter().map(|f| &f.checksum).collect();
        let missing = used.iter().filter(|f| f.previous.as_ref().is_some_and(|p| !known_files.contains(p)));
        let late: Vec<String> = missing.map(|f| who(&f.person.short())).collect();
        for (who, _, _) in count(late) {
            out.push(format!("Waiting for an earlier file from {who}."));
        }
        for (who, files, _) in count(self.seen.incomplete.iter().map(owner).collect()) {
            out.push(format!("{files} from {who} hasn't arrived completely, or is damaged. Strand keeps trying."));
        }
        let held = self.known.held();
        if held > 0 {
            out.push(format!("{held} received change(s) will be used as soon as what they build on has arrived."));
        }
        let pdfs = self.store.pdf_ids()?;
        for source in self.state.sources.iter().filter(|s| !pdfs.contains(&s.pdf)) {
            out.push(format!("The PDF of \u{201c}{}\u{201d} isn't here yet, or was damaged. Strand keeps looking for it in the shared folder.", source.title));
        }
        for (who, files, _) in count(self.seen.newer.iter().map(owner).collect()) {
            out.push(format!("{files} from {who} can only be read by a newer version of Strand. Please update."));
        }
        for (who, files, n) in count(self.seen.gone.iter().map(owner).collect()) {
            let verb = if n == 1 { "is" } else { "are" };
            out.push(format!("{files} from {who} {verb} no longer in the shared folder. Nothing was removed from the project."));
        }
        let mut refused = Vec::new();
        for id in self.known.refused() {
            refused.push(self.store.file_of(id)?.as_ref().map_or_else(|| "someone".into(), owner));
        }
        for (who, _, n) in count(refused) {
            out.push(format!("{n} change(s) in files from {who} were refused, because Strand itself would never make them."));
        }
        if let Some(first) = self.seen.unexpected.first() {
            let more = match self.seen.unexpected.len() {
                1 => String::new(),
                n => format!(" and {} other file(s)", n - 1),
            };
            out.push(format!("Strand ignores \u{201c}{first}\u{201d}{more} in the shared folder, because it isn't part of the project."));
        }
        Ok(out)
    }

    // ---- backups -------------------------------------------------------------------------------------

    /// Everything in one file, including what is private and unshared changes.
    pub fn back_up(&self, target: &Path) -> Result<()> {
        let Some(dir) = target.parent().and_then(|d| d.canonicalize().ok()) else {
            return msg("That folder doesn't exist.");
        };
        let shared = self.store.get("folder")?.and_then(|f| Path::new(&f).canonicalize().ok());
        if shared.is_some_and(|shared| dir.starts_with(shared)) {
            return msg("That is the shared folder. A backup holds what is private too, so save it somewhere else.");
        }
        if dir.starts_with(self.root.canonicalize()?) {
            return msg("Save the backup outside Strand's own storage.");
        }
        let tmp = dir.join(format!("~strand-{}.tmp", random_name()));
        let written = (|| {
            self.store.copy_to(&tmp)?;
            let db = Connection::open(&tmp)?;
            db.execute_batch("CREATE TABLE pdfs (sha256 TEXT PRIMARY KEY, body BLOB NOT NULL) STRICT;")?;
            let kept = self.store.pdf_ids()?;
            for id in self.known.pdfs().intersection(&kept) {
                if let Some(body) = self.store.pdf(*id)? {
                    db.execute("INSERT INTO pdfs VALUES (?1, ?2)", params![id.to_string(), body])?;
                }
            }
            drop(db);
            fs::File::open(&tmp)?.sync_all()?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
            }
            fs::rename(&tmp, target)?;
            Ok(())
        })();
        if written.is_err() {
            let _ = fs::remove_file(&tmp);
        }
        written
    }

    /// Put a backup back as a new project in `root`, which must not exist yet.
    /// It becomes a device of its own, so that no number is used twice, and the
    /// shared folder has to be chosen again.
    pub fn restore(backup: &Path, root: &Path) -> Result<Self> {
        if root.exists() {
            return msg("There is already something in that place.");
        }
        let unreadable = |_| Error::Message("That file isn't a Strand backup, or it is damaged.".into());
        let from = Connection::open_with_flags(backup, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(unreadable)?;
        from.execute_batch("PRAGMA trusted_schema = OFF;").map_err(unreadable)?;
        check_format(&from).map_err(|e| match e {
            Error::Message(m) if m.contains("newer") || m == OLD_PROJECT => Error::Message(m),
            _ => Error::Message("That file isn't a Strand backup, or it is damaged.".into()),
        })?;
        let restored = (|| {
            let store = Store::create(root)?;
            store.at_once(|| {
                for name in ["project", "me"] {
                    if let Some(value) = setting(&from, name)? {
                        store.set(name, &value)?;
                    }
                }
                store.become_new_device()?;
                // Row by row, so that nothing else in the file comes along.
                let mut rows = from.prepare("SELECT id, line, sent FROM changes ORDER BY rowid")?;
                let mut rows = rows.query([])?;
                while let Some(r) = rows.next()? {
                    let row: (String, String, i64) = (r.get(0)?, r.get(1)?, r.get(2)?);
                    store.db.execute("INSERT INTO changes VALUES (?1, ?2, ?3, 0, NULL)", params![row.0, row.1, row.2])?;
                }
                let mut rows = from.prepare("SELECT id, line, old FROM private ORDER BY rowid")?;
                let mut rows = rows.query([])?;
                while let Some(r) = rows.next()? {
                    let row: (String, String, i64) = (r.get(0)?, r.get(1)?, r.get(2)?);
                    store.db.execute("INSERT INTO private VALUES (?1, ?2, ?3)", params![row.0, row.1, row.2])?;
                }
                let mut rows = from.prepare("SELECT id, body, source FROM notes")?;
                let mut rows = rows.query([])?;
                while let Some(r) = rows.next()? {
                    let row: (String, String, Option<String>) = (r.get(0)?, r.get(1)?, r.get(2)?);
                    // One that can't be read would keep the whole project from opening.
                    serde_json::from_str::<NoteText>(&row.1)?;
                    store.db.execute("INSERT INTO notes VALUES (?1, ?2, ?3)", params![row.0, row.1, row.2])?;
                }
                let mut rows = from.prepare("SELECT sha256, body FROM texts")?;
                let mut rows = rows.query([])?;
                while let Some(r) = rows.next()? {
                    let row: (String, String) = (r.get(0)?, r.get(1)?);
                    store.db.execute("INSERT INTO texts VALUES (?1, ?2)", params![row.0, row.1])?;
                }
                Ok(())
            })?;
            let project = Self::load(store)?;
            let wanted = project.known.pdfs();
            let mut rows = from.prepare("SELECT sha256, body FROM pdfs")?;
            let mut rows = rows.query([])?;
            while let Some(r) = rows.next()? {
                let (id, body): (String, Vec<u8>) = (r.get(0)?, r.get(1)?);
                let id = id.parse::<Id>().ok().filter(|id| wanted.contains(id) && Id::of(&body) == *id);
                let Some(id) = id else {
                    return msg("That file isn't a Strand backup, or it is damaged.");
                };
                project.store.add_pdf(id, &body)?;
            }
            Ok(project)
        })();
        if restored.is_err() {
            let _ = fs::remove_dir_all(root);
        }
        restored
    }
}

fn rivals(one: Id, other: Id) -> What {
    What::AddRival { interpretations: [one.min(other), one.max(other)] }
}

fn first_version(interpretation: Id, first: InterpretationEdit) -> What {
    let InterpretationEdit { order, title, text, status } = first;
    What::EditInterpretation {
        interpretation,
        set: Set::from([
            (Field::Order, order.into()),
            (Field::Title, title.into()),
            (Field::Text, text.into()),
            (Field::Status, status.into()),
        ]),
        replaces: INTERPRETATION_FIELDS.iter().map(|f| (*f, vec![interpretation])).collect(),
    }
}

/// `2027-01-08` as people write it.
fn in_words(date: &str) -> String {
    const MONTHS: [&str; 12] = [
        "January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
        "November", "December",
    ];
    let month: usize = date[5..7].parse().unwrap_or(1);
    format!("{} {} {}", date[8..].trim_start_matches('0'), MONTHS[month - 1], &date[..4])
}

/// Now, but always after the last time, so that no two changes are identical.
fn later(last: OffsetDateTime) -> OffsetDateTime {
    OffsetDateTime::now_utc().max(last + Duration::microseconds(1))
}
