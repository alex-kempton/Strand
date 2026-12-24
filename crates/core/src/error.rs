#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// Something the user can understand and act on.
    #[error("{0}")]
    Message(String),
    #[error("File error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Could not read project data: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Storage error: {0}")]
    Storage(#[from] rusqlite::Error),
}

pub type Result<T> = std::result::Result<T, Error>;

pub(crate) fn msg<T>(m: impl Into<String>) -> Result<T> {
    Err(Error::Message(m.into()))
}
