//! Gets Minecraft, its mod loaders and Java ready to run.
#![cfg_attr(
    test,
    allow(
        clippy::disallowed_methods,
        reason = "no crash cuts off a test's files"
    )
)]

use std::io;
use std::path::PathBuf;

use download::{BoxError, DownloadError};
use installer::BadInstaller;
use meta::util::BadArtifact;

pub mod download;
pub mod folders;
pub mod game;
pub mod installer;
pub mod library;
pub mod loaders;
pub mod meta;
pub mod paper;
pub mod platform;
pub mod processor;
pub mod rules;
pub mod server;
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
    #[error("{url} answered something that could not be read")]
    Answer {
        url: String,
        source: serde_json::Error,
    },
    #[error("{0:?} is not a version")]
    NotAVersion(String),
    #[error("Paper has no build {build} for Minecraft {game_version}")]
    NoPaperBuild { build: String, game_version: String },
    #[error("Paper has no stable build for Minecraft {0}")]
    NoStablePaper(String),
    #[error("Paper {build} for Minecraft {game_version} is not installed")]
    NoPaperJar { build: String, game_version: String },
    #[error("{0} was installed without a server profile")]
    NoServerProfile(String),
    #[error("could not get the server profile of loader version {loader}")]
    ServerProfile {
        loader: String,
        source: Box<InstallError>,
    },
    #[error("loader version {0} has no installer")]
    NoInstaller(String),
    #[error(
        "could not read how a server starts from the installer of {version}"
    )]
    Installer {
        version: String,
        source: BadInstaller,
    },
    #[error(
        "loader version {loader} for Minecraft {game_version} is no longer available"
    )]
    NoLongerListed {
        loader: String,
        game_version: String,
    },
    #[error("the install step {0} does not name what it runs")]
    NoMainClass(String),
    #[error("could not run the install step {jar}")]
    StepNotRun { jar: String, source: BoxError },
    #[error("the install step {jar} failed: {output}")]
    StepFailed { jar: String, output: String },
    #[error("an install step was stopped")]
    Stopped(#[from] tokio::task::JoinError),
}
