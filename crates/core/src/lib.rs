//! Strand's project format and collaboration logic, independent of any UI.
//!
//! A project is a set of changes (`change`), kept in a database on this computer
//! (`store`) and exchanged through a synced folder (`folder`). `known` judges which
//! changes can be used and `state` works out the project from them. See
//! `docs/FORMAT.md`.

mod change;
mod error;
mod folder;
mod freeze;
mod history;
mod id;
mod known;
mod model;
mod pdf;
mod project;
mod state;
mod store;
mod text;

pub use change::{Bearing, Field, Heads, Observed};
pub use error::{Error, Result};
pub use folder::{Found, Search};
pub use freeze::normalise;
pub use id::{random_name, Id};
pub use model::*;
pub use store::old_project;
pub use project::{CodeEdit, Glance, InterpretationEdit, NewSource, Project};
