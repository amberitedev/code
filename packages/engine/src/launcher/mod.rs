//! Logic for launching Minecraft
use crate::data::ModLoader;
use crate::install::{
    InstallJavaStep, InstallPhaseDetails, InstallPhaseId, InstallProgress,
    InstallProgressReporter,
};
use crate::instance::{LaunchCredentials, QuickPlayType};
use crate::launcher::quick_play_version::{
    QuickPlayServerVersion, QuickPlayVersion,
};
use crate::server_address::{ServerAddress, parse_server_address};
use crate::state::{
    DirectoryInfo, InstanceInstallStage, InstanceLaunchContext, InstanceLink,
    JavaVersion, MemorySettings, ProcessMetadata, SandboxSettings, WindowSize,
};
use crate::util::io;
use crate::util::rpc::RpcServerBuilder;
use crate::{Engine, ErrorKind};
use anyhow::{Context, bail};
use chrono::Utc;
use copal_install::download::Existing;
use copal_install::game::Install;
use copal_install::loaders::{self, PickedLoader};
use copal_install::meta::fabriclike::Manifest;
use copal_install::processor::Steps;
use copal_install::version::ResolvedVersion;
use copal_install::{library, meta as d};
use rsfx::sql_sqlite::SqliteClient;
use serde::Deserialize;
use shared::Side;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;

mod args;
pub(crate) mod hooks;

mod sandbox;

pub mod download;
mod downloads;
pub mod quick_play_version;
pub mod server;

pub(crate) fn install_side(side: Side) -> copal_install::Side {
    match side {
        Side::Client => copal_install::Side::Client,
        Side::Server => copal_install::Side::Server,
    }
}

pub async fn get_java_version_from_launch_context(
    context: &InstanceLaunchContext,
    version_info: &ResolvedVersion,
    pool: &SqliteClient,
) -> crate::Result<Option<JavaVersion>> {
    if let Some(java) = context.launch_overrides.java_path.as_ref() {
        let java =
            crate::api::jre::check_jre(std::path::PathBuf::from(java)).await;

        if let Ok(java) = java {
            return Ok(Some(java));
        }
    }

    let key = version_info.java_major();

    let java_version = JavaVersion::get(key, pool).await?;

    Ok(java_version)
}

/// The version of `loader` that `loader_version` means for `game_version`: `latest` when it is
/// `None`.
pub async fn get_loader_version_from_profile(
    state: &crate::Engine,
    game_version: &str,
    loader: ModLoader,
    loader_version: Option<&str>,
    side: Side,
) -> crate::Result<Option<PickedLoader>> {
    // Paper is not on launcher-meta: a Paper server runs vanilla's version info.
    if loader.on_launcher_meta().is_none() {
        return Ok(None);
    }
    let wanted = loader_version.unwrap_or("latest");
    let pick = |manifest: &Manifest| {
        loaders::pick(
            manifest,
            &state.directories.game_folders(),
            game_version,
            wanted,
            install_side(side),
        )
    };
    let versions =
        crate::api::metadata::get_loader_versions(state, loader.as_meta_str())
            .await?;
    let picked = pick(&versions);
    if picked.is_some() || wanted.is_empty() {
        return Ok(picked);
    }

    // The saved list may be older than the loader version, or than the game version.
    let key = loaders::loader_manifest_metadata(loader.as_meta_str()).cache_key;
    let refreshed = crate::state::CachedEntry::get_loader_manifest(
        &key,
        Some(crate::state::CacheBehaviour::Bypass),
        &state.pool,
        &state.api_semaphore,
        &state.sessions,
    )
    .await?;
    Ok(refreshed.and_then(|refreshed| pick(&refreshed.manifest)))
}

pub(crate) async fn resolve_java_for_launch(
    context: &InstanceLaunchContext,
    state: &Engine,
) -> crate::Result<JavaVersion> {
    let _runtime_lease = state.content_store.runtime_cache_lock.read().await;
    let content_set = &context.applied_content_set;
    let (minecraft, version_index) =
        resolve_minecraft_manifest(&content_set.game_version, state).await?;
    let version = &minecraft.versions[version_index];

    let mut loader_version = get_loader_version_from_profile(
        state,
        &content_set.game_version,
        content_set.loader,
        content_set.loader_version.as_deref(),
        context.instance.kind.side(),
    )
    .await?;

    if content_set.loader != ModLoader::Vanilla && loader_version.is_none() {
        loader_version = get_loader_version_from_profile(
            state,
            &content_set.game_version,
            content_set.loader,
            Some("stable"),
            context.instance.kind.side(),
        )
        .await?;
    }

    let version_info = download::version_info(
        state,
        context.instance.kind.side(),
        version,
        loader_version.as_ref(),
        Existing::Keep,
    )
    .await?;

    let key = version_info.java_major();
    let (java_path, set_java) = if let Some(java_version) =
        get_java_version_from_launch_context(
            context,
            &version_info,
            &state.pool,
        )
        .await?
    {
        (PathBuf::from(java_version.path), false)
    } else {
        (crate::api::jre::auto_install_java(state, key).await?, true)
    };

    let java_version = crate::api::jre::check_jre(java_path).await?;

    if set_java {
        java_version.upsert(&state.pool).await?;
    }

    Ok(java_version)
}

/// Resolves the Minecraft version manifest and finds the index for the given
/// game version. If the version isn't found in the cache, forces a manifest
/// refresh to pick up newly-released versions.
pub async fn resolve_minecraft_manifest(
    game_version: &str,
    state: &Engine,
) -> crate::Result<(d::minecraft::Catalog, usize)> {
    let minecraft = crate::api::metadata::get_minecraft_versions(state).await?;

    if let Some(idx) = minecraft
        .versions
        .iter()
        .position(|it| it.id == game_version)
    {
        return Ok((minecraft, idx));
    }

    // Version not found in cache — force a manifest refresh in case it was
    // released after the cache was populated.
    let refreshed = crate::state::CachedEntry::get_minecraft_manifest(
        Some(crate::state::CacheBehaviour::Bypass),
        &state.pool,
        &state.api_semaphore,
        &state.sessions,
    )
    .await?
    .ok_or(ErrorKind::NoValueFor("minecraft versions".to_string()))?;

    let idx = refreshed
        .versions
        .iter()
        .position(|it| it.id == game_version)
        .ok_or(ErrorKind::LauncherError(format!(
            "invalid game version {game_version}"
        )))?;

    Ok((refreshed, idx))
}

fn get_instance_full_path(
    instance_path: &str,
    directories: &DirectoryInfo,
) -> crate::Result<PathBuf> {
    let instances_dir = directories.instances_dir();
    let full_path = io::canonicalize(instances_dir.join(instance_path))?;
    Ok(full_path)
}

/// Keeps installation state on the heap so callers do not inherit its size.
pub fn install_minecraft_with_reporter(
    context: &InstanceLaunchContext,
    repairing: bool,
    reporter: InstallProgressReporter,
    state: &Engine,
) -> impl Future<Output = crate::Result<()>> + Send {
    Box::pin(install_minecraft_inner(context, repairing, reporter, state))
}

async fn install_minecraft_inner(
    context: &InstanceLaunchContext,
    repairing: bool,
    reporter: InstallProgressReporter,
    state: &Engine,
) -> crate::Result<()> {
    let instance = &context.instance;
    let _runtime_lease = state.content_store.runtime_cache_lock.read().await;
    let previous_install_stage = instance.install_stage;

    crate::state::instances::commands::set_instance_install_stage(
        &instance.id,
        InstanceInstallStage::MinecraftInstalling,
        &state.pool,
    )
    .await?;
    crate::changes::instance(&state.pool, &instance.id);

    let result =
        Box::pin(install_files(context, repairing, &reporter, state)).await;

    if result.is_err() {
        if let Err(error) =
            crate::state::instances::commands::set_instance_install_stage(
                &instance.id,
                previous_install_stage,
                &state.pool,
            )
            .await
        {
            tracing::error!(
                "Failed to restore install stage for instance {}: {error}",
                instance.id
            );
        } else {
            crate::changes::instance(&state.pool, &instance.id);
        }
    }

    result
}

async fn install_files(
    context: &InstanceLaunchContext,
    repairing: bool,
    reporter: &InstallProgressReporter,
    state: &Engine,
) -> crate::Result<()> {
    let instance = &context.instance;
    let content_set = &context.applied_content_set;
    let side = instance.kind.side();
    let existing = if repairing {
        Existing::Replace
    } else {
        Existing::Keep
    };
    let details = InstallPhaseDetails::Minecraft {
        game_version: content_set.game_version.clone(),
        loader: content_set.loader,
    };
    let instance_path =
        get_instance_full_path(&instance.path, &state.directories)?;

    reporter.show(InstallPhaseId::ResolvingMinecraft, None, details.clone());
    let (minecraft, version_index) =
        resolve_minecraft_manifest(&content_set.game_version, state).await?;
    let version = &minecraft.versions[version_index];

    if content_set.loader != ModLoader::Vanilla {
        reporter.show(InstallPhaseId::ResolvingLoader, None, details.clone());
    }
    let mut loader_version = get_loader_version_from_profile(
        state,
        &content_set.game_version,
        content_set.loader,
        content_set.loader_version.as_deref(),
        side,
    )
    .await?;
    // If no loader version is selected, try to select the stable version!
    if content_set.loader.on_launcher_meta().is_some()
        && loader_version.is_none()
    {
        loader_version = get_loader_version_from_profile(
            state,
            &content_set.game_version,
            content_set.loader,
            Some("stable"),
            side,
        )
        .await?;
        crate::state::instances::commands::set_applied_content_set_loader_version(
            &instance.id,
            loader_version.as_ref().map(|loader| loader.id.as_str()),
            &state.pool,
        )
        .await?;
    }

    let version_info = download::version_info(
        state,
        side,
        version,
        loader_version.as_ref(),
        existing,
    )
    .await?;
    let java = install_java(context, &version_info, reporter, state).await?;

    reporter.show(InstallPhaseId::DownloadingMinecraft, None, details.clone());
    let folders = state.directories.game_folders();
    Box::pin(download::download_minecraft(
        state,
        side,
        Install {
            folders: &folders,
            version: &version_info,
            java_arch: &java.architecture,
            minecraft_updated: minecraft.is_since(version_index, "22w16a"),
            existing,
        },
        &version.id,
        reporter,
        &details,
    ))
    .await?;
    if side == Side::Server && content_set.loader == ModLoader::Paper {
        let build = copal_install::paper::install(
            state,
            &folders,
            &version.id,
            content_set
                .loader_version
                .as_deref()
                .filter(|build| !matches!(*build, "latest" | "stable")),
            existing,
        )
        .await?;
        crate::state::instances::commands::set_applied_content_set_loader_version(
            &instance.id,
            Some(build.as_str()),
            &state.pool,
        )
        .await?;
    }

    Steps {
        folders: &folders,
        version: &version_info,
        game_version: &version.id,
        side: install_side(side),
        instance: &instance_path,
        java: Path::new(&java.path),
        java_arch: &java.architecture,
    }
    .run(&|done, total| {
        reporter.show(
            InstallPhaseId::RunningLoaderProcessors,
            Some(InstallProgress {
                current: done as u64,
                total: total as u64,
                secondary: None,
            }),
            details.clone(),
        );
    })
    .await?;

    let protocol_version = read_protocol_version_from_jar(match side {
        Side::Client => folders.client_jar(&version_info.id),
        Side::Server => folders.server_jar(&version.id),
    })
    .await?;
    crate::state::instances::commands::set_applied_content_set_protocol_version(
        &instance.id,
        protocol_version,
        &state.pool,
    )
    .await
}

/// The Java `version_info` runs on: the instance's own, or the managed one, installed when missing.
async fn install_java(
    context: &InstanceLaunchContext,
    version_info: &ResolvedVersion,
    reporter: &InstallProgressReporter,
    state: &Engine,
) -> crate::Result<JavaVersion> {
    let key = version_info.java_major();
    let show = |current: u64, step: InstallJavaStep| {
        reporter.show(
            InstallPhaseId::PreparingJava,
            Some(InstallProgress {
                current,
                total: 4,
                secondary: None,
            }),
            InstallPhaseDetails::Java {
                major_version: key,
                step,
            },
        );
    };
    show(0, InstallJavaStep::Resolving);
    let known = get_java_version_from_launch_context(
        context,
        version_info,
        &state.pool,
    )
    .await?;
    let is_known = known.is_some();
    let path = match known {
        Some(java) => PathBuf::from(java.path),
        None => {
            crate::api::jre::auto_install_java_with_reporter(
                state,
                key,
                reporter.clone(),
            )
            .await?
        }
    };
    show(4, InstallJavaStep::Validating);
    let java = crate::api::jre::check_jre(path).await?;
    if !is_known {
        java.upsert(&state.pool).await?;
    }
    Ok(java)
}

pub async fn install_minecraft_for_instance_id_with_reporter(
    instance_id: &str,
    repairing: bool,
    reporter: InstallProgressReporter,
    state: &Engine,
) -> crate::Result<()> {
    let context =
        crate::state::instances::commands::get_instance_launch_context(
            instance_id,
            &state.pool,
        )
        .await?
        .context(format!(
            "tried to install a nonexistent or unloaded instance {instance_id}"
        ))?;

    install_minecraft_with_reporter(&context, repairing, reporter, state).await
}

pub(crate) async fn refresh_installed_version_info(
    state: &Engine,
) -> crate::Result<()> {
    let catalog = crate::state::CachedEntry::get_minecraft_manifest(
        Some(crate::state::CacheBehaviour::MustRevalidate),
        &state.pool,
        &state.api_semaphore,
        &state.sessions,
    )
    .await?
    .ok_or_else(|| ErrorKind::NoValueFor("minecraft versions".to_string()))?;

    let mut refreshed = std::collections::HashSet::new();
    for metadata in
        crate::state::instances::commands::list_instances(&state.pool).await?
    {
        if metadata.instance.install_stage != InstanceInstallStage::Installed {
            continue;
        }
        let content_set = metadata.applied_content_set;
        let Some(version) = catalog
            .versions
            .iter()
            .find(|it| it.id == content_set.game_version.as_str())
        else {
            continue;
        };
        let side = metadata.instance.kind.side();
        let Ok(loader) = get_loader_version_from_profile(
            state,
            &content_set.game_version,
            content_set.loader,
            content_set.loader_version.as_deref(),
            side,
        )
        .await
        else {
            continue;
        };
        let version_id = loader.as_ref().map_or(version.id.to_string(), |it| {
            format!("{}-{}", version.id, it.id)
        });
        if !refreshed.insert(state.directories.version_info_file(
            &version_id,
            loader.is_some(),
            side,
        )) {
            continue;
        }
        if let Err(error) = download::version_info(
            state,
            side,
            version,
            loader.as_ref(),
            Existing::Replace,
        )
        .await
        {
            tracing::warn!(
                "Failed to refresh version info for {}: {error:#}",
                version.id
            );
        }
    }

    Ok(())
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

    if instance.install_stage == InstanceInstallStage::PackInstalling
        || instance.install_stage == InstanceInstallStage::MinecraftInstalling
    {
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

    let (minecraft, version_index) =
        resolve_minecraft_manifest(&content_set.game_version, state)
            .await
            .context("resolving Minecraft version")?;
    let version = &minecraft.versions[version_index];
    let minecraft_updated = minecraft.is_since(version_index, "22w16a");

    let loader_version = get_loader_version_from_profile(
        state,
        &content_set.game_version,
        content_set.loader,
        content_set.loader_version.as_deref(),
        instance.kind.side(),
    )
    .await
    .context("resolving loader version")?;

    if content_set.loader != ModLoader::Vanilla && loader_version.is_none() {
        bail!(ErrorKind::NoLoaderVersion {
            loader: content_set.loader,
        });
    }

    let version_jar = loader_version
        .as_ref()
        .map_or(version.id.to_string(), |it| {
            format!("{}-{}", version.id, it.id)
        });

    let mut version_info = download::version_info(
        state,
        instance.kind.side(),
        version,
        loader_version.as_ref(),
        Existing::Keep,
    )
    .await
    .context("loading version info")?;
    if version_info.logging.is_none()
        && minecraft.is_since(version_index, "13w39a")
    {
        version_info = download::version_info(
            state,
            instance.kind.side(),
            version,
            loader_version.as_ref(),
            Existing::Replace,
        )
        .await
        .context("reloading version info with logging config")?;
    }

    let java_version = get_java_version_from_launch_context(
        context,
        &version_info,
        &state.pool,
    )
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
        .log_config(state.as_ref())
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
        QuickPlayVersion::find_version(version_index, &minecraft.versions);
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
        .content
        .sync_content_files(&instance.id)
        .await
        .context("syncing instance content files")?;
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
