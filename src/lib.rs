//! Runs Minecraft without holding on to it. The server's output goes to a file and it takes commands
//! over RCON, so a program can start one, exit, and find it again with [`Server::find`].

mod process;
mod remote;
mod server;

pub use remote::{State, Stats};
pub use server::{Server, Start};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("this server is already running")]
    AlreadyRunning,
    /// Minecraft is loading, or this version of it does not fit and never will take commands.
    #[error("{0}")]
    Refused(String),
    #[error("the server is not reachable")]
    Unreachable,
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

pub type Result<T, E = Error> = std::result::Result<T, E>;
