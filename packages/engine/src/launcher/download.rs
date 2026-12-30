//! Downloads of Minecraft, as an install reports them.

use std::sync::atomic::{AtomicU64, Ordering};

use anyhow::Context;
use copal_install::download::Existing;
use copal_install::game::Install;
use copal_install::loaders::PickedLoader;
use copal_install::meta::minecraft::Version as GameVersion;
use copal_install::version::{ResolvedVersion, VersionInfo};
use shared::Side;

use crate::install::{
    InstallPhaseDetails, InstallPhaseId, InstallProgress,
    InstallProgressReporter,
};
use crate::state::Engine;

const PROGRESS_STEP_BYTES: u64 = 256 * 1024;

/// Downloads what is missing of `install` for `side`, reporting how far it is.
pub(super) async fn download_minecraft(
    st: &Engine,
    side: Side,
    install: Install<'_>,
    game_version: &str,
    reporter: &InstallProgressReporter,
    details: &InstallPhaseDetails,
) -> crate::Result<()> {
    let version = &install.version.id;
    tracing::info!("Downloading Minecraft version {version}");
    let reported = AtomicU64::new(0);
    let report = |current: u64, total: u64| {
        if total == 0 {
            return;
        }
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

/// The version info of `game` with `loader` on top, downloaded when it is not there or when
/// `existing` replaces it.
pub async fn version_info(
    st: &Engine,
    side: Side,
    game: &GameVersion,
    loader: Option<&PickedLoader>,
    existing: Existing,
) -> crate::Result<ResolvedVersion> {
    let server_profiles = std::env::var("AMBERITE_SERVER_META_URL");
    let info = VersionInfo {
        folders: &st.directories.game_folders(),
        game,
        loader,
        side: super::install_side(side),
        server_profiles: server_profiles.as_deref().unwrap_or(SERVER_META_URL),
    };
    info.load(st, existing)
        .await
        .with_context(|| format!("loading Minecraft {}", info.id()))
}
