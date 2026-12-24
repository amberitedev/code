//! What a server runs: its engine instance's loader and Minecraft version. A server is an engine
//! instance with the server's id, made and removed with it (`api::servers`).

use std::sync::Arc;

use engine::{
    Engine,
    install::Unfinished,
    state::{
        AppliedContentSetPatch, EditInstance, InstanceInstallStage,
        InstanceLink, ModLoader,
    },
};

#[derive(Debug, Clone, PartialEq, Eq)]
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

/// The engine instance of a new server, with nothing installed.
pub async fn create(
    engine: &Engine,
    id: &str,
    name: &str,
) -> engine::Result<()> {
    engine::instance::create(
        engine,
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
/// server follows no pack from now on. A failed install leaves the server on what it ran before.
/// One that Core stopped during and that is cancelled later leaves it not installed, so it cannot
/// open its world with a version it did not choose.
pub async fn install(
    engine: &Arc<Engine>,
    id: &str,
    platform: &Platform,
) -> engine::Result<()> {
    let before = engine::instance::get(engine, id).await?.ok_or_else(|| {
        engine::ErrorKind::InputError(format!("unknown instance {id}"))
    })?;
    point_at(
        engine,
        id,
        platform,
        InstanceLink::Unmanaged,
        InstanceInstallStage::NotInstalled,
    )
    .await?;
    let installed = async {
        let execution_id =
            engine::install::install_existing_instance(engine, id, false)
                .await?;
        let settled = engine::install::settled(engine, &execution_id).await;
        // Left waiting, it would refuse the server's start and its next install, and a retry
        // would install what the server no longer runs.
        if let Err(Unfinished::Failed(_)) = settled {
            engine::install::cancel(engine, &execution_id).await;
        }
        settled.map_err(|error| {
            engine::ErrorKind::LauncherError(error.to_string()).into()
        })
    }
    .await;
    if installed.is_err() {
        let set = before.applied_content_set;
        let restored = Platform {
            loader: set.loader,
            game_version: set.game_version,
            loader_version: set.loader_version,
        };
        let stage = before.instance.install_stage;
        if let Err(error) =
            point_at(engine, id, &restored, before.link, stage).await
        {
            tracing::warn!(server = %id, %error, "could not restore what the server ran");
        }
    }
    installed
}

async fn point_at(
    engine: &Engine,
    id: &str,
    platform: &Platform,
    link: InstanceLink,
    install_stage: InstanceInstallStage,
) -> engine::Result<()> {
    engine::instance::edit(
        engine,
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
