//! Logic for launching Minecraft
use crate::instance::{LaunchCredentials, QuickPlayType};
use crate::launcher::quick_play_version::{
    QuickPlayServerVersion, QuickPlayVersion,
};
use crate::server_address::{ServerAddress, parse_server_address};
use crate::state::{
    DirectoryInfo, InstanceInstallStage, InstanceLaunchContext, InstanceLink,
    MemorySettings, ProcessMetadata, SandboxSettings, WindowSize,
};
use crate::util::io;
use crate::util::rpc::RpcServerBuilder;
use crate::{Engine, ErrorKind};
use anyhow::{Context, bail};
use chrono::Utc;
use copal_install::download::Existing;
use copal_install::game::Install;
use copal_install::{library, meta as d};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::sync::Arc;

mod args;
pub(crate) mod hooks;
#[cfg(windows)]
pub(crate) mod repair;

mod sandbox;
pub(crate) use sandbox::SANDBOX_NAME;

pub mod quick_play_version;
pub mod server;

fn get_instance_full_path(
    instance_path: &str,
    directories: &DirectoryInfo,
) -> crate::Result<PathBuf> {
    let instances_dir = directories.instances_dir();
    let full_path = io::canonicalize(instances_dir.join(instance_path))?;
    Ok(full_path)
}

pub async fn read_protocol_version_from_jar(
    path: PathBuf,
) -> crate::Result<Option<u32>> {
    Ok(read_game_version_metadata_from_jar(&path)
        .await?
        .and_then(|data| data.protocol_version))
}

#[derive(Deserialize, Debug)]
pub struct GameVersionMetadata {
    pub(crate) protocol_version: Option<u32>,
    pub world_version: Option<u32>,
}

/// Reads the game's embedded metadata, available from snapshot 18w47b onward.
pub async fn read_game_version_metadata_from_jar(
    path: &Path,
) -> crate::Result<Option<GameVersionMetadata>> {
    let path = path.to_path_buf();
    tokio::task::spawn_blocking(move || -> crate::Result<_> {
        use std::io::{BufReader, Read};

        let mut zip =
            zip::ZipArchive::new(BufReader::new(std::fs::File::open(path)?))?;
        let mut selected = None;
        for index in 0..zip.len() {
            if zip
                .by_index_raw(index)?
                .name()
                .is_ok_and(|name| name == "version.json")
            {
                selected = Some(index);
                break;
            }
        }
        let Some(index) = selected else {
            return Ok(None);
        };
        let mut data = Vec::new();
        zip.by_index(index)?.read_to_end(&mut data)?;
        Ok(Some(serde_json::from_slice(&data)?))
    })
    .await?
}

fn link_project_and_version(
    link: &InstanceLink,
) -> (Option<&String>, Option<&String>) {
    match link {
        InstanceLink::ModrinthModpack {
            project_id,
            version_id,
        } => (Some(project_id), Some(version_id)),
        InstanceLink::ServerProject { project_id } => (Some(project_id), None),
        InstanceLink::ServerProjectModpack {
            server_project_id,
            content_version_id,
            ..
        } => (Some(server_project_id), Some(content_version_id)),
        InstanceLink::ImportedModpack {
            project_id,
            version_id,
            ..
        } => (project_id.as_ref(), version_id.as_ref()),
        InstanceLink::Unmanaged
        | InstanceLink::ModrinthHosting { .. }
        | InstanceLink::SharedInstance { .. } => (None, None),
    }
}

#[tracing::instrument(skip_all)]
#[allow(clippy::too_many_arguments)]
pub async fn launch_minecraft(
    java_args: &[String],
    env_args: &[(String, String)],
    wrapper: &Option<String>,
    sandbox_settings: &SandboxSettings,
    memory: &MemorySettings,
    resolution: &WindowSize,
    credentials: &LaunchCredentials,
    post_exit_hook: Option<String>,
    context: &InstanceLaunchContext,
    mut quick_play_type: QuickPlayType,
    before_spawn: impl AsyncFnOnce() -> crate::Result<()>,
    state: &Arc<Engine>,
) -> crate::Result<ProcessMetadata> {
    let instance = &context.instance;
    let content_set = &context.applied_content_set;

    if instance.install_stage.is_installing() {
        bail!(ErrorKind::LauncherError(
            "instance is still installing".to_string()
        ));
    }

    if instance.install_stage != InstanceInstallStage::Installed {
        bail!(ErrorKind::LauncherError(
            "instance is not installed; install it first".to_string()
        ));
    }

    let mut runtime_lease = state.content_store.runtime_cache_lock.read().await;

    let directories = state.directories.resolved();
    let instance_path = get_instance_full_path(&instance.path, &directories)
        .context("resolving instance path")?;
    let assets_path = directories.assets_dir();

    let game = state
        .games
        .find_installed(content_set, instance.kind.side())
        .await
        .context("resolving Minecraft and its loader")?;
    let version = game.version();
    let minecraft_updated = game.is_since("22w16a");

    let mut version_info = state
        .games
        .info(&game, Existing::Keep)
        .await
        .context("loading version info")?;
    if version_info.logging.is_none() && game.is_since("13w39a") {
        version_info = state
            .games
            .info(&game, Existing::Replace)
            .await
            .context("reloading version info with logging config")?;
    }
    let version_jar = version_info.id.to_string();

    let java_version = state
        .games
        .known_java(context, version_info.java_major())
        .await?
        .ok_or(ErrorKind::LauncherError(
            "missing correct java installation".to_string(),
        ))?;

    // Test jre version
    let java_version =
        crate::api::jre::check_jre(java_version.path.clone().into())
            .await
            .context(format!("checking Java at {}", java_version.path))?;

    let client_path = directories
        .version_dir(&version_jar)
        .join(format!("{version_jar}.jar"));

    let args = version_info.arguments.clone().unwrap_or_default();
    let wrapper = wrapper
        .as_deref()
        .map(|hook| {
            shlex::split(hook)
                .filter(|parts| !parts.is_empty())
                .ok_or_else(|| {
                    ErrorKind::LauncherError(format!(
                        "invalid wrapper command {hook}"
                    ))
                })
        })
        .transpose()?;

    let env_args = Vec::from(env_args);

    // Check if instance has a running process, and reject running the command if it does
    if state.process_manager.is_running(&instance.id).await? {
        bail!(ErrorKind::LauncherError(format!(
            "instance {} is already running",
            instance.id
        )));
    }

    let folders = state.directories.game_folders();
    let installed = Install {
        folders: &folders,
        version: &version_info,
        java_arch: &java_version.architecture,
        minecraft_updated,
        existing: Existing::Keep,
    };
    installed
        .log_config(&state.games.downloads)
        .await
        .context("downloading log config")?;
    if let Some(path) = installed.missing_file()? {
        tracing::info!(instance_id = %instance.id, path = %path.display(), "Restoring missing Minecraft runtime files before launch");
        drop(runtime_lease);
        let execution_id = crate::install::install_existing_instance(
            state,
            &instance.id,
            false,
        )
        .await
        .context("starting repair install")?;
        crate::install::settled(state, &execution_id)
            .await
            .map_err(|error| {
                ErrorKind::LauncherError(format!(
                    "repairing missing runtime files: {error}"
                ))
            })?;
        runtime_lease = state.content_store.runtime_cache_lock.read().await;
    }
    let _runtime_lease = runtime_lease;

    let natives_dir = directories.version_natives_dir(&version_jar);
    if !natives_dir.exists() {
        io::create_dir_all(&natives_dir).await?;
    }

    io::create_dir_all(instance_path.join("mods")).await?;

    let quick_play_version =
        QuickPlayVersion::find_version(game.index, &game.catalog.versions);
    tracing::debug!(
        "Found QuickPlayVersion for {}: {quick_play_version:?}",
        content_set.game_version
    );
    if let QuickPlayType::Server(address) = &mut quick_play_type
        && quick_play_version.server >= QuickPlayServerVersion::BuiltinLegacy
    {
        // Record the join for the original server address now, so recent worlds
        // match it without DNS/SRV resolution.
        let original = match address {
            ServerAddress::Unresolved(address) => parse_server_address(address)
                .ok()
                .map(|(h, p)| (h.to_owned(), p)),
            ServerAddress::Resolved {
                original_host,
                original_port,
                ..
            } => Some((original_host.clone(), *original_port)),
        };
        if let Some((host, port)) = original {
            state
                .worlds
                .record_join(
                    &instance.id,
                    crate::state::ServerJoin {
                        host,
                        port,
                        time: Utc::now(),
                    },
                )
                .await;
        }

        address.resolve().await?;
    }

    let launcher_files_dir = directories.launcher_files_dir();
    let main_class_path = tokio::task::spawn_blocking(move || {
        copal_sandbox::minecraft::create_launcher_jar(
            &launcher_files_dir,
            "theseus",
            include_bytes!(concat!(env!("JAVA_JARS_DIR"), "/theseus.jar")),
        )
    })
    .await?
    .map_err(|error| {
        crate::ErrorKind::LauncherError(format!(
            "Could not create launcher JAR: {error:#}"
        ))
    })?;

    let rpc_server = RpcServerBuilder::new().launch().await?;

    let libraries_dir = directories.libraries_dir();
    let mut classpath = vec![client_path];
    classpath.extend(library::class_paths(
        &libraries_dir,
        version_info.libraries.as_slice(),
        &java_version.architecture,
        minecraft_updated,
    )?);
    let jvm_args = args::get_jvm_arguments(
        args.get(&d::minecraft::ArgumentType::Jvm)
            .map(|x| x.as_slice()),
        &natives_dir,
        &libraries_dir,
        &version_jar,
        *memory,
        Vec::from(java_args),
        &java_version.architecture,
        java_version.parsed_version,
        &quick_play_type,
        quick_play_version,
    )?;

    before_spawn().await?;

    state
        .content_files
        .sync_content_files(&instance.id)
        .await
        .context("syncing instance content files")?;
    // Before the locks, as it can wait for a person.
    if sandbox_settings.allow_network
        && wrapper.is_none()
        && sandbox::should_sandbox(
            sandbox_settings,
            &content_set.id,
            &state.pool,
        )
        .await?
    {
        state.hooks().before_sandboxed_launch(state).await;
    }
    state.instance_locks.content(&instance.id, async {
        let current =
			crate::state::instances::adapters::sqlite::instance_rows::get_instance_by_id(
				&instance.id, &state.pool,
			)
			.await?
			.ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
        if current.install_stage != InstanceInstallStage::Installed {
            bail!(ErrorKind::LauncherError(
				"instance is not ready to launch; finish or recover its installation first".to_string(),
			));
        }
        state.content_store.with_files(async {
        let _store_lease = state.content_store.lease().await;
        #[cfg(windows)]
        repair::undo_unfinished(&state.directories).await?;
        state
            .content_store
            .recover(Some(&instance.id))
            .await
            .context("recovering interrupted content changes")?;
        if state.process_manager.is_running(&instance.id).await? {
            bail!(ErrorKind::LauncherError(format!(
                "instance {} is already running",
                instance.id
            )));
        }

        let sandboxed = sandbox::should_sandbox(
            sandbox_settings,
            current
                .applied_content_set_id
                .as_deref()
                .unwrap_or(&content_set.id),
            &state.pool,
        )
        .await?;
        if sandboxed && wrapper.is_some() {
            bail!(ErrorKind::LauncherError(
				"Custom wrapper hooks are not supported for sandboxed launches. Remove the wrapper or turn off sandboxing for this instance."
					.to_owned()
			));
        }
        let sandbox_env = sandbox::select_env(state, sandboxed)?;
        tracing::info!(instance_id = %instance.id, sandboxed, "Resolved sandbox for launch");

        let sandbox_session = sandbox::prepare_session(
            credentials.uuid,
            credentials.access_token.clone(),
            sandboxed,
        )?;

        let game_args = args::get_minecraft_arguments(
            args.get(&d::minecraft::ArgumentType::Game)
                .map(|x| x.as_slice()),
            version_info.minecraft_arguments.as_deref(),
            &sandbox_session.access_token,
            &credentials.username,
            credentials.uuid,
            &version.id,
            &version_info.asset_index.id,
            &instance_path,
            &assets_path,
            &version.ty,
            *resolution,
            &java_version.architecture,
            &quick_play_type,
            quick_play_version,
        )?;

        let command = sandbox::prepare_command(
            sandbox_session,
            sandbox::CommandInput {
                instance_id: &instance.id,
                directories: &directories,
                java: &java_version,
                version_info: &version_info,
                version_jar: &version_jar,
                java_agent: main_class_path,
                classpath,
                rpc_address: rpc_server.address(),
                rpc_token: rpc_server.token(),
                instance_path: instance_path.clone(),
                jvm_args,
                game_args,
                granted_paths: if sandboxed {
                    sandbox::granted_paths(sandbox_settings)
                } else {
                    sandbox::GrantedPaths::default()
                },
                allow_network: !sandboxed || sandbox_settings.allow_network,
            },
            &env_args,
        )?;

        crate::state::instances::commands::set_instance_last_played(
            &instance.id,
            Utc::now(),
            &state.pool,
        )
        .await?;

        // Kept and sent after the next game when it fails. It can take seconds, which nothing waits for.
        let submit_play_time = {
            let state = Arc::clone(state);
            let instance_id = instance.id.clone();
            async move {
                if let Err(error) =
                    crate::api::instance::try_update_playtime_by_instance_id(
                        &state,
                        &instance_id,
                    )
                    .await
                {
                    tracing::warn!(
                        "Failed to update playtime for instance {instance_id}: {error}"
                    );
                }
            }
        };

        // Create Minecraft child by inserting it into the state
        // This also spawns the process and prepares the subsequent processes
        state
            .process_manager
            .insert_new_process(
                &instance.id,
                &instance.path,
                &instance.name,
                &sandbox_env,
                command,
                wrapper,
                post_exit_hook,
                env_args,
                version_info.logging.is_some(),
                rpc_server,
                submit_play_time,
                async |process: &ProcessMetadata, rpc_server| {
                    let process_start_time = process.start_time.to_rfc3339();
                    let instance_created_time = instance.created.to_rfc3339();
                    let instance_modified_time = instance.modified.to_rfc3339();
                    let (link_project_id, link_version_id) =
                        link_project_and_version(&context.link);
                    let system_properties = [
                        ("modrinth.process.startTime", Some(&process_start_time)),
                        ("modrinth.profile.created", Some(&instance_created_time)),
                        ("modrinth.profile.icon", instance.icon_path.as_ref()),
                        ("modrinth.profile.link.project", link_project_id),
                        ("modrinth.profile.link.version", link_version_id),
                        (
                            "modrinth.profile.modified",
                            Some(&instance_modified_time),
                        ),
                        ("modrinth.profile.name", Some(&instance.name)),
                    ];
                    for (key, value) in system_properties {
                        let Some(value) = value else {
                            continue;
                        };
                        rpc_server
                            .call_method_2::<()>("set_system_property", key, value)
                            .await?;
                    }
                    rpc_server.call_method::<()>("launch").await?;
                    Ok(())
                },
            )
            .await
})
.await
    })
    .await
}
