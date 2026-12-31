//! Theseus directory information
pub(crate) mod move_app_directory;
use crate::ErrorKind;
use crate::feeds::Feeds;
use anyhow::Context;
use copal_install::folders::Folders;
use rsfx::sql_sqlite::SqliteClient;
use shared::Side;
use std::path::{Path, PathBuf};
use tokio::fs;

pub const CACHES_FOLDER_NAME: &str = "caches";
pub const INSTANCES_FOLDER_NAME: &str = "profiles";
pub const INSTANCE_DATA_FOLDER_NAME: &str = "instance-data";
pub const RUNS_FOLDER_NAME: &str = "runs";
pub const METADATA_FOLDER_NAME: &str = "meta";
/// Has to sort after `profiles`. Its files can be hard links in there, and Windows leaves such a file
/// with the access of the folder that the sandbox was given last.
pub const SYNCED_OPTIONS_FOLDER_NAME: &str = "synced-options";
pub const STORE_FOLDER_NAME: &str = "store";

#[derive(Clone, Debug)]
pub struct DirectoryInfo {
    pub config_dir: PathBuf, // Base config directory: instances, minecraft downloads, etc. Changeable as a setting.
    instances_dir: PathBuf,
    logs_dir: Option<PathBuf>,
    metadata_dir: Option<PathBuf>,
}

/// The folders the parts of an instance work in.
#[derive(Clone, Debug)]
pub struct InstanceFolders {
    /// Holds each instance's folder.
    pub instances: PathBuf,
    pub store: PathBuf,
    pub synced_options: PathBuf,
    /// Files on their way into an instance.
    pub staging: PathBuf,
    private: PathBuf,
    runs: PathBuf,
}

impl InstanceFolders {
    pub fn content_store(&self) -> PathBuf {
        self.store.join("content")
    }

    /// An instance's own home, app data and temporary files, which no other instance reaches.
    ///
    /// This must not be used by the launcher, since anything in it can be tampered
    /// with by the game.
    pub fn private(&self, instance_id: &str) -> PathBuf {
        self.private.join(folder_name(instance_id))
    }

    /// Where copal-run keeps what it needs to find the instance's game again, and what it printed.
    pub fn run(&self, instance_id: &str) -> PathBuf {
        self.runs.join(folder_name(instance_id))
    }
}

impl DirectoryInfo {
    /// Get all paths needed for Theseus to operate properly
    #[tracing::instrument]
    pub async fn init(
        config_dir: PathBuf,
        instances_dir: PathBuf,
        logs_dir: Option<PathBuf>,
        metadata_dir: Option<PathBuf>,
    ) -> crate::Result<Self> {
        fs::create_dir_all(&config_dir)
            .await
            .context(ErrorKind::FSError(
                "error creating Theseus config directory".to_string(),
            ))?;

        Ok(Self {
            config_dir,
            instances_dir,
            logs_dir,
            metadata_dir,
        })
    }

    /// The same folders, with every link on the way to them resolved. A sandbox on Windows can't follow
    /// one. Links inside of them stay.
    pub fn resolved(&self) -> Self {
        let resolve = |path: PathBuf| match dunce::canonicalize(&path) {
            // Windows spells a network drive as `\\?\UNC\`, which Java does not understand
            Ok(real) if !real.to_string_lossy().starts_with(r"\\?\") => real,
            _ => path,
        };
        Self {
            config_dir: resolve(self.config_dir.clone()),
            instances_dir: resolve(self.instances_dir.clone()),
            logs_dir: self.logs_dir.clone(),
            metadata_dir: Some(resolve(self.metadata_dir())),
        }
    }

    pub fn store_dir(&self) -> PathBuf {
        self.config_dir.join(STORE_FOLDER_NAME)
    }

    pub fn instance_folders(&self) -> InstanceFolders {
        InstanceFolders {
            instances: self.instances_dir(),
            store: self.store_dir(),
            synced_options: self.synced_options_dir(),
            staging: self.caches_dir().join("staging"),
            private: self.instance_data_dir(),
            runs: self.config_dir.join(RUNS_FOLDER_NAME),
        }
    }

    /// Get the Minecraft instance metadata directory
    #[inline]
    pub fn metadata_dir(&self) -> PathBuf {
        self.metadata_dir
            .clone()
            .unwrap_or_else(|| self.config_dir.join(METADATA_FOLDER_NAME))
    }

    /// Where `copal-install` keeps the files instances share.
    pub fn game_folders(&self) -> Folders {
        Folders::new(self.metadata_dir())
    }

    pub fn install_backups_dir(&self) -> PathBuf {
        self.metadata_dir().join("install_job_backups")
    }

    /// Get the Minecraft java versions metadata directory
    #[inline]
    pub fn java_versions_dir(&self) -> PathBuf {
        self.metadata_dir().join("java_versions")
    }

    /// Get the Minecraft versions metadata directory
    #[inline]
    pub fn versions_dir(&self) -> PathBuf {
        self.metadata_dir().join("versions")
    }

    /// Get the metadata directory for a given version
    #[inline]
    pub fn version_dir(&self, version: &str) -> PathBuf {
        self.versions_dir().join(version)
    }

    /// The resolved version info of `version` in its folder. A server's holds what its loader
    /// adds for servers, so the two sides never share a loader's.
    pub fn version_info_file(
        &self,
        version: &str,
        has_loader: bool,
        side: Side,
    ) -> PathBuf {
        self.game_folders().version_info(
            version,
            has_loader,
            crate::games::install_side(side),
        )
    }

    /// Get the Minecraft libraries metadata directory
    #[inline]
    pub fn libraries_dir(&self) -> PathBuf {
        self.metadata_dir().join("libraries")
    }

    /// Get the Minecraft assets metadata directory
    #[inline]
    pub fn assets_dir(&self) -> PathBuf {
        self.metadata_dir().join("assets")
    }

    /// Get the assets index directory
    #[inline]
    pub fn assets_index_dir(&self) -> PathBuf {
        self.assets_dir().join("indexes")
    }

    /// Get the assets objects directory
    #[inline]
    pub fn objects_dir(&self) -> PathBuf {
        self.assets_dir().join("objects")
    }

    /// Get the directory for a specific object
    #[inline]
    pub fn object_dir(&self, hash: &str) -> PathBuf {
        self.objects_dir().join(&hash[..2]).join(hash)
    }

    /// Get the Minecraft log config's directory
    #[inline]
    pub fn log_configs_dir(&self) -> PathBuf {
        self.metadata_dir().join("log_configs")
    }

    /// Get the Minecraft legacy assets metadata directory
    #[inline]
    pub fn legacy_assets_dir(&self) -> PathBuf {
        self.metadata_dir().join("resources")
    }

    /// Get the Minecraft legacy assets metadata directory
    #[inline]
    pub fn natives_dir(&self) -> PathBuf {
        self.metadata_dir().join("natives")
    }

    /// Get the natives directory for a version of Minecraft
    #[inline]
    pub fn version_natives_dir(&self, version: &str) -> PathBuf {
        self.natives_dir().join(version)
    }

    /// Get the directory containing instance icons
    #[inline]
    pub fn icon_dir(&self) -> PathBuf {
        self.config_dir.join("icons")
    }

    /// Get the instances directory
    #[inline]
    pub fn instances_dir(&self) -> PathBuf {
        self.instances_dir.clone()
    }

    /// Get the directory for files that are used to launch the game, such as JARs. This
    /// must not be modifiable by sandboxed instances.
    #[inline]
    pub fn launcher_files_dir(&self) -> PathBuf {
        self.metadata_dir().join("launcher-files")
    }

    /// Holds a folder for each sandboxed instance, see [`Self::instance_private_dir`].
    #[inline]
    pub fn instance_data_dir(&self) -> PathBuf {
        self.config_dir.join(INSTANCE_DATA_FOLDER_NAME)
    }

    /// See [`InstanceFolders::private`].
    #[inline]
    pub fn instance_private_dir(&self, instance_id: &str) -> PathBuf {
        self.instance_folders().private(instance_id)
    }

    /// See [`InstanceFolders::run`].
    pub fn run_folder(&self, instance_id: &str) -> PathBuf {
        run_folder(&self.config_dir, instance_id)
    }

    #[inline]
    pub fn synced_options_dir(&self) -> PathBuf {
        self.config_dir.join(SYNCED_OPTIONS_FOLDER_NAME)
    }

    /// None when the host keeps no launcher logs.
    #[inline]
    pub fn launcher_logs_dir(&self) -> Option<PathBuf> {
        self.logs_dir.clone()
    }

    /// Get the cache directory for Theseus
    #[inline]
    pub fn caches_dir(&self) -> PathBuf {
        self.config_dir.join(CACHES_FOLDER_NAME)
    }

    /// Finishes a pending move of the data directory from `previous` to `destination`.
    /// `commit` records `destination` as the data directory; until then the move can be
    /// cancelled.
    #[tracing::instrument(skip(sql, feeds, commit))]
    pub(crate) async fn move_launcher_directory(
        previous: Option<&Path>,
        destination: &Path,
        settings_dir: &Path,
        sql: &SqliteClient,
        feeds: &Feeds,
        commit: impl AsyncFnOnce(&Path) -> crate::Result<()>,
    ) -> crate::Result<()> {
        Self::try_move_launcher_directory(
            previous,
            destination,
            settings_dir,
            sql,
            feeds,
            commit,
        )
        .await
        .context(ErrorKind::DirectoryMoveFailed)
    }

    async fn try_move_launcher_directory(
        previous: Option<&Path>,
        destination: &Path,
        initial: &Path,
        pool: &SqliteClient,
        feeds: &Feeds,
        commit: impl AsyncFnOnce(&Path) -> crate::Result<()>,
    ) -> crate::Result<()> {
        let previous_root = match previous {
            Some(previous) => Some(fs::canonicalize(previous).await?),
            None => None,
        };
        fs::create_dir_all(destination).await?;
        let destination_root = fs::canonicalize(destination).await?;
        let moving = previous_root
            .as_ref()
            .is_some_and(|root| root != &destination_root);
        let pending_move =
            super::content_store::setting(pool, "store_directory_move")
                .await?
                .filter(|checkpoint| !checkpoint.is_empty())
                .map(|checkpoint| {
                    serde_json::from_str::<(PathBuf, PathBuf)>(&checkpoint)
                })
                .transpose()?;
        let settings_root = fs::canonicalize(initial).await?;
        let mut locked_roots = std::collections::HashSet::from([settings_root]);
        let mut move_locks = Vec::new();
        let pending_roots = pending_move
            .as_ref()
            .into_iter()
            .flat_map(|(from, to)| [from, to]);
        for root in previous
            .into_iter()
            .chain(std::iter::once(destination))
            .chain(pending_roots.map(PathBuf::as_path))
        {
            let root = fs::canonicalize(root).await?;
            if locked_roots.insert(root.clone()) {
                move_locks.push(
                    super::content_store::ContentStore::lock_process(&root)
                        .await?,
                );
            }
        }
        if let Some(previous) = previous
            && moving
        {
            move_app_directory::move_app_directory(
                previous,
                destination,
                pool,
                feeds,
            )
            .await?;
        } else {
            move_app_directory::resume_completed_move(destination, pool)
                .await?;
        }
        commit(destination).await?;
        if let Some(previous) = previous
            && moving
        {
            move_app_directory::finish_app_directory_move(
                previous,
                destination,
                pool,
            )
            .await?;
        }
        drop(move_locks);
        Ok(())
    }
}
/// See [`DirectoryInfo::run_folder`].
pub(super) fn run_folder(config_dir: &Path, instance_id: &str) -> PathBuf {
    config_dir
        .join(RUNS_FOLDER_NAME)
        .join(folder_name(instance_id))
}

/// An ID such as `local:<uuid>` can't be a folder name on Windows, and removing the instance deletes
/// this folder, so it is never the one above.
fn folder_name(instance_id: &str) -> String {
    let name = instance_id
        .replace(|letter: char| !letter.is_ascii_alphanumeric(), "-");
    format!("instance-{name}")
}
