use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Version of the on-disk layout. Projects with a higher number are refused.
pub const FORMAT: u32 = 1;

/// `project.json`
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProjectInfo {
    pub format: u32,
    pub id: Uuid,
    pub name: String,
}

/// `coders/<id>.json`
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Coder {
    pub id: Uuid,
    pub name: String,
}

/// `sources/<id>/source.json`. Never changes once written, like the
/// `content.txt` beside it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Source {
    pub id: Uuid,
    pub title: String,
    /// SHA-256 of `content.txt`.
    pub sha256: String,
    /// Length of `content.txt` in Unicode code points.
    pub length: usize,
    /// Where each page of the original starts, in code points.
    pub pages: Vec<usize>,
    pub original_sha256: Option<String>,
    pub extractor: String,
    pub added_by: Uuid,
    pub added_at: String,
}

/// `codes/<id>.json`
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Code {
    pub id: Uuid,
    pub name: String,
    pub definition: String,
    pub colour: String,
    pub parent: Option<Uuid>,
}

/// `memos/<id>/memo.json`. The text is in `text.md` beside it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemoInfo {
    pub id: Uuid,
    pub title: String,
    pub created_by: Uuid,
    pub created_at: String,
}

/// Memos are the researchers' own writing, so unlike sources they stay editable.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Memo {
    #[serde(flatten)]
    pub info: MemoInfo,
    pub text: String,
}

/// `codings/<source>/<coder>/<id>.json`. Source and coder come from the path.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CodingFile {
    pub id: Uuid,
    pub code: Uuid,
    /// Code point offsets into `content.txt`, end exclusive.
    pub start: usize,
    pub end: usize,
    pub quote: String,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Coding {
    #[serde(flatten)]
    pub file: CodingFile,
    pub source: Uuid,
    pub coder: Uuid,
}

/// `readings/<source>/<coder>/<id>.json`. What someone made of a passage at one
/// moment. Never edited: reading it again adds another beside it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReadingFile {
    pub id: Uuid,
    pub start: usize,
    pub end: usize,
    pub quote: String,
    pub text: String,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Reading {
    #[serde(flatten)]
    pub file: ReadingFile,
    pub source: Uuid,
    pub coder: Uuid,
}

/// Everything the UI needs except the source texts themselves.
#[derive(Debug, Clone, Serialize)]
pub struct Snapshot {
    pub path: String,
    pub project: ProjectInfo,
    pub me: Option<Uuid>,
    pub coders: Vec<Coder>,
    pub sources: Vec<Source>,
    pub codes: Vec<Code>,
    pub codings: Vec<Coding>,
    pub memos: Vec<Memo>,
    /// Oldest first.
    pub readings: Vec<Reading>,
    pub remote: Option<String>,
    /// Changes recorded here that have not been shared yet.
    pub unsynced: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct HistoryEntry {
    pub author: String,
    pub message: String,
    /// Seconds since the Unix epoch.
    pub time: i64,
}
