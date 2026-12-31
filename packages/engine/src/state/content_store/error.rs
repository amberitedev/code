use crate::state::content_store::PathError;
use crate::state::instances::RecordError;
use copal_library::LibraryError;
use rsfx::sql::SqlError;

/// Why the content store did not keep, find or place a file.
#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error(transparent)]
    Library(#[from] LibraryError),
    #[error(transparent)]
    Records(#[from] RecordError),
    #[error(transparent)]
    Path(#[from] PathError),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("another Amberite process is using this data folder")]
    InUse,
    #[error(
        "the shared store is busy; try cleanup again after content operations finish"
    )]
    Busy,
    #[error("content download is missing a SHA-512 hash")]
    NoHash,
    #[error("invalid content hash")]
    InvalidHash,
    #[error("the shared content cache limit is too large")]
    LimitTooLarge,
    #[error("unsupported managed content path")]
    NotContent,
    /// The store has no whole copy of it. A copy that could not be read is [`Self::Library`]:
    /// it may still be there.
    #[error("{0} needs repair or re-import")]
    Damaged(String),
    #[error(
        "both {source_path} and {target} exist; resolve the duplicate before continuing"
    )]
    Duplicate { source_path: String, target: String },
    #[error("content destination already exists")]
    DestinationExists,
    /// Another program changed a file of an instance, and going on would lose that.
    #[error("{0}")]
    ChangedOutside(String),
    /// A link or a folder is where a file belongs.
    #[error("{0}")]
    NotAFile(&'static str),
    /// The app's own records of a change do not fit together.
    #[error("{0}")]
    Broken(&'static str),
    /// A download, the runtime files or the list of running games failed.
    #[error(transparent)]
    Host(#[from] anyhow::Error),
}

impl From<SqlError> for StoreError {
    fn from(error: SqlError) -> Self {
        Self::Records(error.into())
    }
}

impl From<sqlx::Error> for StoreError {
    fn from(error: sqlx::Error) -> Self {
        Self::Records(error.into())
    }
}
