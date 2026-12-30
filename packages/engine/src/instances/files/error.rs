use crate::state::content_store::PathError;
use crate::state::instances::RecordError;
use crate::util::io::IOError;

/// Why something was not done to an instance's files. What a caller of the protocol can act on,
/// such as a file that is in use, is that call's own typed error instead.
#[derive(Debug, thiserror::Error)]
pub enum FilesError {
    #[error(transparent)]
    Records(#[from] RecordError),
    #[error(transparent)]
    Path(#[from] PathError),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("the instance directory cannot be changed in the Files tab")]
    InstanceFolder,
    #[error(
        "the mods folder is read-only in Files; manage mods from the Content tab"
    )]
    ModsFolder,
    #[error("managed content is read-only in Files; use the Content tab")]
    ManagedContent,
    #[error("Files cannot access a symbolic link or its target")]
    Link,
    #[error("{0} has an unexpected size")]
    WrongSize(String),
    #[error("invalid save destination")]
    NoSaveFolder,
    #[error("save a copy outside the store and instance directories")]
    SaveInsideApp,
    #[error("cannot save over a symbolic link")]
    SaveOverLink,
}

impl From<sqlx::Error> for FilesError {
    fn from(error: sqlx::Error) -> Self {
        Self::Records(error.into())
    }
}

impl From<IOError> for FilesError {
    fn from(error: IOError) -> Self {
        match error {
            IOError::IOPathError { source, .. } | IOError::IOError(source) => {
                Self::Io(source)
            }
        }
    }
}
