//! Minecraft, its loaders and Java, made ready for instances.

mod downloads;
mod install;
mod java;
mod steps;

use std::collections::HashSet;
use std::sync::Arc;

use anyhow::{Context, bail};
use copal_install::download::Existing;
use copal_install::loaders::{self, Loader, PickedLoader};
use copal_install::meta::minecraft::{Catalog, Version};
use copal_install::version::{ResolvedVersion, VersionInfo, installed_id};
use copal_sandbox::SandboxEnv;
use rsfx::sql_sqlite::SqliteClient;
use shared::Side;

pub(crate) use self::downloads::LimitedDownloads;
pub use self::java::JavaProgress;
use crate::ErrorKind;
use crate::api::metadata::GameVersions;
use crate::feeds::Feeds;
use crate::saved::Freshness;
use crate::state::{DirectoryInfo, Host, InstanceHooks};
use ::instances::{
    ContentSet, InstanceInstallStage, ModLoader, content_store::ContentStore,
};

/// The loader as `copal-install` knows it. Vanilla is no loader, and Paper is not on launcher-meta.
pub(crate) fn on_launcher_meta(loader: ModLoader) -> Option<Loader> {
    match loader {
        ModLoader::Vanilla | ModLoader::Paper => None,
        ModLoader::Fabric => Some(Loader::Fabric),
        ModLoader::Quilt => Some(Loader::Quilt),
        ModLoader::Forge => Some(Loader::Forge),
        ModLoader::NeoForge => Some(Loader::NeoForge),
    }
}

/// Amberite's metadata, which adds what a server needs to launcher-meta's, at the same paths.
/// Served from the repository until it has a CDN. `AMBERITE_SERVER_META_URL` points a Core
/// elsewhere, such as a local folder in development.
const SERVER_META_URL: &str =
    "https://raw.githubusercontent.com/amberitedev/code/main/meta/";

/// Finds and installs what instances run on. Making the instances is
/// [`Instances`](instances::Instances)' work, and starting them the host's.
pub struct Games {
    pub(crate) pool: SqliteClient,
    pub(crate) directories: DirectoryInfo,
    /// Its `runtime_cache_lock` keeps the clean-up away from files that are being installed.
    pub(crate) store: Arc<ContentStore>,
    pub(crate) feeds: Feeds,
    pub(crate) downloads: LimitedDownloads,
    pub(crate) versions: GameVersions,
    pub(crate) host: Host,
    pub(crate) hooks: Arc<dyn InstanceHooks>,
    /// Or why this computer has none.
    pub(crate) sandbox_env: Result<SandboxEnv, String>,
}

/// A version of Minecraft with the loader version an instance has on it.
pub(crate) struct Game {
    pub catalog: Catalog,
    /// Where the version is in `catalog`.
    pub index: usize,
    /// `None` without a loader, for Paper, which runs vanilla's version info, and when the loader
    /// version does not exist.
    pub loader: Option<PickedLoader>,
    side: Side,
}

impl Game {
    pub fn version(&self) -> &Version {
        &self.catalog.versions[self.index]
    }

    /// Its name on this computer, which its files have too.
    pub fn id(&self) -> String {
        installed_id(self.version(), self.loader.as_ref())
    }

    /// Whether it is `id` or newer.
    pub fn is_since(&self, id: &str) -> bool {
        self.catalog.is_since(self.index, id)
    }
}

impl Games {
    /// Every version of Minecraft, and where `game_version` is in it.
    pub async fn minecraft(
        &self,
        game_version: &str,
    ) -> crate::Result<(Catalog, usize)> {
        // The saved list may be older than the version.
        for freshness in [Freshness::Any, Freshness::New] {
            let catalog = self.versions.minecraft(freshness).await?;
            let index = catalog
                .versions
                .iter()
                .position(|version| version.id == game_version);
            if let Some(index) = index {
                return Ok((catalog, index));
            }
        }
        bail!(ErrorKind::LauncherError(format!(
            "invalid game version {game_version}"
        )))
    }

    /// The version of `loader` that `wanted` means for `game_version`: `latest` when it is `None`.
    pub(crate) async fn loader(
        &self,
        game_version: &str,
        loader: ModLoader,
        wanted: Option<&str>,
        side: Side,
    ) -> crate::Result<Option<PickedLoader>> {
        if on_launcher_meta(loader).is_none() {
            return Ok(None);
        }
        let wanted = wanted.unwrap_or("latest");
        // The saved list may be older than the loader version, or than the game version.
        for freshness in [Freshness::Any, Freshness::New] {
            let listed = self
                .versions
                .loader(loader.as_meta_str(), freshness)
                .await?;
            let picked = loaders::pick(
                &listed,
                &self.directories.game_folders(),
                game_version,
                wanted,
                install_side(side),
            );
            if picked.is_some() || wanted.is_empty() {
                return Ok(picked);
            }
        }
        Ok(None)
    }

    async fn loader_of(
        &self,
        content: &ContentSet,
        side: Side,
    ) -> crate::Result<Option<PickedLoader>> {
        let wanted = content.loader_version.as_deref();
        self.loader(&content.game_version, content.loader, wanted, side)
            .await
    }

    pub(crate) async fn find(
        &self,
        content: &ContentSet,
        side: Side,
    ) -> crate::Result<Game> {
        let (catalog, index) = self.minecraft(&content.game_version).await?;
        let loader = self.loader_of(content, side).await?;
        Ok(Game {
            catalog,
            index,
            loader,
            side,
        })
    }

    /// The game of an installed instance, which cannot start without its loader.
    pub(crate) async fn find_installed(
        &self,
        content: &ContentSet,
        side: Side,
    ) -> crate::Result<Game> {
        let game = self.find(content, side).await?;
        if game.loader.is_none() && on_launcher_meta(content.loader).is_some() {
            bail!(ErrorKind::NoLoaderVersion {
                loader: content.loader,
            });
        }
        Ok(game)
    }

    /// What `game` starts from, downloaded when it is not there or when `existing` replaces it.
    pub(crate) async fn info(
        &self,
        game: &Game,
        existing: Existing,
    ) -> crate::Result<ResolvedVersion> {
        let _installing = self.store.runtime_cache_lock.read().await;
        let server_profiles = std::env::var("AMBERITE_SERVER_META_URL");
        let info = VersionInfo {
            folders: &self.directories.game_folders(),
            game: game.version(),
            loader: game.loader.as_ref(),
            side: install_side(game.side),
            server_profiles: server_profiles
                .as_deref()
                .unwrap_or(SERVER_META_URL),
        };
        info.load(&self.downloads, existing)
            .await
            .with_context(|| format!("loading Minecraft {}", info.id()))
    }

    /// The Java major a server on `game_version` runs on.
    pub async fn java_major(&self, game_version: &str) -> crate::Result<u32> {
        let (catalog, index) = self.minecraft(game_version).await?;
        let game = Game {
            catalog,
            index,
            loader: None,
            side: Side::Server,
        };
        Ok(self.info(&game, Existing::Keep).await?.java_major())
    }

    /// Downloads the version info of every installed instance again, in case it changed.
    pub(crate) async fn refresh_infos(&self) -> crate::Result<()> {
        self.versions.minecraft(Freshness::Fresh).await?;
        let mut refreshed = HashSet::new();
        for metadata in ::instances::list_instances(&self.pool).await? {
            let instance = metadata.instance;
            if instance.install_stage != InstanceInstallStage::Installed {
                continue;
            }
            let side = instance.kind.side();
            let Ok(game) = self.find(&metadata.applied_content_set, side).await
            else {
                continue;
            };
            let file = self.directories.version_info_file(
                &game.id(),
                game.loader.is_some(),
                side,
            );
            if !refreshed.insert(file) {
                continue;
            }
            if let Err(error) = self.info(&game, Existing::Replace).await {
                tracing::warn!(
                    "Failed to refresh version info for {}: {error:#}",
                    game.id()
                );
            }
        }
        Ok(())
    }
}

pub(crate) fn install_side(side: Side) -> copal_install::Side {
    match side {
        Side::Client => copal_install::Side::Client,
        Side::Server => copal_install::Side::Server,
    }
}
