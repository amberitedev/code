use std::{
    collections::HashMap,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Weak},
};

use crate::state::{DirectoryInfo, Engine, JavaVersion};
use ::instances::{
    SandboxMode, SandboxSettings, adapters::sqlite::content_rows,
};
use copal_install::meta::minecraft::{LoggingConfiguration, LoggingSide};
use copal_install::version::ResolvedVersion as VersionInfo;
use copal_sandbox::{
    LocalPrograms, PathRule, ResumedSandbox, SandboxStdio, SavedSandbox,
    api::{SandboxApiChild, SandboxApiLauncher, SandboxApiService},
    minecraft::{MinecraftCommand, MinecraftLoggingConfig},
};
use parking_lot::Mutex;
use rsfx::sql_sqlite::SqliteClient;
use tokio::sync::oneshot;
use uuid::Uuid;

const THESEUS_MINECRAFT_LAUNCHER_MAIN_CLASS: &str =
    "com.modrinth.theseus.MinecraftLaunch";
/// The one Windows identity of every sandbox, because two can't connect to each other.
pub(crate) const SANDBOX_NAME: &str = "AmberiteMinecraftSandbox";

static LOGIN_HANDLER: LazyLock<Arc<SimpleLoginHandler>> =
    LazyLock::new(Default::default);
static SERVICE: LazyLock<SandboxApiService> =
    LazyLock::new(|| SandboxApiService::new(LOGIN_HANDLER.clone()));

/// The service runs on the runtime that it first started on, which ends with one test while others still
/// use it. So this starts it on one that stays.
#[cfg(test)]
pub(crate) fn serve_every_test() {
    static SERVING: LazyLock<(tokio::runtime::Runtime, SandboxApiChild)> =
        LazyLock::new(|| {
            crate::install_crypto_provider();
            let runtime = tokio::runtime::Runtime::new().unwrap();
            let child = {
                let _runtime = runtime.enter();
                SERVICE.clone().start(Uuid::nil()).unwrap()
            };
            (runtime, child)
        });
    LazyLock::force(&SERVING);
}

#[derive(Default)]
struct SimpleLoginHandler {
    sessions: Mutex<HashMap<Uuid, Arc<str>>>,
    /// Who knows the accounts of games that an earlier start of this program left running. One that
    /// could not sign in, such as without internet, is tried again when its game asks.
    resumed: Mutex<HashMap<Uuid, Weak<Engine>>>,
}

impl SandboxApiLauncher for SimpleLoginHandler {
    fn login(&self, uuid: Uuid, token: oneshot::Sender<Arc<str>>) {
        if let Some(access_token) = self.sessions.lock().get(&uuid) {
            token.send(access_token.clone()).ok();
            return;
        }
        let engine = self.resumed.lock().get(&uuid).and_then(Weak::upgrade);
        if let Some(engine) = engine {
            tokio::spawn(async move {
                if let Some(access_token) = sign_in(&engine, uuid).await {
                    token.send(access_token).ok();
                }
            });
        }
    }
}

/// Signs in the account of a game that an earlier start of this program left running.
async fn sign_in(engine: &Engine, account: Uuid) -> Option<Arc<str>> {
    match engine.hooks().minecraft_token(account).await {
        Ok(Some(token)) => {
            let token = Arc::<str>::from(token);
            LOGIN_HANDLER
                .sessions
                .lock()
                .insert(account, Arc::clone(&token));
            return Some(token);
        }
        Ok(None) => tracing::warn!(
            "The account of a running game is no longer signed in"
        ),
        Err(error) => tracing::warn!(
            "Failed to sign in the account of a running game: {error:#}"
        ),
    }
    None
}

pub(super) struct Session {
    pub access_token: String,
    child: Option<SandboxApiChild>,
}

pub(super) fn prepare_session(
    uuid: Uuid,
    access_token: String,
    sandboxed: bool,
) -> crate::Result<Session> {
    if !sandboxed {
        return Ok(Session {
            access_token,
            child: None,
        });
    }

    LOGIN_HANDLER
        .sessions
        .lock()
        .insert(uuid, access_token.into());
    let child = SERVICE.clone().start(uuid)?;

    Ok(Session {
        access_token: child.get_dummy_access_token().to_string(),
        child: Some(child),
    })
}

/// Keeps what the next start of this program needs to look after the sandbox of a game.
pub(crate) async fn keep(
    saved: &SavedSandbox,
    file: PathBuf,
) -> crate::Result<()> {
    let saved = saved.clone();
    tokio::task::spawn_blocking(move || saved.save(&file)).await?
}

/// Looks after the sandbox of a game that an earlier start of this program left running, for as long as
/// the result is kept. `None` for a game without a sandbox.
pub(crate) async fn resume(
    file: PathBuf,
    engine: &Weak<Engine>,
) -> crate::Result<Option<ResumedSandbox>> {
    let saved = tokio::task::spawn_blocking(move || SavedSandbox::load(&file))
        .await??;
    let Some(saved) = saved else {
        return Ok(None);
    };
    let account = saved.account();
    if let Some(account) = account {
        LOGIN_HANDLER.resumed.lock().insert(account, engine.clone());
    }
    let resumed = saved.resume(SERVICE.clone())?;
    if let Some(account) = account
        && let Some(engine) = engine.upgrade()
    {
        sign_in(&engine, account).await;
    }
    Ok(Some(resumed))
}

/// Ends the sandbox of a game and everything in it, also when a mod closed the game to us. `false` when
/// the game itself has to be ended, such as one without a sandbox.
pub(crate) async fn end(file: PathBuf) -> crate::Result<bool> {
    tokio::task::spawn_blocking(move || {
        SavedSandbox::load(&file)?.map_or(Ok(false), |saved| saved.kill())
    })
    .await?
}

/// Cleans up after the sandbox of a game that has ended. Fails when the game turns out to still run,
/// and keeps what the next try needs.
pub(crate) async fn forget(file: PathBuf) -> crate::Result<()> {
    tokio::task::spawn_blocking(move || {
        match SavedSandbox::load(&file) {
            Ok(Some(saved)) => saved.clean_up()?,
            Ok(None) => return Ok(()),
            Err(error) => {
                tracing::warn!("Cannot read {}: {error:#}", file.display());
            }
        }
        if let Err(error) = std::fs::remove_file(&file) {
            tracing::warn!("Failed to delete {}: {error}", file.display());
        }
        Ok(())
    })
    .await?
}

/// Whether a launch should run in the sandbox under `settings`.
///
/// In [`SandboxMode::Unrecognized`], an instance is sandboxed when any
/// enabled content entry isn't resolved to a Modrinth project version.
pub(super) async fn should_sandbox(
    settings: &SandboxSettings,
    content_set_id: &str,
    pool: &SqliteClient,
) -> crate::Result<bool> {
    Ok(match settings.mode {
        SandboxMode::Never => false,
        SandboxMode::Always => true,
        SandboxMode::Unrecognized => {
            content_rows::get_content_entries(content_set_id, pool)
                .await?
                .iter()
                .any(|entry| {
                    entry.enabled
                        && (entry.project_id.is_none()
                            || entry.version_id.is_none())
                })
        }
    })
}

/// Host folders to expose to a sandboxed instance.
#[derive(Default)]
pub(super) struct GrantedPaths {
    pub read_only: Vec<PathBuf>,
    pub read_write: Vec<PathBuf>,
}

pub(super) fn granted_paths(settings: &SandboxSettings) -> GrantedPaths {
    // Read-only to prevent mods from modifying files that the user later runs
    let mut read_only = Vec::new();
    if settings.allow_downloads
        && let Some(dir) = dirs::download_dir()
    {
        read_only.push(dir);
    }
    if settings.allow_documents
        && let Some(dir) = dirs::document_dir()
    {
        read_only.push(dir);
    }
    let mut read_write = settings
        .extra_paths
        .iter()
        .map(|path| path.trim())
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .collect::<Vec<_>>();

    for paths in [&mut read_only, &mut read_write] {
        paths.retain(|path| {
            let exists = path.is_dir();
            if !exists {
                tracing::warn!(
                    "Skipping sandbox folder grant for missing directory {}",
                    path.display()
                );
            }
            exists
        });
        paths.sort_unstable();
        paths.dedup();
    }
    GrantedPaths {
        read_only,
        read_write,
    }
}

/// Picks the sandbox environment for a launch, failing if sandboxing was
/// requested but couldn't be set up on this system.
pub(super) fn select_env(
    state: &Engine,
    sandboxed: bool,
) -> crate::Result<copal_sandbox::SandboxEnv> {
    if !sandboxed {
        return Ok(state.sandbox_env_noop.clone());
    }

    match &state.sandbox_env {
        Ok(env) => Ok(env.clone()),
        Err(reason) => Err(crate::ErrorKind::LauncherError(format!(
            "This instance needs to run in the sandbox, but sandboxing is unavailable on this system: {reason}"
        ))
        .into()),
    }
}

pub(super) struct CommandInput<'a> {
    pub instance_id: &'a str,
    pub directories: &'a DirectoryInfo,
    pub java: &'a JavaVersion,
    pub version_info: &'a VersionInfo,
    pub version_jar: &'a str,
    pub java_agent: PathBuf,
    pub classpath: Vec<PathBuf>,
    pub rpc_address: SocketAddr,
    pub rpc_token: Uuid,
    pub instance_path: PathBuf,
    pub jvm_args: Vec<String>,
    pub game_args: Vec<String>,
    pub granted_paths: GrantedPaths,
    pub allow_network: bool,
}

pub(super) fn prepare_command(
    session: Session,
    input: CommandInput<'_>,
    env_args: &[(String, String)],
) -> crate::Result<MinecraftCommand> {
    let jre_path = Path::new(&input.java.path)
        .parent()
        .and_then(Path::parent)
        .ok_or_else(|| {
            crate::ErrorKind::LauncherError(format!(
                "Could not determine Java runtime directory from {}",
                input.java.path
            ))
        })?
        .to_path_buf();

    let mut classpath = Vec::with_capacity(input.classpath.len() + 1);
    classpath.push(input.java_agent.clone());
    classpath.extend(input.classpath);

    let mut local_programs = LocalPrograms::default();
    let rpc_address = if session.child.is_some() {
        local_programs.allow(input.rpc_address)
    } else {
        input.rpc_address
    };
    let mut jvm_args = input.jvm_args;
    jvm_args.extend([
        format!("-Dmodrinth.internal.ipc.host={}", rpc_address.ip()),
        format!("-Dmodrinth.internal.ipc.port={}", rpc_address.port()),
    ]);

    // Theseus needs reflective access to the game's main class across modules.
    if input.java.parsed_version >= 9 {
        jvm_args.push(
            "--add-opens=java.base/java.lang.reflect=ALL-UNNAMED".to_owned(),
        );
    }
    // Theseus uses internal JDK APIs to support JEP 512 on Java 25+.
    if input.java.parsed_version >= 25 {
        jvm_args.push(
            "--add-opens=jdk.internal/jdk.internal.misc=ALL-UNNAMED".to_owned(),
        );
    }

    let mut launcher_args = Vec::with_capacity(input.game_args.len() + 1);
    launcher_args.push(input.version_info.main_class.clone().into());
    launcher_args.extend(input.game_args.into_iter().map(Into::into));

    let logging_config = input
        .version_info
        .logging
        .as_ref()
        .and_then(|logging| logging.get(&LoggingSide::Client))
        .map(|logging| match logging {
            LoggingConfiguration::Log4j2Xml { argument, file } => {
                MinecraftLoggingConfig {
                    path: input.directories.log_configs_dir().join(&file.id),
                    argument: argument.clone(),
                }
            }
        });

    let mut command = MinecraftCommand::default();
    command.sandbox_api_child = session.child;
    command.jre_path = jre_path;
    command.java_agent = Some(input.java_agent);
    command.classpath = classpath;
    command.natives_path =
        input.directories.version_natives_dir(input.version_jar);
    command.assets_path = input.directories.assets_dir();
    command.logging_config = logging_config;
    command.instance_path = input.instance_path;
    command.label = input.instance_id.to_owned().into();
    command.app_container_name = SANDBOX_NAME.into();
    command.private_dir =
        input.directories.instance_private_dir(input.instance_id);
    command.launcher_files_dir = Some(input.directories.launcher_files_dir());
    command.read_only_paths = input.granted_paths.read_only;
    command
        .shared_read_only_paths
        .push(input.directories.libraries_dir());
    command.read_write_paths = input.granted_paths.read_write;
    command.rules.internet = input.allow_network;
    command.rules.this_computer = input.allow_network;
    command.local_programs = local_programs;
    command
        .rules
        .paths
        .extend(path_rules(input.directories, input.instance_id));
    command.jvm_args = jvm_args.into_iter().map(Into::into).collect();
    command.secret_jvm_args = vec![
        format!("-Dmodrinth.internal.ipc.token={}", input.rpc_token).into(),
    ];
    command.main_class = THESEUS_MINECRAFT_LAUNCHER_MAIN_CLASS.into();
    command.main_class_args = launcher_args;
    command.extra_environment = env_args
        .iter()
        .cloned()
        .map(|(key, value)| (key.into(), value.into()))
        .collect();
    command.stdin = SandboxStdio::Null;
    command.die_with_parent = false;
    Ok(command)
}

/// What a game in the sandbox may be given of the data folder.
fn path_rules(directories: &DirectoryInfo, instance_id: &str) -> [PathRule; 7] {
    [
        // Holds, unless the data directory was moved, the host's database
        PathRule::HardBlock(directories.config_dir.clone()),
        // These are inside of the data directory, we need to downgrade the hard
        // block into a soft block so our binds are accepted
        PathRule::SoftBlock(directories.metadata_dir()),
        PathRule::SoftBlock(directories.instance_data_dir()),
        PathRule::SoftBlock(directories.synced_options_dir()),
        PathRule::SoftBlock(directories.instances_dir()),
        // Java's two folders in there
        PathRule::SoftBlock(directories.run_folder(instance_id)),
        // We might want to drag-and-drop a resourcepack from one instance to another,
        // so we unblock the other instance directories
        PathRule::UnblockRead(directories.instances_dir()),
    ]
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::access::BoxFuture;
    use crate::state::InstanceHooks;
    use crate::util::rpc::RpcServer;
    use std::sync::atomic::{AtomicBool, Ordering};

    pub(crate) const REAL_TOKEN: &str = "TheRealToken";

    /// Without internet the first time.
    #[derive(Default)]
    struct OfflineAtFirst(AtomicBool);

    impl InstanceHooks for OfflineAtFirst {
        fn minecraft_token<'a>(
            &'a self,
            _account: Uuid,
        ) -> BoxFuture<'a, crate::Result<Option<String>>> {
            let online = self.0.swap(true, Ordering::Relaxed);
            Box::pin(async move {
                anyhow::ensure!(online, "no internet");
                Ok(Some(REAL_TOKEN.to_owned()))
            })
        }
    }

    #[tokio::test]
    async fn a_game_picked_up_offline_signs_in_once_it_asks() {
        let dir = tempfile::tempdir().unwrap();
        let mut config =
            crate::state::tests::config(dir.path().to_owned()).await;
        config.hooks = Some(Arc::new(OfflineAtFirst::default()));
        let engine = Engine::new(config).await.unwrap();
        let account = Uuid::new_v4();
        LOGIN_HANDLER
            .resumed
            .lock()
            .insert(account, Arc::downgrade(&engine));
        assert_eq!(sign_in(&engine, account).await, None);

        let (token, answer) = oneshot::channel();
        LOGIN_HANDLER.login(account, token);
        assert_eq!(&*answer.await.unwrap(), REAL_TOKEN);

        let (token, answer) = oneshot::channel();
        LOGIN_HANDLER.login(Uuid::new_v4(), token);
        assert!(answer.await.is_err(), "nobody picked that one up");
    }

    /// What a launch of the instance runs, with `main_class` in its folder as Minecraft.
    pub(crate) fn command_for(
        directories: &DirectoryInfo,
        (instance_id, instance_path): (&str, PathBuf),
        (java, java_version): (PathBuf, u32),
        main_class: &str,
        rpc_server: &RpcServer,
        sandboxed: bool,
    ) -> MinecraftCommand {
        let nothing = serde_json::json!({
            "sha1": "da39a3ee5e6b4b0d3255bfef95601890afd80709",
            "size": 0,
            "totalSize": 0,
            "id": "test",
            "url": "https://example.com",
        });
        let version_info = serde_json::from_value(serde_json::json!({
            "id": "test",
            "type": "release",
            "assets": "test",
            "assetIndex": nothing,
            "downloads": {},
            "libraries": [],
            "mainClass": main_class,
            "minimumLauncherVersion": 21,
            "releaseTime": "2024-01-01T00:00:00Z",
            "time": "2024-01-01T00:00:00Z",
        }))
        .unwrap();
        let java_agent = directories.launcher_files_dir().join("theseus.jar");
        for folder in [
            directories.launcher_files_dir(),
            directories.libraries_dir(),
            directories.version_natives_dir("test"),
            directories.assets_dir(),
        ] {
            std::fs::create_dir_all(folder).unwrap();
        }
        std::fs::write(
            &java_agent,
            include_bytes!(concat!(env!("JAVA_JARS_DIR"), "/theseus.jar")),
        )
        .unwrap();
        let session =
            prepare_session(Uuid::nil(), REAL_TOKEN.to_owned(), sandboxed)
                .unwrap();
        let game_args =
            vec!["--accessToken".to_owned(), session.access_token.clone()];
        prepare_command(
            session,
            CommandInput {
                instance_id,
                directories,
                java: &JavaVersion {
                    parsed_version: java_version,
                    version: java_version.to_string(),
                    architecture: "test".to_owned(),
                    path: java.to_string_lossy().into_owned(),
                },
                version_info: &version_info,
                version_jar: "test",
                java_agent,
                classpath: vec![instance_path.clone()],
                rpc_address: rpc_server.address(),
                rpc_token: rpc_server.token(),
                instance_path,
                jvm_args: Vec::new(),
                game_args,
                granted_paths: GrantedPaths::default(),
                // Only Windows can ask a game without it to close.
                allow_network: !cfg!(windows),
            },
            &[],
        )
        .unwrap()
    }
}
