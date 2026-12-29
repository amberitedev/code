//! Gets Minecraft, its mod loaders and Java ready to run.

use std::io;
use std::path::PathBuf;

use download::DownloadError;
use meta::util::BadArtifact;

pub mod download;
pub mod folders;
pub mod game;
pub mod library;
pub mod loaders;
pub mod meta;
pub mod platform;
pub mod processor;
pub mod rules;
pub mod version;

/// Whether files are for the game a player runs or for a server.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Client,
    Server,
}

#[derive(Debug, thiserror::Error)]
pub enum InstallError {
    #[error(transparent)]
    Artifact(#[from] BadArtifact),
    #[error("a library's address is not a link")]
    Url(#[from] url::ParseError),
    #[error("could not open the library {}", path.display())]
    Library { path: PathBuf, source: io::Error },
    #[error("could not read the install step {}", path.display())]
    Processor {
        path: PathBuf,
        source: zip::result::ZipError,
    },
    #[error(transparent)]
    Download(#[from] DownloadError),
    #[error("Minecraft {version} has no {what} to download")]
    NotPublished { version: String, what: &'static str },
    #[error("could not read {}", path.display())]
    Json {
        path: PathBuf,
        source: serde_json::Error,
    },
    #[error("an install step was stopped")]
    Stopped(#[from] tokio::task::JoinError),
}
