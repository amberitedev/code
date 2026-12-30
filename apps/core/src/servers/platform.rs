//! What a server runs: its engine instance's loader and Minecraft version. A server is an engine
//! instance with the server's id, made and removed with it (`api::servers`).

use std::{path::Path, sync::Arc};

use engine::{
    Engine,
    install::Unfinished,
    state::{
        AppliedContentSetPatch, EditInstance, InstanceInstallStage,
        InstanceKind, InstanceLink, ModLoader, ServerConfig,
    },
};
use serde::{Deserialize, Serialize};

use super::{Phase, ServerError, Servers};
use crate::util::{if_present, write_json};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Platform {
    pub loader: ModLoader,
    pub game_version: String,
    pub loader_version: Option<String>,
}

/// `None` until something is installed: a new server's instance has no Minecraft version.
pub async fn platform(
    engine: &Engine,
    id: &str,
) -> engine::Result<Option<Platform>> {
    let Some(instance) = engine::instance::get(engine, id).await? else {
        return Ok(None);
    };
    let set = instance.applied_content_set;
    Ok((!set.game_version.is_empty()).then_some(Platform {
        loader: set.loader,
        game_version: set.game_version,
        loader_version: set.loader_version,
    }))
}

/// The engine instance of a new server on `port`, with nothing installed.
pub async fn create(
    engine: &Engine,
    id: &str,
    name: &str,
    port: u16,
) -> engine::Result<()> {
    engine::instance::create(
        engine,
        InstanceKind::Server(ServerConfig::new(port)),
        name.to_owned(),
        String::new(),
        ModLoader::Vanilla,
        None,
        None,
        None,
        InstanceLink::Unmanaged,
        Some(id.to_owned()),
        Some(id.to_owned()),
    )
    .await
    .map(drop)
}

/// Install `platform` on a held server with an install of its instance, and wait for it: the
/// server follows no pack from now on. An install that fails or is cancelled leaves the server on
/// what it ran before, also when Core stopped during it (see [`take_up`]).
pub async fn install(
    servers: &Servers,
    id: &str,
    platform: &Platform,
) -> engine::Result<()> {
    let engine = &servers.engine;
    let instance =
        engine::instance::get(engine, id).await?.ok_or_else(|| {
            engine::ErrorKind::InputError(format!("unknown instance {id}"))
        })?;
    let set = instance.applied_content_set;
    let before = Before {
        platform: Platform {
            loader: set.loader,
            game_version: set.game_version,
            loader_version: set.loader_version,
        },
        link: instance.link,
        install_stage: instance.instance.install_stage,
    };
    let record = servers.paths.platform_before(id);
    std::fs::create_dir_all(servers.paths.run(id))?;
    write_json(&record, &before)?;
    let pointed = point_at(
        engine,
        id,
        platform,
        InstanceLink::Unmanaged,
        InstanceInstallStage::NotInstalled,
    )
    .await;
    let installed = async {
        pointed?;
        let execution_id =
            engine::install::install_existing_instance(engine, id, false)
                .await?;
        settle(engine, &execution_id).await.map_err(|error| {
            engine::ErrorKind::LauncherError(error.to_string()).into()
        })
    }
    .await;
    end(engine, id, before, &record, installed.is_ok()).await;
    installed
}

/// What a server ran before the version it is changing to, kept in a file until the change ends.
#[derive(Serialize, Deserialize)]
struct Before {
    platform: Platform,
    link: InstanceLink,
    install_stage: InstanceInstallStage,
}

/// Takes up the version changes a Core that stopped left part-way: the engine runs their installs
/// on by itself, so each only needs following to its end.
pub async fn take_up(servers: Arc<Servers>) {
    let ids = match super::server_rows::ids(&servers.db).await {
        Ok(ids) => ids,
        Err(error) => {
            tracing::warn!(%error, "could not look for version changes left part-way");
            return;
        }
    };
    futures::future::join_all(ids.iter().map(|id| take_up_one(&servers, id)))
        .await;
}

async fn take_up_one(servers: &Arc<Servers>, id: &str) {
    let engine = &servers.engine;
    let record = servers.paths.platform_before(id);
    let before = match std::fs::read(&record)
        .and_then(|json| Ok(serde_json::from_slice::<Before>(&json)?))
    {
        Ok(before) => before,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
        Err(error) => {
            tracing::warn!(server = %id, %error, "could not read what the server ran");
            return;
        }
    };
    // As the change held it, so nothing starts before the old version is back.
    let _hold = loop {
        match servers.hold(id) {
            Err(ServerError::Installing) => {
                servers
                    .until(|servers| {
                        servers.phase(id) != Some(Phase::Installing)
                    })
                    .await;
            }
            held => break held,
        }
    };
    let installed = match engine::install::installing_minecraft(engine, id) {
        Some(execution_id) => settle(engine, &execution_id).await.is_ok(),
        // It ended just as Core stopped, or never started.
        None => matches!(
            engine::instance::get(engine, id).await,
            Ok(Some(instance)) if instance.instance.install_stage
                == InstanceInstallStage::Installed
        ),
    };
    end(engine, id, before, &record, installed).await;
}

/// Waits for a version change's install. One that failed is cancelled: left waiting, it would
/// refuse the server's start and its next install, and a retry would install what the server no
/// longer runs.
async fn settle(engine: &Engine, execution_id: &str) -> Result<(), Unfinished> {
    let settled = engine::install::settled(engine, execution_id).await;
    if let Err(Unfinished::Failed(_)) = settled {
        engine::install::cancel(engine, execution_id).await;
    }
    settled
}

/// Ends a version change: puts back what the server ran unless the new version `installed`. A
/// `record` it could not put back stays for the next Core to try.
async fn end(
    engine: &Engine,
    id: &str,
    before: Before,
    record: &Path,
    installed: bool,
) {
    if !installed {
        let Before {
            platform,
            link,
            install_stage,
        } = before;
        if let Err(error) =
            point_at(engine, id, &platform, link, install_stage).await
        {
            tracing::warn!(server = %id, %error, "could not restore what the server ran");
            return;
        }
    }
    if let Err(error) = if_present(std::fs::remove_file(record)) {
        tracing::warn!(server = %id, %error, "could not remove the record of a version change");
    }
}

async fn point_at(
    engine: &Engine,
    id: &str,
    platform: &Platform,
    link: InstanceLink,
    install_stage: InstanceInstallStage,
) -> engine::Result<()> {
    engine
        .instances
        .edit(
            id,
            EditInstance {
                install_stage: Some(install_stage),
                link: Some(link),
                content_set_patch: Some(AppliedContentSetPatch {
                    game_version: Some(platform.game_version.clone()),
                    loader: Some(platform.loader),
                    loader_version: Some(platform.loader_version.clone()),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )
        .await
        .map(drop)
}

/// Record `platform` as installed without installing it.
#[cfg(test)]
pub async fn set(
    engine: &Engine,
    id: &str,
    platform: &Platform,
) -> engine::Result<()> {
    point_at(
        engine,
        id,
        platform,
        InstanceLink::Unmanaged,
        InstanceInstallStage::Installed,
    )
    .await
}
