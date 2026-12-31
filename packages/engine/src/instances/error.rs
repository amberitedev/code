use crate::state::ContentProblem;
use crate::state::content_store::PathError;
use crate::state::instances::RecordError;
use crate::util::io::IOError;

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
    #[error("stop this instance before removing it")]
    Running,
    /// The content store or the list of running games failed.
    #[error(transparent)]
    Host(anyhow::Error),
}
