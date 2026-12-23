//! Runs Minecraft without holding on to it. The server's output goes to a file and it takes commands
//! over RCON, so a program can start one, exit, and find it again with [`Server::find`].

use std::path::PathBuf;

mod end;
mod java;
mod output;
mod process;
mod remote;
mod server;

pub use end::End;
pub use java::Java;
pub use output::Output;
pub use remote::{State, Stats};
pub use server::{Launch, Server, Start};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("this server is already running")]
    AlreadyRunning,
    /// Minecraft is loading, or this version of it does not fit and never will take commands.
    #[error("{0}")]
    Refused(String),
    #[error(
        "Java cannot use {}: it has a `=`, or letters that the language of this computer does not have",
        .0.display()
    )]
    UnreadableFolder(PathBuf),
    #[error("the server is not reachable")]
    Unreachable,
    #[error("{} is not a working Java: {reason}", path.display())]
    NotJava { path: PathBuf, reason: String },
    #[error("there is no Java {0} to download for this computer")]
    NoJava(u32),
    /// The connection or the website failed, so another try may work.
    #[error("could not download Java: {0}")]
    Download(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

impl From<ureq::Error> for Error {
    fn from(error: ureq::Error) -> Self {
        Self::Download(error.to_string())
    }
}

pub type Result<T, E = Error> = std::result::Result<T, E>;
