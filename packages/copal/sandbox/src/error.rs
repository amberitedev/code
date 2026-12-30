use std::path::PathBuf;

use thiserror::Error;

/// Why a sandbox could not start, where the person can do something about it.
#[derive(Debug, Error)]
pub enum SandboxError {
    /// Someone said no, or it went wrong. Nobody is asked again until this program restarts.
    #[error(
        "the sandbox needs an administrator's permission once, and did not get it"
    )]
    ElevationRefused,
    #[error("only an administrator can give the sandbox access to {0:?}")]
    ElevationNeeded(PathBuf),
}
