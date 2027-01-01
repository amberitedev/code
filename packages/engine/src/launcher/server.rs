//! A server's installs: the server jar, each loader's server install, and the Java
//! command a host runs. The engine only builds the command; the host starts the process.

use std::path::PathBuf;

use anyhow::bail;
use copal_install::download::Existing;
use shared::Side;

use crate::data::ModLoader;
use crate::games::JavaProgress;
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
    let cwd = super::get_instance_full_path(
        &context.instance.path,
        &engine.directories,
    )?;
    let folders = engine.directories.game_folders();
    let _installing = engine.content_store.runtime_cache_lock.read().await;
    let game = engine
        .games
        .find_installed(content_set, Side::Server)
        .await?;
    let info = engine.games.info(&game, Existing::Keep).await?;
    let java = engine
        .games
        .java_for(&context, info.java_major(), JavaProgress::LoadingBar)
        .await?;
    let version = &content_set.game_version;
    let args = if content_set.loader == ModLoader::Paper {
        let build = content_set.loader_version.as_deref().ok_or(
            ErrorKind::NoLoaderVersion {
                loader: ModLoader::Paper,
            },
        )?;
        copal_install::server::paper_arguments(&folders, version, build)?
    } else {
        copal_install::server::arguments(
            &folders,
            version,
            &info,
            crate::games::on_launcher_meta(content_set.loader),
            &java.architecture,
        )?
    };
    Ok(ServerCommand {
        java: PathBuf::from(java.path),
        args,
        cwd,
    })
}
