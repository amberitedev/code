use crate::ContentProblem;
use crate::RecordError;
use crate::content_store::{PathError, StoreError};
use crate::instances::InstanceError;
use crate::io::IOError;
use copal_files::TxError;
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
    #[error(transparent)]
    Transaction(#[from] TxError),
    #[error(transparent)]
    Archive(#[from] ZipError),
    #[error(transparent)]
    Instance(InstanceError),
    /// An install asked for a change in a world that is there.
    #[error("{0} is in a world, which an install does not change")]
    InWorld(String),
    #[error(
        "{0} is in the way of a file that an install places; move or rename it"
    )]
    InTheWay(String),
    #[error("{0} was changed while it was being replaced; try again")]
    EditedMeanwhile(String),
    #[error("the change was stopped before it began")]
    Cancelled,
    #[error("a backup is not put back whole yet; restore it again first")]
    HalfRestored,
}

impl From<InstanceError> for ContentError {
    fn from(error: InstanceError) -> Self {
        match error {
            InstanceError::Records(error) => Self::Records(error),
            InstanceError::Path(error) => Self::Path(error),
            InstanceError::Files(error) => Self::Files(error),
            InstanceError::Content(problem) => Self::Problem(problem),
            InstanceError::Store(error) => Self::Store(error),
            error => Self::Instance(error),
        }
    }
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
