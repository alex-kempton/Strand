//! Who did what and when, told from the changes.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::change::{as_id, Change, Field, What};
use crate::id::Id;
use crate::known::Known;
use crate::model::HistoryEntry;

/// Newest first. With `item`, only changes to that code or memo itself.
/// `earlier` are versions of memos from before they were shared.
pub(crate) fn history(
    known: &Known,
    earlier: &[(Id, Change)],
    item: Option<Id>,
    limit: usize,
) -> Vec<HistoryEntry> {
    let mut all: HashMap<Id, &Change> = known.usable().collect();
    let shared: HashSet<Id> = all.keys().copied().collect();
    all.extend(earlier.iter().map(|(id, c)| (*id, c)));

    // A wrong clock can't put a change before something it builds on.
    let mut places: HashMap<Id, (&str, usize)> = HashMap::new();
    for (id, change) in known.usable().chain(earlier.iter().map(|(id, c)| (*id, c))) {
        let after = change.mentions().iter().filter_map(|m| places.get(m)).copied().max();
        let own = (change.at.as_str(), 0);
        let place = after.map_or(own, |(at, depth)| own.max((at, depth + 1)));
        places.insert(id, place);
    }
    let mut order: Vec<Id> = places.keys().copied().collect();
    order.sort_by_key(|id| (places[id], *id));

    let mut told = Teller { all: &all, names: HashMap::new() };
    let mut entries = Vec::new();
    for id in order {
        let change = all[&id];
        let about = change.edits().map_or(id, |(of, _)| of);
        // The name something had at the time.
        let message = told.tell(change);
        for field in [Field::Name, Field::Title] {
            if let Some(Value::String(name)) = change.value(field) {
                told.names.insert(about, name);
            }
        }
        let Some(mut message) = message else { continue };
        if item.is_some_and(|item| item != about) {
            continue;
        }
        if known.is_private(id) || !shared.contains(&id) {
            message.push_str(" (private)");
        }
        let author = told.person(change.by.unwrap_or(id));
        entries.push(HistoryEntry { author, message, at: change.at.clone() });
    }
    entries.reverse();
    entries.truncate(limit);
    entries
}

struct Teller<'a> {
    all: &'a HashMap<Id, &'a Change>,
    names: HashMap<Id, String>,
}

impl Teller<'_> {
    fn person(&self, id: Id) -> String {
        match self.all.get(&id).map(|c| &c.what) {
            Some(What::AddPerson { name }) => name.clone(),
            _ => "Unknown".into(),
        }
    }

    fn source(&self, id: &Id) -> &str {
        match self.all.get(id).map(|c| &c.what) {
            Some(What::AddSource { title, .. }) => title,
            _ => "a source",
        }
    }

    fn name(&self, id: &Id) -> &str {
        self.names.get(id).map(String::as_str).filter(|n| !n.is_empty()).unwrap_or("Untitled")
    }

    fn tell(&self, change: &Change) -> Option<String> {
        Some(match &change.what {
            What::CreateProject { name } => format!("Created the project \u{201c}{name}\u{201d}"),
            What::AddPerson { .. } => "Joined the project".into(),
            What::AddSource { title, .. } => format!("Added source \u{201c}{title}\u{201d}"),
            What::AddCode { name, .. } => format!("Added code \u{201c}{name}\u{201d}"),
            What::EditCode { code, set, .. } => {
                let what: Vec<String> =
                    set.iter().map(|(field, value)| self.edit(change, *field, value)).collect();
                format!("Code \u{201c}{}\u{201d}: {}", self.name(code), what.join(", "))
            }
            What::DeleteCode { code, .. } => {
                format!("Deleted code \u{201c}{}\u{201d}", self.name(code))
            }
            // Its first title and text follow at once.
            What::AddMemo {} => return None,
            What::EditMemo { memo, set, replaces } => {
                if replaces.values().any(|ids| ids.contains(memo)) {
                    let title = set.get(&Field::Title).and_then(Value::as_str);
                    let title = title.unwrap_or_else(|| self.name(memo));
                    return Some(format!("Added memo \u{201c}{title}\u{201d}"));
                }
                let what: Vec<String> =
                    set.iter().map(|(field, value)| self.edit(change, *field, value)).collect();
                match what.join(", ") {
                    text if text == EDITED => {
                        format!("Edited memo \u{201c}{}\u{201d}", self.name(memo))
                    }
                    text => format!("Memo \u{201c}{}\u{201d}: {text}", self.name(memo)),
                }
            }
            What::DeleteMemo { memo, .. } => {
                format!("Deleted memo \u{201c}{}\u{201d}", self.name(memo))
            }
            What::AddCoding { source, code, .. } => format!(
                "Coded a passage in \u{201c}{}\u{201d} as \u{201c}{}\u{201d}",
                self.source(source),
                self.name(code)
            ),
            What::RemoveCoding { removes } => match self.all.get(&removes[0]).map(|c| &c.what) {
                Some(What::AddCoding { source, code, .. }) => format!(
                    "Removed \u{201c}{}\u{201d} from a passage in \u{201c}{}\u{201d}",
                    self.name(code),
                    self.source(source)
                ),
                _ => "Removed a code from a passage".into(),
            },
            What::AddReading { source, .. } => {
                format!("Annotated a passage in \u{201c}{}\u{201d}", self.source(source))
            }
            What::RemoveReading { removes } => match self.all.get(&removes[0]).map(|c| &c.what) {
                Some(What::AddReading { source, .. }) => {
                    format!("Removed an annotation of a passage in \u{201c}{}\u{201d}", self.source(source))
                }
                _ => "Removed an annotation".into(),
            },
            What::Note { text } => format!("Shared with a note: {text}"),
        })
    }

    fn edit(&self, change: &Change, field: Field, value: &Value) -> String {
        let text = value.as_str().unwrap_or_default();
        // What it says is one of several versions it replaces: a choice.
        let replaced = change.edits().and_then(|(_, r)| r.get(&field)).map_or(&[][..], Vec::as_slice);
        let before: Vec<(Id, Value)> = replaced
            .iter()
            .filter_map(|id| Some((*id, self.all.get(id)?.value(field)?)))
            .collect();
        let rivals: Vec<&(Id, Value)> = before.iter().filter(|(_, v)| v != value).collect();
        let what = match field {
            Field::Name => "name",
            Field::Definition => "definition",
            Field::Colour => "colour",
            Field::Parent => "place in the tree",
            Field::Title => "title",
            Field::Text => "text",
        };
        let whose = |id: &Id| {
            let by = self.all.get(id).and_then(|c| c.by);
            match by {
                Some(by) if Some(by) == change.by => "their own".to_string(),
                Some(by) => format!("{}'s", self.person(by)),
                None => "another".into(),
            }
        };
        if let (Some((kept, _)), false) = (before.iter().find(|(_, v)| v == value), rivals.is_empty()) {
            let others: Vec<String> = rivals.iter().map(|(id, _)| whose(id)).collect();
            return format!("kept {} {what} over {}", whose(kept), others.join(" and "));
        }
        if field == Field::Text && rivals.iter().any(|(_, v)| *v != rivals[0].1) {
            let mut parts: Vec<String> = rivals.iter().map(|(id, _)| whose(id)).collect();
            parts.sort_by_key(|p| (p == "their own", p.clone()));
            parts.dedup();
            return format!("combined {} text", parts.join(" and "));
        }
        match field {
            Field::Name | Field::Title => format!("renamed it to \u{201c}{text}\u{201d}"),
            Field::Definition if text.trim().is_empty() => "removed its definition".into(),
            Field::Definition => format!("changed its definition to \u{201c}{text}\u{201d}"),
            Field::Colour => "changed its colour".into(),
            Field::Parent if as_id(value).is_none() => "moved it to the top level".into(),
            Field::Parent => {
                let parent = as_id(value).unwrap_or(Id([0; 32]));
                format!("moved it under \u{201c}{}\u{201d}", self.name(&parent))
            }
            Field::Text => EDITED.into(),
        }
    }
}

const EDITED: &str = "changed its text";
