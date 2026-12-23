//! Strand's project format and collaboration logic, independent of any UI.
//!
//! A project is a folder of small text files kept in git (see `docs/FORMAT.md`).
//! `project` reads and changes that folder; `sync` exchanges it with colleagues.

mod check;
mod error;
mod freeze;
mod merge;
mod model;
mod project;
mod sync;

pub use error::{Error, Result};
pub use freeze::{normalise, sha256_hex};
pub use merge::{Conflict, Resolution, Side};
pub use model::*;
pub use project::{NewSource, Project};
pub use sync::{Credentials, SyncOutcome};
