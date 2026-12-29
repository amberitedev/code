use std::path::PathBuf;

use thiserror::Error;

/// Why a sandbox could not start, where the person can do something about it.
#[derive(Debug, Error)]
pub enum SandboxError {
    /// Nobody is asked again until this program restarts.
    #[error(
        "the sandbox needs an administrator's permission once, and it was refused"
    )]
    ElevationRefused,
    #[error("only an administrator can give the sandbox access to {0:?}")]
    ElevationNeeded(PathBuf),
}
