//! Downloader for Minecraft data
use std::sync::atomic::{AtomicU64, Ordering};

use anyhow::{Context, bail};
use copal_install::game::Install;
use copal_install::meta::{
    self as d, fabriclike::LoaderVersion, minecraft::Version as GameVersion,
};
use copal_install::version::{
    ResolvedVersion as GameVersionInfo, merge_partial_version,
    merge_server_profile,
};
use futures::prelude::*;
use reqwest::Method;
use shared::Side;

use crate::install::{
    InstallPhaseDetails, InstallPhaseId, InstallProgress,
    InstallProgressReporter,
};
use crate::{
    ErrorKind,
    feeds::{LoadingBarId, emit_loading},
    state::Engine,
    util::{fetch::*, io},
};

const PROGRESS_STEP_BYTES: u64 = 256 * 1024;

/// Downloads what is missing of `install` for `side`, reporting how far it is.
pub(super) async fn download_minecraft(
    st: &Engine,
    side: Side,
    install: Install<'_>,
    game_version: &str,
    reporter: Option<&InstallProgressReporter>,
    details: &InstallPhaseDetails,
) -> crate::Result<()> {
    let version = &install.version.id;
    tracing::info!("Downloading Minecraft version {version}");
    let reported = AtomicU64::new(0);
    let report = |current: u64, total: u64| {
        let Some(reporter) = reporter.filter(|_| total > 0) else {
            return;
        };
        let step = (total / 200).max(PROGRESS_STEP_BYTES);
        let moved = reported
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |last| {
                (current == 0 || current >= total || current >= last + step)
                    .then_some(current)
            })
            .is_ok();
        if moved {
            reporter.show(
                InstallPhaseId::DownloadingMinecraft,
                Some(InstallProgress {
                    current,
                    total,
                    secondary: None,
                }),
                details.clone(),
            );
        }
    };
    match side {
        Side::Client => install.game(st, &report).await,
        Side::Server => install.server(game_version, st, &report).await,
    }
    .context(format!("downloading Minecraft {version}"))
}

/// Amberite's metadata, which adds what a server needs to launcher-meta's, at the same paths.
/// Served from the repository until it has a CDN. `AMBERITE_SERVER_META_URL` points a Core
/// elsewhere, such as a local folder in development.
const SERVER_META_URL: &str =
    "https://raw.githubusercontent.com/amberitedev/code/main/meta/";

/// Where the server profile of the loader version at `loader_url` is: `None` for loaders other
/// than Forge and NeoForge.
fn server_profile_url(loader_url: &str) -> Option<String> {
    let path = loader_url.strip_prefix(env!("MODRINTH_LAUNCHER_META_URL"))?;
    (path.starts_with("forge/") || path.starts_with("neo/")).then(|| {
        let base = std::env::var("AMBERITE_SERVER_META_URL")
            .unwrap_or_else(|_| SERVER_META_URL.to_owned());
        format!("{base}{path}")
    })
}

async fn fetch_server_profile(
    st: &Engine,
    url: &str,
) -> crate::Result<d::profile::ServerProfile> {
    if url.starts_with("https://") || url.starts_with("http://") {
        fetch_json(
            Method::GET,
            url,
            None,
            None,
            None,
            &st.api_semaphore,
            &st.sessions,
        )
        .await
    } else {
        Ok(serde_json::from_slice(&io::read(url).await?)?)
    }
}

#[tracing::instrument(skip_all, fields(version = version.id.as_str(), loader = ?loader))]

pub async fn download_version_info(
    st: &Engine,
    side: Side,
    version: &GameVersion,
    loader: Option<&LoaderVersion>,
    force: Option<bool>,
    loading_bar: Option<&LoadingBarId>,
) -> crate::Result<GameVersionInfo> {
    let version_id = loader.map_or(version.id.to_string(), |it| {
        format!("{}-{}", version.id, it.id)
    });
    tracing::debug!("Loading version info for Minecraft {version_id}");
    let path =
        st.directories
            .version_info_file(&version_id, loader.is_some(), side);

    if let Some(loader) =
        loader.filter(|loader| super::is_locally_installed_loader(loader))
        && !path.exists()
    {
        bail!(ErrorKind::LauncherError(format!(
            "loader version {} for Minecraft {} is no longer available",
            loader.id, version.id
        )));
    }

    let removed_loader = loader.is_some_and(super::is_locally_installed_loader);
    let res = if path.exists() && (!force.unwrap_or(false) || removed_loader) {
        io::read(&path)
            .err_into::<crate::Error>()
            .await
            .and_then(|ref it| {
                serde_json::from_slice(it)
                    .context(format!("parsing version info {}", path.display()))
            })
    } else {
        tracing::info!(
            "Downloading version info for version {} from {}",
            &version.id,
            version.url
        );
        let mut info: GameVersionInfo = fetch_json(
            Method::GET,
            version.url.as_str(),
            None,
            None,
            None,
            &st.api_semaphore,
            &st.sessions,
        )
        .await
        .context(format!("fetching Minecraft {} version info", version.id))?;

        if let Some(loader) = loader {
            let partial: d::profile::ProfileMetadata = fetch_json(
                Method::GET,
                loader.url.as_str(),
                None,
                None,
                None,
                &st.api_semaphore,
                &st.sessions,
            )
            .await
            .context(format!("fetching loader {} version info", loader.id))?;
            info = merge_partial_version(partial, info);
            if side == Side::Server
                && let Some(url) = server_profile_url(loader.url.as_str())
            {
                let server =
                    fetch_server_profile(st, &url).await.context(format!(
                        "Amberite has no server profile for loader version {}",
                        loader.id
                    ))?;
                info = merge_server_profile(server, info);
            }
        }

        info.id.0.clone_from(&version_id);

        write_atomic(&path, &serde_json::to_vec(&info)?, &st.io_semaphore)
            .await
            .context(format!("writing version info to {}", path.display()))?;
        Ok(info)
    }?;

    if let Some(loading_bar) = loading_bar {
        emit_loading(loading_bar, 5.0, None)?;
    }

    tracing::debug!("Loaded version info for Minecraft {version_id}");
    Ok(res)
}
