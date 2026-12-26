//! What the interface gets to see.

use serde::Serialize;
use serde_json::Value;

use crate::change::{Bearing, Field, Heads};
use crate::id::Id;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Coder {
    pub id: Id,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Source {
    pub id: Id,
    pub title: String,
    pub pdf: Id,
    pub sha256: Id,
    /// In Unicode code points.
    pub length: usize,
    /// Where each page of the PDF starts, in code points.
    pub pages: Vec<usize>,
    pub added_by: Id,
    pub added_at: String,
}

/// Why something that was deleted is still here.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Kept {
    pub deleted_by: Vec<Id>,
    /// Still in use, rather than changed by someone else.
    pub in_use: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Code {
    pub id: Id,
    pub name: String,
    pub definition: String,
    pub colour: String,
    pub parent: Option<Id>,
    /// The current versions of each field; pass them back when editing.
    pub heads: Heads,
    pub kept: Option<Kept>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Memo {
    pub id: Id,
    pub title: String,
    pub text: String,
    pub created_by: Id,
    pub created_at: String,
    pub heads: Heads,
    pub kept: Option<Kept>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Coding {
    pub id: Id,
    pub source: Id,
    pub code: Id,
    pub coder: Id,
    /// Code points into the text, end exclusive.
    pub start: usize,
    pub end: usize,
    pub quote: String,
    pub created_at: String,
    /// More than one if the same person did this on two computers.
    #[serde(skip)]
    pub all: Vec<Id>,
}

/// What someone made of a passage at one moment. Never edited: reading it again
/// adds another beside it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Reading {
    pub id: Id,
    pub source: Id,
    pub coder: Id,
    pub start: usize,
    pub end: usize,
    pub quote: String,
    pub text: String,
    pub created_at: String,
}

/// What someone thinks is going on. Always provisional.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Explanation {
    pub id: Id,
    pub statement: String,
    /// `considering`, `holding` or `rejected`, and on the lines below it why.
    pub status: String,
    pub created_by: Id,
    pub created_at: String,
    pub heads: Heads,
    pub kept: Option<Kept>,
}

/// Two explanations of the same thing.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Rival {
    pub id: Id,
    pub explanations: [Id; 2],
    pub coder: Id,
}

/// A passage that bears on an explanation.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Evidence {
    pub id: Id,
    pub explanation: Id,
    pub source: Id,
    pub coder: Id,
    pub start: usize,
    pub end: usize,
    pub quote: String,
    pub bearing: Bearing,
    /// May be empty.
    pub why: String,
    pub created_at: String,
}

/// A passage that doesn't fit what someone expected.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Puzzle {
    pub id: Id,
    pub source: Id,
    pub coder: Id,
    pub start: usize,
    pub end: usize,
    pub quote: String,
    pub text: String,
    pub created_at: String,
    /// `None` while it is open. Otherwise `strand:explanation/<id>`, or why it no longer puzzles.
    pub answer: Option<String>,
    pub heads: Heads,
}

/// What format 4 added. Each list has the oldest first.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Thinking {
    pub explanations: Vec<Explanation>,
    pub rivals: Vec<Rival>,
    pub evidence: Vec<Evidence>,
    pub puzzles: Vec<Puzzle>,
}

/// People changed the same thing without seeing each other's change.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Decision {
    pub item: Id,
    pub field: Field,
    /// The name of the code or memo, or the start of an explanation or puzzle.
    pub subject: String,
    pub versions: Vec<Version>,
    /// For the text of memos: all versions in one.
    pub all: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Version {
    pub ids: Vec<Id>,
    pub value: Value,
    pub by: Vec<Id>,
    pub at: String,
    /// This is itself a decision between earlier versions.
    pub decided: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Notice {
    pub item: Id,
    pub text: String,
}

/// The project, worked out from the usable changes.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct State {
    pub name: String,
    pub coders: Vec<Coder>,
    pub sources: Vec<Source>,
    pub codes: Vec<Code>,
    pub codings: Vec<Coding>,
    pub memos: Vec<Memo>,
    /// Oldest first.
    pub readings: Vec<Reading>,
    pub decisions: Vec<Decision>,
    pub notices: Vec<Notice>,
    /// Counted in the fingerprint only if there is any, so that colleagues with an
    /// older version see the same one until then.
    #[serde(skip)]
    pub thinking: Thinking,
}

/// Everything the interface needs except the texts themselves.
#[derive(Debug, Clone, Serialize)]
pub struct Snapshot {
    pub path: String,
    /// Higher for a newer snapshot.
    pub revision: u64,
    pub id: Id,
    pub me: Option<Id>,
    #[serde(flatten)]
    pub state: State,
    #[serde(flatten)]
    pub thinking: Thinking,
    /// Memos that exist only on this computer.
    pub private: Vec<Id>,
    /// Sources and memos that were never shared, so they can still be taken back.
    pub unsent: Vec<Id>,
    /// Sources whose PDF isn't on this computer yet.
    pub without_pdf: Vec<Id>,
    pub folder: Option<String>,
    /// Changes that aren't in the shared folder yet.
    pub unshared: usize,
    /// About the shared folder: what is missing, damaged or unexpected.
    pub messages: Vec<String>,
    /// Some of one's own files are gone from the shared folder, or damaged.
    pub can_share_again: bool,
    /// Equal for everyone who has exactly the same shared project.
    pub fingerprint: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HistoryEntry {
    pub author: String,
    pub message: String,
    pub at: String,
}
