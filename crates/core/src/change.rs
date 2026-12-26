//! The changes a project consists of, and what each may look like on its own.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{msg, Result};
use crate::id::{is_hex, Id};

pub const FORMAT: u32 = 3;

// These limits are part of the format: a change that one computer accepts must
// be accepted by all.
pub(crate) const MAX_SOURCE: usize = 50 << 20;
pub(crate) const MAX_MEMO: usize = 5 << 20;
pub(crate) const MAX_FIELD: usize = 100_000;
const MAX_TITLE: usize = 1_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Field {
    Name,
    Definition,
    Colour,
    Parent,
    Title,
    Text,
}

pub const CODE_FIELDS: [Field; 4] = [Field::Name, Field::Definition, Field::Colour, Field::Parent];
pub const MEMO_FIELDS: [Field; 2] = [Field::Title, Field::Text];

/// For each field, the versions a change replaces or an editor was looking at.
pub type Heads = BTreeMap<Field, Vec<Id>>;
pub type Set = BTreeMap<Field, Value>;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "change", rename_all = "kebab-case")]
pub(crate) enum What {
    CreateProject { name: String },
    AddPerson { name: String },
    AddSource {
        title: String,
        /// SHA-256 of the PDF.
        pdf: Id,
        /// SHA-256 of its text, which all positions refer to.
        sha256: Id,
        length: usize,
        pages: Vec<usize>,
        extractor: String,
    },
    AddCode { name: String, definition: String, colour: String, parent: Option<Id> },
    EditCode { code: Id, set: Set, replaces: Heads },
    DeleteCode { code: Id, replaces: Heads },
    /// Says nothing about the memo, because it is made while the memo may still
    /// be private.
    AddMemo {},
    EditMemo { memo: Id, set: Set, replaces: Heads },
    DeleteMemo { memo: Id, replaces: Heads },
    AddCoding { source: Id, code: Id, start: usize, end: usize },
    RemoveCoding { removes: Vec<Id> },
    AddReading { source: Id, start: usize, end: usize, text: String },
    RemoveReading { removes: Vec<Id> },
    Note { text: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Change {
    #[serde(flatten)]
    pub what: What,
    /// Nobody, for `AddPerson`: the change is the person.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<Id>,
    pub on: String,
    pub at: String,
}

impl Change {
    pub fn line(&self) -> Result<String> {
        Ok(serde_json::to_string(self)?)
    }

    /// `None` unless this is exactly the line Strand itself would write. That
    /// rules out unknown fields, which would otherwise be silently ignored.
    pub fn parse(line: &str) -> Option<Change> {
        let change: Change = serde_json::from_str(line).ok()?;
        (change.line().ok()? == line).then_some(change)
    }

    /// Every other change this one can't do without.
    pub fn mentions(&self) -> Vec<Id> {
        let mut ids: Vec<Id> = self.by.into_iter().collect();
        let mut fields = |of: &Id, replaces: &Heads| {
            ids.push(*of);
            ids.extend(replaces.values().flatten());
        };
        match &self.what {
            What::CreateProject { .. } | What::AddPerson { .. } | What::AddSource { .. } => {}
            What::AddMemo {} | What::Note { .. } => {}
            What::AddCode { parent, .. } => ids.extend(parent),
            What::EditCode { code, set, replaces } => {
                fields(code, replaces);
                ids.extend(set.get(&Field::Parent).and_then(as_id));
            }
            What::DeleteCode { code: of, replaces } => fields(of, replaces),
            What::EditMemo { memo: of, replaces, .. } => fields(of, replaces),
            What::DeleteMemo { memo: of, replaces } => fields(of, replaces),
            What::AddCoding { source, code, .. } => ids.extend([source, code]),
            What::AddReading { source, .. } => ids.push(*source),
            What::RemoveCoding { removes } | What::RemoveReading { removes } => ids.extend(removes),
        }
        ids
    }

    /// The code or memo whose versions this is about.
    pub fn edits(&self) -> Option<(Id, &Heads)> {
        match &self.what {
            What::EditCode { code: id, replaces, .. }
            | What::DeleteCode { code: id, replaces }
            | What::EditMemo { memo: id, replaces, .. }
            | What::DeleteMemo { memo: id, replaces } => Some((*id, replaces)),
            _ => None,
        }
    }

    /// The value this gives a field, if it does.
    pub fn value(&self, field: Field) -> Option<Value> {
        match &self.what {
            What::AddCode { name, definition, colour, parent } => Some(match field {
                Field::Name => name.clone().into(),
                Field::Definition => definition.clone().into(),
                Field::Colour => colour.clone().into(),
                Field::Parent => serde_json::to_value(parent).ok()?,
                _ => return None,
            }),
            What::AddMemo {} => MEMO_FIELDS.contains(&field).then(|| "".into()),
            What::EditCode { set, .. } | What::EditMemo { set, .. } => set.get(&field).cloned(),
            _ => None,
        }
    }

    pub fn deletes(&self) -> bool {
        matches!(self.what, What::DeleteCode { .. } | What::DeleteMemo { .. })
    }

    /// Rules that need nothing but the change itself.
    pub fn check(&self) -> Result<()> {
        let fields = |set: &Set, replaces: &Heads, allowed: &[Field]| {
            !set.is_empty()
                && set.keys().eq(replaces.keys())
                && set.keys().all(|f| allowed.contains(f))
                && replaces.values().all(|ids| in_order(ids))
                && set.iter().all(|(field, value)| valid(*field, value))
        };
        let all = |replaces: &Heads, fields: &[Field]| {
            replaces.keys().eq(fields) && replaces.values().all(|ids| in_order(ids))
        };
        let ok = match &self.what {
            What::CreateProject { name } | What::AddPerson { name } => is_title(name),
            What::AddSource { title, length, pages, extractor, .. } => {
                is_title(title)
                    && is_text(extractor, MAX_TITLE)
                    && *length <= MAX_SOURCE
                    && pages.is_sorted()
                    && pages.last().is_none_or(|p| p <= length)
            }
            What::AddCode { name, definition, colour, .. } => {
                is_title(name) && is_text(definition, MAX_FIELD) && valid_colour(colour)
            }
            What::EditCode { set, replaces, .. } => fields(set, replaces, &CODE_FIELDS),
            What::EditMemo { set, replaces, .. } => fields(set, replaces, &MEMO_FIELDS),
            What::DeleteCode { replaces, .. } => all(replaces, &CODE_FIELDS),
            What::DeleteMemo { replaces, .. } => all(replaces, &MEMO_FIELDS),
            What::AddMemo {} => true,
            What::AddCoding { start, end, .. } => start < end,
            What::AddReading { start, end, text, .. } => {
                start < end && !text.trim().is_empty() && is_text(text, MAX_FIELD)
            }
            What::RemoveCoding { removes } | What::RemoveReading { removes } => in_order(removes),
            What::Note { text } => !text.trim().is_empty() && is_text(text, MAX_FIELD),
        };
        let person = matches!(self.what, What::AddPerson { .. });
        let signed = self.by.is_none() == person;
        if ok && signed && is_device(&self.on) && is_time(&self.at) {
            Ok(())
        } else {
            msg("This change isn't well-formed.")
        }
    }
}

pub(crate) fn as_id(value: &Value) -> Option<Id> {
    value.as_str()?.parse().ok()
}

fn valid(field: Field, value: &Value) -> bool {
    let text = |ok: &dyn Fn(&str) -> bool| value.as_str().is_some_and(ok);
    match field {
        Field::Name | Field::Title => text(&is_title),
        Field::Definition => text(&|t| is_text(t, MAX_FIELD)),
        Field::Text => text(&|t| is_text(t, MAX_MEMO)),
        Field::Colour => text(&valid_colour),
        Field::Parent => value.is_null() || as_id(value).is_some(),
    }
}

fn in_order(ids: &[Id]) -> bool {
    !ids.is_empty() && ids.windows(2).all(|w| w[0] < w[1])
}

/// Without control characters, which could disguise what a text says.
fn is_text(text: &str, limit: usize) -> bool {
    text.len() <= limit
        && text.chars().all(is_visible)
}

pub(crate) fn is_visible(c: char) -> bool {
    matches!(c, '\n' | '\t') || !(c.is_control() || c == '\u{feff}')
}

fn is_title(text: &str) -> bool {
    is_text(text, MAX_TITLE) && !text.is_empty() && text.trim() == text && !text.contains('\n')
}

pub(crate) fn is_device(name: &str) -> bool {
    name.len() == 16 && is_hex(name)
}

pub(crate) fn valid_colour(colour: &str) -> bool {
    let hex = colour.strip_prefix('#').unwrap_or("");
    hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit())
}

/// `2027-01-08T09:15:02.123456Z`: always equally long, so text order is time order.
pub(crate) fn time_text(t: time::OffsetDateTime) -> String {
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

fn is_time(text: &str) -> bool {
    text.len() == 27
        && time::OffsetDateTime::parse(text, &time::format_description::well_known::Rfc3339)
            .is_ok_and(|t| time_text(t) == text)
}

/// Links to memos must not carry a title, because the memo may be private.
pub(crate) fn hide_memo_titles(text: &str) -> String {
    const TARGET: &str = "](strand:memo/";
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find(TARGET) {
        out.push_str(&rest[..at]);
        let mut depth = 1;
        let mut open = None;
        for (i, c) in out.char_indices().rev() {
            match c {
                ']' => depth += 1,
                '[' => depth -= 1,
                '\n' => break,
                _ => {}
            }
            if depth == 0 {
                open = Some(i);
                break;
            }
        }
        // Without a clear beginning, clear the whole line rather than guess.
        let from = open.unwrap_or_else(|| out.rfind('\n').map_or(0, |i| i + 1));
        out.truncate(from);
        out.push_str("[memo");
        out.push_str(TARGET);
        rest = &rest[at + TARGET.len()..];
    }
    out + rest
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_strands_own_spelling_is_understood() {
        let at = time_text(time::OffsetDateTime::now_utc());
        let device = "0123456789abcdef".to_string();
        let id = Id::of(b"x");
        let heads = BTreeMap::from([(Field::Parent, vec![id])]);
        for what in [
            What::AddMemo {},
            What::AddCode { name: "é\"".into(), definition: "a\nb".into(), colour: "#aa3333".into(), parent: Some(id) },
            What::EditCode { code: id, set: BTreeMap::from([(Field::Parent, Value::Null)]), replaces: heads },
        ] {
            let change = Change { what, by: Some(id), on: device.clone(), at: at.clone() };
            change.check().unwrap();
            let line = change.line().unwrap();
            assert_eq!(Change::parse(&line), Some(change));
            assert_eq!(Change::parse(&line.replacen('{', "{ ", 1)), None);
            assert_eq!(Change::parse(&line.replacen('{', "{\"new\":1,", 1)), None);
            assert_eq!(Change::parse(&line.replacen("\"on\"", "\"extra\":1,\"on\"", 1)), None);
        }
    }

    #[test]
    fn memo_links_lose_their_titles() {
        let id = Id::of(b"x");
        for (before, after) in [
            ("see [Secret](strand:memo/ID) and [Trust](strand:code/ID)", "see [memo](strand:memo/ID) and [Trust](strand:code/ID)"),
            ("[Secret [x] y](strand:memo/ID)[b](strand:memo/ID)", "[memo](strand:memo/ID)[memo](strand:memo/ID)"),
            ("ok\nSecret](strand:memo/ID)", "ok\n[memo](strand:memo/ID)"),
        ] {
            let with = |t: &str| t.replace("ID", &id.to_string());
            assert_eq!(hide_memo_titles(&with(before)), with(after));
            assert_eq!(hide_memo_titles(&with(after)), with(after));
        }
    }
}
