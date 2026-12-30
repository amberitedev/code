use rsfx::sql::SqlError;

/// Why an instance's records were not read or written.
#[derive(Debug, thiserror::Error)]
pub enum RecordError {
    #[error(transparent)]
    Database(#[from] SqlError),
    #[error("unknown instance")]
    NoInstance,
    /// The database holds something Amberite does not write.
    #[error("a stored record cannot be read: {0}")]
    Stored(String),
    #[error("{0} is too large to store")]
    TooLarge(String),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
}

impl From<sqlx::Error> for RecordError {
    fn from(error: sqlx::Error) -> Self {
        Self::Database(error.into())
    }
}
