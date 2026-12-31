use crate::state::ContentProblem;
use crate::state::content_store::{PathError, StoreError};
use crate::state::instances::RecordError;
use crate::util::io::IOError;
use rsfx::persistence::PersistenceError;
use rsfx::sql::SqlError;
use zip::result::ZipError;

/// Why an instance's content files were not read or changed.
#[derive(Debug, thiserror::Error)]
pub enum ContentError {
    #[error(transparent)]
    Records(#[from] RecordError),
    #[error(transparent)]
    Path(#[from] PathError),
    #[error(transparent)]
    Files(#[from] IOError),
    /// What a caller can act on.
    #[error(transparent)]
    Problem(#[from] ContentProblem),
    #[error("unsupported content destination")]
    Destination,
    #[error(
        "content destination {path} differs only in case from the registered file {registered}; rename or remove that file first"
    )]
    OnlyCaseDiffers { path: String, registered: String },
    #[error(
        "content changed while its update was downloading; refresh and try again"
    )]
    ChangedMeanwhile,
    #[error("the updated filename belongs to another content item")]
    NameTaken,
    #[error("cannot adopt an external symlink")]
    Link,
    #[error("invalid content filename")]
    BadName,
    #[error("content bytes do not match the expected hash")]
    WrongHash,
    #[error(transparent)]
    ProjectType(#[from] ProjectTypeError),
    /// What was found out about the files before was not read or saved.
    #[error(transparent)]
    Saved(#[from] PersistenceError),
    #[error(transparent)]
    Store(#[from] StoreError),
    /// The list of running games failed.
    #[error(transparent)]
    Host(#[from] anyhow::Error),
}

impl From<SqlError> for ContentError {
    fn from(error: SqlError) -> Self {
        Self::Records(error.into())
    }
}

impl From<sqlx::Error> for ContentError {
    fn from(error: sqlx::Error) -> Self {
        Self::Records(error.into())
    }
}

impl From<std::io::Error> for ContentError {
    fn from(error: std::io::Error) -> Self {
        Self::Files(error.into())
    }
}

/// Why a file was not told apart as a mod or a kind of pack.
#[derive(Debug, thiserror::Error)]
pub enum ProjectTypeError {
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("unable to infer project type for input file")]
    Archive(#[from] ZipError),
    #[error("unable to infer project type for input file")]
    Unknown,
}
