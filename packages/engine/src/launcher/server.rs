//! A server's installs: the server jar, each loader's server install, and the Java
//! command a host runs. The engine only builds the command; the host starts the process.

use std::path::PathBuf;

use anyhow::bail;
use shared::Side;

use crate::data::ModLoader;
use crate::state::InstanceInstallStage;
use crate::{Engine, ErrorKind};

/// How a host starts an installed server: `java`, the host's own JVM flags (memory, temporary
/// folder), then `args`, in `cwd`.
#[derive(Debug, Clone)]
pub struct ServerCommand {
    pub java: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
}

/// The command that starts instance `id`, an installed server. The Java is the instance's own,
/// or the managed one its Minecraft version needs, installed when missing.
pub async fn server_command(
    engine: &Engine,
    id: &str,
) -> crate::Result<ServerCommand> {
    let context =
        crate::state::instances::commands::get_instance_launch_context(
            id,
            &engine.pool,
        )
        .await?
        .ok_or_else(|| {
            ErrorKind::InputError(format!("unknown instance {id}"))
        })?;
    if engine.workflows.runs.paused(id) {
        bail!(ErrorKind::InstallPaused);
    }
    if context.instance.install_stage != InstanceInstallStage::Installed {
        bail!(ErrorKind::LauncherError(
            "instance is not installed; install it first".to_string()
        ));
    }
    let content_set = &context.applied_content_set;
    let java = super::resolve_java_for_launch(&context, engine).await?;
    let cwd = super::get_instance_full_path(
        &context.instance.path,
        &engine.directories,
    )?;
    let folders = engine.directories.game_folders();
    if content_set.loader == ModLoader::Paper {
        let build = content_set.loader_version.as_deref().ok_or(
            ErrorKind::NoLoaderVersion {
                loader: ModLoader::Paper,
            },
        )?;
        return Ok(ServerCommand {
            java: PathBuf::from(java.path),
            args: copal_install::server::paper_arguments(
                &folders,
                &content_set.game_version,
                build,
            )?,
            cwd,
        });
    }
    let (minecraft, index) =
        super::resolve_minecraft_manifest(&content_set.game_version, engine)
            .await?;
    let version = &minecraft.versions[index];
    let loader_version = super::get_loader_version_from_profile(
        engine,
        &content_set.game_version,
        content_set.loader,
        content_set.loader_version.as_deref(),
        Side::Server,
    )
    .await?;
    let loader = content_set.loader.on_launcher_meta();
    if loader.is_some() && loader_version.is_none() {
        bail!(ErrorKind::NoLoaderVersion {
            loader: content_set.loader
        });
    }
    let info = super::download::download_version_info(
        engine,
        Side::Server,
        version,
        loader_version.as_ref(),
        None,
        None,
    )
    .await?;
    let args = copal_install::server::arguments(
        &folders,
        &version.id,
        &info,
        loader,
        &java.architecture,
    )?;
    Ok(ServerCommand {
        java: PathBuf::from(java.path),
        args,
        cwd,
    })
}

/// The Java major Minecraft `game_version` runs on.
pub async fn java_major(
    engine: &Engine,
    game_version: &str,
) -> crate::Result<u32> {
    let (minecraft, index) =
        super::resolve_minecraft_manifest(game_version, engine).await?;
    let info = super::download::download_version_info(
        engine,
        Side::Server,
        &minecraft.versions[index],
        None,
        None,
        None,
    )
    .await?;
    Ok(info
        .java_version
        .as_ref()
        .map_or(8, |java| java.major_version))
}
