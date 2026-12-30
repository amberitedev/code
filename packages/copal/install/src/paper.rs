//! Paper: one jar per build, from PaperMC's Fill API.

use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::InstallError;
use crate::download::{
    DownloadError, Downloads, Existing, Hash, Source, download,
};
use crate::folders::Folders;
use crate::version::checked;

const MIB: u64 = 1024 * 1024;

#[derive(Deserialize)]
struct Build {
    id: u64,
    channel: String,
    downloads: BuildDownloads,
}

#[derive(Deserialize)]
struct BuildDownloads {
    #[serde(rename = "server:default")]
    server: BuildDownload,
}

#[derive(Deserialize)]
struct BuildDownload {
    url: String,
    checksums: Checksums,
}

#[derive(Deserialize)]
struct Checksums {
    #[serde(with = "hex::serde")]
    sha256: [u8; 32],
}

/// Downloads Paper `build` for `game_version`, or the newest stable build when it is `None`, and
/// returns the build that is there now.
pub async fn install(
    downloads: &impl Downloads,
    folders: &Folders,
    game_version: &str,
    build: Option<&str>,
    existing: Existing,
) -> Result<String, InstallError> {
    let builds = builds(downloads, folders.root(), checked(game_version)?);
    let chosen = choose(builds.await?, build).ok_or_else(|| match build {
        Some(build) => InstallError::NoPaperBuild {
            build: build.to_owned(),
            game_version: game_version.to_owned(),
        },
        None => InstallError::NoStablePaper(game_version.to_owned()),
    })?;
    let build = chosen.id.to_string();
    let path = jar(folders, game_version, &build)?;
    if existing == Existing::Replace || !path.exists() {
        let server = chosen.downloads.server;
        let source = Source {
            url: server.url,
            hash: Hash::Sha256(server.checksums.sha256),
            max_bytes: Some(512 * MIB),
        };
        download(downloads, &source, &path, existing, &|_| ()).await?;
    }
    Ok(build)
}

/// Where the jar of `build` is kept.
pub(crate) fn jar(
    folders: &Folders,
    game_version: &str,
    build: &str,
) -> Result<PathBuf, InstallError> {
    Ok(folders.paper_jar(checked(game_version)?, checked(build)?))
}

fn choose(builds: Vec<Build>, wanted: Option<&str>) -> Option<Build> {
    let mut builds = builds.into_iter();
    match wanted {
        Some(wanted) => builds.find(|build| build.id.to_string() == wanted),
        None => builds
            .filter(|build| build.channel == "STABLE")
            .max_by_key(|build| build.id),
    }
}

async fn builds(
    downloads: &impl Downloads,
    folder: &Path,
    game_version: &str,
) -> Result<Vec<Build>, InstallError> {
    let source = Source {
        url: format!(
            "https://fill.papermc.io/v3/projects/paper/versions/{game_version}/builds"
        ),
        hash: Hash::NotPublished,
        max_bytes: Some(32 * MIB),
    };
    tokio::fs::create_dir_all(folder)
        .await
        .map_err(|error| DownloadError::disk(folder, error))?;
    let file = downloads.fetch(&source, folder, &|_| ()).await?;
    let bytes = tokio::fs::read(&file)
        .await
        .map_err(|error| DownloadError::disk(&file, error))?;
    serde_json::from_slice(&bytes).map_err(|error| InstallError::Answer {
        url: source.url,
        source: error,
    })
}
