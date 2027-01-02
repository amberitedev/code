//! Theseus state management system
use crate::access::BoxFuture;
use crate::api::metadata::GameVersions;
use crate::feeds::Feeds;
use crate::games::{Games, LimitedDownloads};
use crate::install::recovery::UpdateBackups;
use crate::instances::diagnostics::{Diagnostics, NoSecrets, Secrets};
use crate::instances::files::{Files, Uploads};
use crate::instances::worlds::{LocalServerLists, ServerLists, Worlds};
use crate::modrinth_content::{Installed, ModrinthContent};
use crate::util::fetch::FetchSemaphore;
use ::instances::{
    InstanceLocks, Instances, SandboxMode,
    content::{ContentFiles, FileHashes},
    content_groups::ContentGroups,
    content_store,
    icons::Icons,
    io::IoSemaphore,
    links::Links,
};
use copal_sandbox::SandboxEnv;
use std::path::PathBuf;
use std::sync::{Arc, Weak};
use tokio::sync::{Mutex, Semaphore, watch};
use uuid::Uuid;

use crate::self_hosted::accounts::AccountEndpoints;
use crate::state::instances::watcher::FileWatcher;
use rsfx::persistence::{BackingPersistence, Persistence};
use rsfx::sql_sqlite::SqliteClient;

rsfx::import!({ ContentRow } from "@amberite/contracts/engine");

// Submodules
mod dirs;
pub use self::dirs::*;

pub(crate) mod instances;
use self::instances::refresh_all_instances;

mod process;
pub use self::process::*;

mod java_globals;
pub use self::java_globals::*;

mod sharing_problem;
pub use self::sharing_problem::*;

pub(crate) mod runtime_cache;

mod installs;
pub(crate) use self::installs::Installs;

mod storage;
pub use self::storage::{Storage, StoreUsage};

mod instance_host;
use self::instance_host::EngineHost;

mod sessions;
pub use self::sessions::*;

pub mod db;
pub mod db_backup;

/// The program an engine runs in. What an instance is comes from its own
/// [`InstanceKind`](::instances::InstanceKind).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Host {
    App,
    Core,
}

/// Which servers a Core runs. An engine on a Core has no other way to know: it only makes the
/// command that starts one.
pub trait ServerRuns: Send + Sync {
    /// Runs `list`, which lists an install of the server, unless the server runs, starts or stops.
    /// The host starts no server in between, and none that has an install listed.
    fn unless_running(&self, id: &str, list: &mut dyn FnMut());

    /// Waits until the server does not run, for an install that is listed.
    fn stopped<'a>(&'a self, id: &'a str) -> BoxFuture<'a, ()>;
}

pub struct EngineConfig {
    /// The host's database, with the engine's migrations run ([`db::migrate`]).
    pub db: SqliteClient,
    pub data_dir: PathBuf,
    pub instances_dir: PathBuf,
    pub logs_dir: Option<PathBuf>,
    /// Where game files go: versions, libraries, loaders and Java. `None` is `data_dir/meta`.
    pub metadata_dir: Option<PathBuf>,
    pub host: Host,
    pub max_concurrent_downloads: usize,
    pub max_concurrent_writes: usize,
    pub feeds: Feeds,
    pub accounts: Option<AccountEndpoints>,
    pub hooks: Option<Arc<dyn InstanceHooks>>,
    /// `None` keeps each instance's servers in its own `servers.dat`.
    pub server_lists: Option<Arc<dyn ServerLists>>,
    /// `None` has none to hide.
    pub secrets: Option<Arc<dyn Secrets>>,
    /// What every request from this process sends as its user agent; the first engine sets it.
    pub user_agent: String,
    /// The stores [`Modrinth`](crate::modrinth::Modrinth) caches in. The App passes the ones its
    /// page's `TauriPersistence` uses, so both share answers.
    pub persistence: rsfx::persistence::BackingPersistence,
    /// Another Modrinth API, such as a test's fake; `None` asks Modrinth.
    pub modrinth_api: Option<String>,
}

/// Host work the engine's own instance changes wait on. The App keeps synced options and packs
/// here; the defaults are an engine with nothing synced.
pub trait InstanceHooks: Send + Sync {
    /// Called once as the engine is built, before any other hook, with the engine they serve.
    fn bind(&self, _engine: std::sync::Weak<Engine>) {}

    /// Runs before a modpack update, while the instance's files are as the user left them.
    fn before_pack_update<'a>(
        &'a self,
        _engine: &'a Engine,
        _instance_id: &'a str,
    ) -> BoxFuture<'a, crate::Result<()>> {
        Box::pin(async { Ok(()) })
    }

    /// Runs after a modpack update, over the pack's files.
    fn after_pack_update<'a>(
        &'a self,
        _engine: &'a Engine,
        _instance_id: &'a str,
        _overrides: PackOverrides<'a>,
    ) -> BoxFuture<'a, crate::Result<()>> {
        Box::pin(async { Ok(()) })
    }

    /// The access token of a Minecraft account, for a game in the sandbox that an earlier start of this
    /// program left running.
    fn minecraft_token<'a>(
        &'a self,
        _account: Uuid,
    ) -> BoxFuture<'a, crate::Result<Option<String>>> {
        Box::pin(async { Ok(None) })
    }

    /// The sandbox of an instance that chooses none itself.
    fn sandbox_mode(&self) -> BoxFuture<'_, crate::Result<SandboxMode>> {
        Box::pin(async { Ok(SandboxMode::Always) })
    }

    /// `copy` was made as a duplicate of `source`, whose files it gets next. A copy that stopped
    /// half-way runs this again.
    fn copied<'a>(
        &'a self,
        _source: &'a str,
        _copy: &'a str,
    ) -> BoxFuture<'a, crate::Result<()>> {
        Box::pin(async { Ok(()) })
    }

    /// Held while an instance's folder is deleted.
    fn removing<'a>(&'a self) -> BoxFuture<'a, Box<dyn Send + 'a>> {
        Box::pin(async { Box::new(()) as Box<dyn Send> })
    }

    fn decorate_content<'a>(
        &'a self,
        _instance_id: &'a str,
        _rows: &'a mut [ContentRow],
    ) -> BoxFuture<'a, crate::Result<()>> {
        Box::pin(async { Ok(()) })
    }

    /// An install of the instance finished.
    fn installed<'a>(
        &'a self,
        _engine: &'a Engine,
        _instance_id: &'a str,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    /// A user installed `path` into the instance.
    fn content_installed<'a>(
        &'a self,
        _engine: &'a Engine,
        _instance_id: &'a str,
        _path: &'a str,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    /// A user updated, toggled or removed the content at `paths`.
    fn content_changed<'a>(
        &'a self,
        _engine: &'a Engine,
        _instance_id: &'a str,
        _paths: &'a [&'a str],
    ) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }
}

struct NoHooks;

impl InstanceHooks for NoHooks {}

/// What a pack update wrote over the instance.
pub struct PackOverrides<'a> {
    pub servers: PackServers<'a>,
    pub game_options: Option<GameOptionsPackSource>,
}

/// Where a modpack keeps the `options.txt` it ships.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GameOptionsPackSource {
    ClientOverrides,
    Overrides,
    ClientOverridesYosbr,
    OverridesYosbr,
    ClientOverridesDefaultOptions,
    OverridesDefaultOptions,
}

impl GameOptionsPackSource {
    pub const YOSBR_OPTIONS_PATH: &str = "config/yosbr/options.txt";
    pub const DEFAULT_OPTIONS_PATH: &str = "config/defaultoptions/options.txt";

    pub fn as_str(self) -> &'static str {
        match self {
            Self::ClientOverrides
            | Self::ClientOverridesYosbr
            | Self::ClientOverridesDefaultOptions => "client_overrides",
            Self::Overrides
            | Self::OverridesYosbr
            | Self::OverridesDefaultOptions => "overrides",
        }
    }

    pub fn template_path(self) -> Option<&'static str> {
        match self {
            Self::ClientOverridesYosbr | Self::OverridesYosbr => {
                Some(Self::YOSBR_OPTIONS_PATH)
            }
            Self::ClientOverridesDefaultOptions
            | Self::OverridesDefaultOptions => Some(Self::DEFAULT_OPTIONS_PATH),
            Self::ClientOverrides | Self::Overrides => None,
        }
    }
}

pub enum PackServers<'a> {
    /// The update left the server list alone.
    Untouched,
    /// The instance ignores the pack's servers.
    Ignored,
    /// The pack's server list file, if it has one.
    Pack(Option<&'a str>),
}

pub struct Engine {
    pub host: Host,

    /// Information on the location of files used in the launcher
    pub directories: DirectoryInfo,
    pub content_store: Arc<content_store::ContentStore>,
    pub storage: Storage,

    /// Semaphore used to limit concurrent network requests and avoid errors
    pub fetch_semaphore: FetchSemaphore,
    /// Semaphore used to limit concurrent I/O and avoid errors
    pub io_semaphore: Arc<IoSemaphore>,
    /// Semaphore to limit concurrent API requests. This is separate from the fetch semaphore
    /// to keep API functionality while the app is performing intensive tasks.
    pub api_semaphore: FetchSemaphore,
    pub(crate) installs: Arc<Installs>,
    pub(crate) workflows: crate::workflows::Workflows,
    pub(crate) instance_locks: Arc<InstanceLocks>,
    pub(crate) publish_reports: crate::api::instance::PublishReports,
    pub(crate) shares: Arc<sharing::shares::HeldShares>,
    pub files: Files,
    pub(crate) uploads: Uploads,

    /// Process manager
    pub process_manager: Arc<ProcessManager>,

    pub(crate) pool: SqliteClient,

    pub(crate) file_watcher: Arc<FileWatcher>,

    pub feeds: Feeds,

    pub content_groups: ContentGroups,
    pub links: Links,
    pub worlds: Worlds,
    pub diagnostics: Diagnostics,
    pub instances: Instances,
    pub content_files: Arc<ContentFiles>,
    pub modrinth_content: ModrinthContent,
    pub(crate) icons: Icons,

    pub sessions: Sessions,

    pub modrinth: crate::modrinth::Modrinth,

    pub games: Games,

    /// The client for the files a server's pack downloads (`pack_hosts`).
    pub(crate) pack_client: reqwest::Client,

    hooks: Arc<dyn InstanceHooks>,

    /// `None` on a Core until [`Engine::set_server_runs`], and always in the App.
    server_runs: watch::Sender<Option<Weak<dyn ServerRuns>>>,

    /// Created from [`SandboxEnv::new`], or the reason sandboxing is
    /// unavailable on this system.
    pub sandbox_env: Result<SandboxEnv, String>,
    /// Created from [`SandboxEnv::noop`].
    pub sandbox_env_noop: SandboxEnv,
}

impl Engine {
    /// Opens an engine on the folders `config` names, as they are: the host has finished any
    /// directory move first. Its background tasks hold a `Weak` and end once the last `Arc` is
    /// dropped.
    pub async fn new(config: EngineConfig) -> crate::Result<Arc<Self>> {
        let (state, watcher_events) = Self::open(config).await?;
        state
            .process_manager
            .pick_up(&Arc::downgrade(&state))
            .await?;
        crate::workflows::Workflows::start(&state).await;
        state.spawn_background(watcher_events);
        Ok(state)
    }

    /// The host's database, which holds the engine's tables.
    pub fn pool(&self) -> &SqliteClient {
        &self.pool
    }

    pub fn hooks(&self) -> &dyn InstanceHooks {
        &*self.hooks
    }

    /// A Core calls this once it knows which servers run. Installs that an earlier Core left
    /// part-way go on from then.
    pub fn set_server_runs(&self, runs: Weak<dyn ServerRuns>) {
        self.server_runs.send_replace(Some(runs));
    }

    /// Runs `list`, which lists an install of the instance, unless the instance runs. From then on
    /// a Core does not start it.
    pub(crate) fn unless_running<T>(
        &self,
        instance_id: &str,
        list: impl FnOnce() -> T,
    ) -> crate::Result<T> {
        let (mut list, mut listed) = (Some(list), None);
        let mut list = || listed = list.take().map(|list| list());
        if !self.process_manager.is_running(instance_id) {
            let runs = self.server_runs.borrow().as_ref().map(Weak::upgrade);
            match runs.flatten() {
                Some(runs) => runs.unless_running(instance_id, &mut list),
                None => list(),
            }
        }
        listed.ok_or_else(|| crate::ErrorKind::InstanceRunning.into())
    }

    /// Waits until a Core does not run the instance, whose install is listed. Hardly any finds it
    /// running: one an earlier Core left, such as after its database was put back, or one that left
    /// the list for a moment before rsfx knew its run.
    pub(crate) async fn server_stopped(&self, instance_id: &str) {
        if self.host == Host::App {
            return;
        }
        let mut known = self.server_runs.subscribe();
        let runs = match known.wait_for(Option::is_some).await {
            Ok(runs) => runs.as_ref().and_then(Weak::upgrade),
            Err(_) => None,
        };
        if let Some(runs) = runs {
            runs.stopped(instance_id).await;
        }
    }

    /// The fallible part of `new`; it spawns nothing.
    #[tracing::instrument(skip_all)]
    async fn open(
        config: EngineConfig,
    ) -> crate::Result<(
        Arc<Self>,
        tokio::sync::mpsc::Receiver<instances::watcher::Changes>,
    )> {
        let EngineConfig {
            db: pool,
            data_dir,
            instances_dir,
            logs_dir,
            metadata_dir,
            host,
            max_concurrent_downloads,
            max_concurrent_writes,
            feeds,
            accounts,
            hooks,
            server_lists,
            secrets,
            user_agent,
            persistence,
            modrinth_api,
        } = config;
        let _ = crate::USER_AGENT.set(user_agent);
        let directories = DirectoryInfo::init(
            data_dir,
            instances_dir,
            logs_dir,
            metadata_dir,
        )
        .await?;

        let store_lock =
            content_store::ContentStore::lock_process(&directories.config_dir)
                .await?;

        let fetch_semaphore =
            FetchSemaphore(Arc::new(Semaphore::new(max_concurrent_downloads)));
        let io_semaphore =
            Arc::new(IoSemaphore(Semaphore::new(max_concurrent_writes)));
        let api_semaphore =
            FetchSemaphore(Arc::new(Semaphore::new(max_concurrent_downloads)));

        let folders = directories.instance_folders();
        let content_store = Arc::new(
            content_store::ContentStore::new(
                &folders,
                pool.clone(),
                store_lock,
            )
            .await?,
        );

        tracing::info!("Initializing file watcher");
        let (file_watcher, watcher_events) = instances::watcher::init_watcher();
        let pack_client = crate::util::fetch::pack_client()?;
        // The sandbox helper re-runs the current binary; only the App's
        // main handles that.
        let sandbox_env = match host {
            Host::App => {
                #[expect(
                    clippy::cfg_not_test,
                    reason = "a test program is its own helper in another way"
                )]
                #[cfg(not(test))]
                let env = SandboxEnv::new();
                #[cfg(test)]
                let env = SandboxEnv::with_helper(tests::sandbox_helper);
                env.await.map_err(|error| {
                    tracing::error!("Failed to set up sandboxing: {error:?}");
                    format!("{error:#}")
                })
            }
            Host::Core => {
                Err("Sandboxing is only available in the App".to_owned())
            }
        };

        let hooks = hooks.unwrap_or_else(|| Arc::new(NoHooks));
        let sessions = Sessions::new(accounts);
        let saved =
            Persistence::new(BackingPersistence::sql(pool.clone()).await?);
        let modrinth = crate::modrinth::Modrinth::new(
            persistence,
            &saved,
            sessions.clone(),
            modrinth_api.as_deref(),
        );
        let games = Games {
            pool: pool.clone(),
            directories: directories.clone(),
            store: Arc::clone(&content_store),
            feeds: feeds.clone(),
            downloads: LimitedDownloads {
                semaphore: fetch_semaphore.clone(),
                sessions: sessions.clone(),
            },
            versions: GameVersions::new(
                &saved,
                api_semaphore.clone(),
                sessions.clone(),
            ),
            host,
            hooks: Arc::clone(&hooks),
            sandbox_env: sandbox_env.clone(),
        };
        // No install runs yet, so these are of one that a crash cut off.
        let left = directories.loader_installs_dir();
        if let Err(error) = tokio::fs::remove_dir_all(&left).await
            && error.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!("Could not delete {}: {error}", left.display());
        }
        let installs = Arc::new(Installs::default());
        let workflows = crate::workflows::Workflows::new(&pool).await?;
        let uploads = Uploads::new(folders.staging.clone());
        let instance_locks = Arc::new(InstanceLocks::default());
        let files = Files::new(
            pool.clone(),
            folders.clone(),
            &content_store,
            Arc::clone(&instance_locks),
            UpdateBackups {
                runs: workflows.runs.clone(),
                directories: directories.clone(),
                store: Arc::clone(&content_store),
                io_semaphore: Arc::clone(&io_semaphore),
            },
        );
        let worlds = Worlds::new(
            pool.clone(),
            directories.instances_dir(),
            server_lists.unwrap_or_else(|| Arc::new(LocalServerLists)),
        );
        let diagnostics = Diagnostics::new(
            pool.clone(),
            directories.clone(),
            feeds.clone(),
            secrets.unwrap_or_else(|| Arc::new(NoSecrets)),
        );
        let file_watcher = Arc::new(file_watcher);
        let process_manager = Arc::new(ProcessManager::new(
            pool.clone(),
            directories.clone(),
            feeds.clone(),
            worlds.clone(),
        ));
        let storage = Storage {
            pool: pool.clone(),
            directories: directories.clone(),
            store: Arc::clone(&content_store),
            modrinth: modrinth.clone(),
            running: Arc::clone(&process_manager) as _,
            workflows: workflows.engine.clone(),
            cleaning: Mutex::new(()),
        };
        let icons = Icons::new(
            directories.caches_dir().join("icons"),
            Arc::clone(&io_semaphore),
        );
        let instances = Instances {
            pool: pool.clone(),
            folders: folders.clone(),
            store: Arc::clone(&content_store),
            locks: Arc::clone(&instance_locks),
            running: Arc::clone(&process_manager) as _,
            host: Arc::new(EngineHost {
                watcher: Arc::clone(&file_watcher),
                instances_dir: directories.instances_dir(),
                hooks: Arc::clone(&hooks),
            }),
        };
        let content_files = Arc::new(ContentFiles {
            pool: pool.clone(),
            folders,
            content_store: Arc::clone(&content_store),
            instance_locks: Arc::clone(&instance_locks),
            running: Arc::clone(&process_manager) as _,
            changed_paths: feeds.paths().clone(),
            icons: icons.clone(),
            hashes: FileHashes::new(&saved, directories.instances_dir()),
            // What a file says about itself never changes.
            embedded: saved.make("embedded_metadata", |_, _| None),
        });
        let modrinth_content = ModrinthContent {
            files: Arc::clone(&content_files),
            host,
            pool: pool.clone(),
            content_store: Arc::clone(&content_store),
            hooks: Arc::clone(&hooks),
            installed: Installed::new(&saved, &modrinth, pool.clone()),
            modrinth: modrinth.clone(),
            sessions: sessions.clone(),
            fetch_semaphore: fetch_semaphore.clone(),
        };
        let state = Arc::new_cyclic(|engine| {
            hooks.bind(engine.clone());
            Self {
                host,
                directories,
                content_store,
                storage,
                fetch_semaphore,
                io_semaphore,
                api_semaphore,
                installs,
                workflows,
                instance_locks,
                files,
                publish_reports: crate::api::instance::PublishReports::default(
                ),
                shares: Arc::default(),
                uploads,
                process_manager,
                content_groups: ContentGroups::new(pool.clone()),
                links: Links::new(pool.clone()),
                worlds,
                diagnostics,
                instances,
                content_files,
                modrinth_content,
                icons,
                pool,
                file_watcher,
                feeds,
                sessions,
                modrinth,
                games,
                pack_client,
                hooks,
                server_runs: watch::Sender::new(None),
                sandbox_env,
                sandbox_env_noop: SandboxEnv::noop(),
            }
        });

        // Before anything looks at an instance. A launch tries again, and fails if this does.
        #[cfg(windows)]
        let in_place =
            crate::launcher::repair::undo_unfinished(&state.directories)
                .await
                .inspect_err(|error| tracing::error!("{error}"))
                .is_ok();
        #[cfg(not(windows))]
        let in_place = true;
        // Else a file that is not back yet looks deleted. Each change of an instance recovers it too.
        if in_place {
            state.content_files.settle_all().await?;
            state.content_store.recover(None).await?;
            state
                .content_store
                .recover_abandoned(&state.directories.install_backups_dir())
                .await?;
        }
        Ok((state, watcher_events))
    }

    fn spawn_background(
        self: &Arc<Self>,
        watcher_events: tokio::sync::mpsc::Receiver<
            instances::watcher::Changes,
        >,
    ) {
        instances::watcher::watch_instance_events(
            Arc::downgrade(self),
            watcher_events,
        );

        let maintained = Arc::downgrade(self);
        tokio::spawn(async move {
            let mut interval =
                tokio::time::interval(std::time::Duration::from_secs(600));
            interval.set_missed_tick_behavior(
                tokio::time::MissedTickBehavior::Skip,
            );
            loop {
                interval.tick().await;
                let Some(state) = maintained.upgrade() else {
                    return;
                };
                if let Err(error) = state.storage.cleanup(false).await {
                    tracing::debug!(
                        "Shared content cache cleanup deferred: {error}"
                    );
                }
            }
        });

        let starting = Arc::downgrade(self);
        tokio::spawn(async move {
            let Some(state) = starting.upgrade() else {
                return;
            };
            instances::watcher::watch_instances_init(
                &state.file_watcher,
                &state.directories.instances_dir(),
                &state.pool,
            )
            .await;
            if let Err(error) = refresh_all_instances(&state).await {
                tracing::error!("Failed to refresh instances: {error}");
            }
            if let Err(error) = state.games.refresh_infos().await {
                tracing::error!("Failed to refresh version info: {error}");
            }
        });
    }

    pub(crate) async fn before_pack_update(
        &self,
        instance_id: &str,
    ) -> crate::Result<()> {
        self.hooks.before_pack_update(self, instance_id).await
    }

    pub(crate) async fn after_pack_update(
        &self,
        instance_id: &str,
        overrides: PackOverrides<'_>,
    ) -> crate::Result<()> {
        self.hooks
            .after_pack_update(self, instance_id, overrides)
            .await
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use ::instances::{
        ClientConfig, ContentSet, ContentSetStatus, ContentSourceKind,
        Instance, InstanceInstallStage, InstanceKind, InstanceLaunchOverrides,
        InstanceLink, LauncherFeatureVersion, ModLoader, ReleaseChannel,
        ServerConfig,
        adapters::sqlite::{content_rows, instance_rows},
    };
    use std::path::Path;

    /// A player's instance.
    pub(crate) async fn add_instance(state: &Engine, id: &str, path: &str) {
        add(state, InstanceKind::Client(ClientConfig {}), id, path).await;
    }

    /// A Core's servers, where `running` runs.
    pub(crate) struct Servers {
        pub(crate) running: Option<&'static str>,
    }

    impl ServerRuns for Servers {
        fn unless_running(&self, id: &str, list: &mut dyn FnMut()) {
            if self.running != Some(id) {
                list();
            }
        }

        fn stopped<'a>(&'a self, id: &'a str) -> BoxFuture<'a, ()> {
            assert_ne!(self.running, Some(id), "nothing stops it");
            Box::pin(async {})
        }
    }

    /// Lets the installs of an engine on a Core go on, as a Core with no server that runs does.
    pub(crate) fn no_server_runs(engine: &Engine) {
        let runs: Weak<Servers> = Weak::new();
        engine.set_server_runs(runs);
    }

    pub(crate) async fn add_server(
        state: &Engine,
        id: &str,
        path: &str,
        port: u16,
    ) {
        add(
            state,
            InstanceKind::Server(ServerConfig::new(port)),
            id,
            path,
        )
        .await;
    }

    async fn add(state: &Engine, kind: InstanceKind, id: &str, path: &str) {
        let now = chrono::Utc::now();
        let content_set_id = format!("content-set:{id}");
        state
            .pool
            .with_transaction(async |tx| {
                instance_rows::insert_instance(
                    &Instance {
                        id: id.to_string(),
                        kind,
                        path: path.to_string(),
                        applied_content_set_id: Some(content_set_id.clone()),
                        install_stage: InstanceInstallStage::Installed,
                        launcher_feature_version:
                            LauncherFeatureVersion::MOST_RECENT,
                        update_channel: ReleaseChannel::Release,
                        name: id.to_string(),
                        icon_path: None,
                        created: now,
                        modified: now,
                        last_played: None,
                        submitted_time_played: 0,
                        recent_time_played: 0,
                    },
                    &mut *tx,
                )
                .await
                .unwrap();
                content_rows::insert_content_set(
                    &ContentSet {
                        id: content_set_id,
                        instance_id: id.to_string(),
                        name: "Default".to_string(),
                        source_kind: ContentSourceKind::Local,
                        status: ContentSetStatus::Available,
                        game_version: "1.21.1".to_string(),
                        protocol_version: None,
                        loader: ModLoader::Fabric,
                        loader_version: None,
                        created: now,
                        modified: now,
                    },
                    &mut *tx,
                )
                .await
                .unwrap();
                instance_rows::upsert_instance_link(
                    id,
                    &InstanceLink::Unmanaged,
                    &mut *tx,
                )
                .await
                .unwrap();
                instance_rows::upsert_instance_launch_overrides(
                    &InstanceLaunchOverrides::empty(id.to_string()),
                    &mut *tx,
                )
                .await
                .unwrap();
                Ok::<_, crate::Error>(())
            })
            .await
            .unwrap();
    }

    /// An App engine keeping everything in `dir`.
    pub(crate) async fn config(dir: PathBuf) -> EngineConfig {
        crate::install_crypto_provider();
        EngineConfig {
            db: db::open_in(&dir).await,
            instances_dir: dir.join(INSTANCES_FOLDER_NAME),
            data_dir: dir,
            logs_dir: None,
            metadata_dir: None,
            host: Host::App,
            max_concurrent_downloads: 10,
            max_concurrent_writes: 10,
            feeds: Feeds::new(),
            accounts: None,
            hooks: None,
            server_lists: None,
            secrets: None,
            user_agent: "engine-test".to_owned(),
            persistence: rsfx::persistence::BackingPersistence::memory(),
            modrinth_api: None,
        }
    }

    pub(crate) async fn engine(dir: PathBuf) -> Arc<Engine> {
        Engine::new(config(dir).await).await.unwrap()
    }

    /// This test program, in which the test below is what the App does first.
    pub(super) fn sandbox_helper() -> std::process::Command {
        let program = std::env::current_exe().unwrap();
        let mut command = std::process::Command::new(program);
        command.args(["--exact", SANDBOX_HELPER]);
        command
    }

    const SANDBOX_HELPER: &str = "state::tests::is_a_sandbox_helper";

    #[test]
    fn is_a_sandbox_helper() {
        let ours: Vec<_> = std::env::args_os()
            .skip_while(|argument| argument != SANDBOX_HELPER)
            .skip(1)
            .collect();
        if !ours.is_empty() {
            assert!(copal_sandbox::helper::run_with_args(ours).unwrap());
        }
    }

    /// Make `link` a link to the folder `target`: a symlink on Unix, a junction on Windows, which
    /// needs no privilege.
    pub(crate) fn link_dir(target: &Path, link: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
        #[cfg(windows)]
        assert!(
            std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(link)
                .arg(target)
                .output()
                .unwrap()
                .status
                .success()
        );
    }

    pub(crate) fn write(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, path.to_string_lossy().as_bytes()).unwrap();
    }

    async fn content_paths(state: &Engine, id: &str) -> Vec<String> {
        let mut paths: Vec<_> = state
            .content_files
            .sync_content_files(id)
            .await
            .unwrap()
            .into_iter()
            .map(|file| file.relative_path)
            .collect();
        paths.sort();
        paths
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn two_engines_list_their_own_content() {
        crate::install_crypto_provider();
        let tmp = tempfile::tempdir().unwrap();
        let (a_dir, b_dir) = (tmp.path().join("a"), tmp.path().join("b"));
        write(&a_dir.join("profiles/Survival/mods/a.jar"));
        write(&b_dir.join("profiles/Survival/mods/b.jar"));
        write(&b_dir.join("profiles/Survival/resourcepacks/b.zip"));

        let (a, b) = (engine(a_dir).await, engine(b_dir).await);
        add_instance(&a, "a", "Survival").await;
        add_instance(&b, "b", "Survival").await;

        let (a_paths, b_paths) =
            tokio::join!(content_paths(&a, "a"), content_paths(&b, "b"));
        assert_eq!(a_paths, ["mods/a.jar"]);
        assert_eq!(b_paths, ["mods/b.jar", "resourcepacks/b.zip"]);

        let listed = crate::api::instance::list(&b).await.unwrap();
        let ids: Vec<_> = listed
            .iter()
            .map(|metadata| &metadata.instance.id)
            .collect();
        assert_eq!(ids, ["b"]);
    }

    /// Every file below `folder`, with what is in it.
    fn files(folder: &Path) -> Vec<(PathBuf, Vec<u8>)> {
        let mut files = Vec::new();
        for entry in std::fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                files.extend(self::files(&path));
            } else {
                files.push((path.clone(), std::fs::read(&path).unwrap()));
            }
        }
        files.sort();
        files
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_start_without_its_database_deletes_no_instance_and_no_world() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        let instances = data.join(INSTANCES_FOLDER_NAME);
        write(&instances.join("Survival/saves/World/level.dat"));
        write(&instances.join("Survival/mods/a.jar"));
        write(&instances.join("Server/world/level.dat"));
        write(&instances.join("Server/world/datapacks/a.zip"));
        write(&instances.join("Server/mods/b.jar"));
        let before = files(&instances);

        // Without its background tasks, which hold the data folder a little longer than this.
        let (known, events) =
            Engine::open(config(data.clone()).await).await.unwrap();
        add_instance(&known, "survival", "Survival").await;
        add_server(&known, "server", "Server", 25565).await;
        for id in ["survival", "server"] {
            assert!(!content_paths(&known, id).await.is_empty());
        }
        drop((known, events));

        // What a start does, one after the other.
        let mut config = config(data).await;
        config.db = db::open_in(&tmp.path().join("new")).await;
        let (state, _events) = Engine::open(config).await.unwrap();
        crate::workflows::Workflows::start(&state).await;
        assert!(crate::instance::list(&state).await.unwrap().is_empty());
        refresh_all_instances(&state).await.unwrap();
        state.storage.cleanup(false).await.unwrap();

        assert_eq!(files(&instances), before);
    }
}
