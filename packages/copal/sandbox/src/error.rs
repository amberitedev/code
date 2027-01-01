use std::path::PathBuf;

use thiserror::Error;

use crate::SandboxExitStatus;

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
    /// In [`must_reach`](crate::SandboxCommand::must_reach), and still like this after a
    /// [`repair`](crate::SandboxCommand::repair).
    #[error(
        "the sandbox can't be given access to {}, whose permissions this account may not change",
        named(.0)
    )]
    Unreachable(Vec<PathBuf>),
    #[error("Bubblewrap is not installed")]
    NoBubblewrap,
    /// From [`SandboxEnv::check`](crate::SandboxEnv::check), on Linux only.
    #[error("{by} does not let this program make a sandbox: {output}")]
    Forbidden { by: ForbiddenBy, output: String },
    /// From [`SandboxEnv::check`](crate::SandboxEnv::check). Something else is wrong with the program,
    /// its paths or the sandbox, which `output` tells when anything said it.
    #[error("the program did not work in the sandbox ({status}): {output}")]
    ProgramFailed {
        status: SandboxExitStatus,
        output: String,
    },
}

/// What keeps Linux from letting a program make a sandbox.
#[derive(Clone, Copy, Debug, Eq, Error, PartialEq)]
pub enum ForbiddenBy {
    /// Ubuntu 24.04 and later let only programs with an AppArmor profile of their own do it.
    #[error("AppArmor")]
    AppArmor,
    /// Docker, Podman or LXC. Whoever started it can allow it.
    #[error("the container that this program is in")]
    Container,
    #[error("this system")]
    System,
}

fn named(paths: &[PathBuf]) -> String {
    match paths {
        [] => String::new(),
        [path] => path.display().to_string(),
        [path, others @ ..] => {
            format!("{} and {} more", path.display(), others.len())
        }
    }
}
