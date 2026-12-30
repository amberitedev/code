use crate::server_list::ServerListError;
use crate::state::instances::RecordError;
use crate::util::io::IOError;

/// Why something was not done to an instance's worlds or its server list. What a caller of the
/// protocol can act on, such as a world in use, is that call's own typed error instead.
#[derive(Debug, thiserror::Error)]
pub enum WorldsError {
    #[error(transparent)]
    Records(#[from] RecordError),
    #[error(transparent)]
    Servers(#[from] ServerListError),
    #[error(transparent)]
    Files(#[from] IOError),
    #[error("a world's level.dat could not be written: {0}")]
    Level(#[from] quartz_nbt::io::NbtIoError),
    #[error("a world could not be zipped: {0}")]
    Zip(#[from] zip::result::ZipError),
}

impl From<std::io::Error> for WorldsError {
    fn from(error: std::io::Error) -> Self {
        Self::Files(error.into())
    }
}

impl From<sqlx::Error> for WorldsError {
    fn from(error: sqlx::Error) -> Self {
        Self::Records(error.into())
    }
}
