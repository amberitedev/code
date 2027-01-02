use crate::ContentProblem;
use crate::RecordError;
use crate::content_store::{PathError, StoreError};
use crate::io::IOError;
use rsfx::sql::SqlError;

/// Why an instance was not made, edited or deleted.
#[derive(Debug, thiserror::Error)]
pub enum InstanceError {
    #[error(transparent)]
    Records(#[from] RecordError),
    #[error(transparent)]
    Path(#[from] PathError),
    #[error(transparent)]
    Files(#[from] IOError),
    /// Its content cannot change now.
    #[error(transparent)]
    Content(#[from] ContentProblem),
    #[error("instance id {0} is already in use")]
    IdInUse(String),
    #[error("instance folder {0} is already in use")]
    FolderInUse(String),
    #[error("only a server has these settings")]
    NotAServer,
    #[error(
        "Stop this instance before you delete it. If no game is open, try again in a moment or restart the computer."
    )]
    Running,
    #[error(transparent)]
    Store(#[from] StoreError),
}

impl From<SqlError> for InstanceError {
    fn from(error: SqlError) -> Self {
        Self::Records(error.into())
    }
}
