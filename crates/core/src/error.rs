#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// Something the user can understand and act on.
    #[error("{0}")]
    Message(String),
    /// The remote wants a username and password or token.
    #[error("The shared location needs you to sign in.")]
    AuthRequired,
    #[error("File error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Could not read project data: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Version history error: {}", .0.message())]
    Git(git2::Error),
}

pub type Result<T> = std::result::Result<T, Error>;

impl From<git2::Error> for Error {
    fn from(e: git2::Error) -> Self {
        if e.code() == git2::ErrorCode::Auth {
            Error::AuthRequired
        } else {
            Error::Git(e)
        }
    }
}

pub(crate) fn msg<T>(m: impl Into<String>) -> Result<T> {
    Err(Error::Message(m.into()))
}
