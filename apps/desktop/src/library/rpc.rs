//! `PlayingRpcs`: launching an instance and how the library shows the instances.

use engine::ErrorKind;
use engine::instance::QuickPlayType;
use engine::pack::import;
use engine::server_address::ServerAddress;
use engine::state::SyncedOption;
use futures::{Stream, StreamExt as _, stream};
use rsfx::rpc::{Failure, RpcServerBuilder};

use crate::engine_handle::EngineHandle;
use crate::state::Desktop;

rsfx::import!({
    FileNotWritten, InstallPaused, InstanceGroup, InstanceGroups, InstanceLocked,
    InvalidGroupName, LaunchFailed, LauncherFolderUnreadable,
    MinecraftAccountRequired, NoLoaderVersion, PlayingRpcs, QuickPlay, RecentWorld
} from "@amberite/contracts/playing");
rsfx::import!({ ImportLauncherType, InstanceNotFound } from "@amberite/contracts/engine");

use playing_rpcs::{
    CreateInstanceGroup, CreateShortcut, DeleteInstanceGroup, ExportModpack,
    GetDefaultLauncherPath, GetInstancePath, ListImportableInstances,
    PlayInstance, PlayInstanceError, RenameInstanceGroup,
    SetInstanceGroupMemberships, SetInstanceGroupOrder, SetInstanceHidden,
    StopSyncingServers, WatchHiddenInstances, WatchInstanceGroups,
    WatchRecentWorlds,
};

use crate::library::groups;

/// The key every change to the hidden instances invalidates.
const HIDDEN: &str = "library/hidden";

/// Every handler of `PlayingRpcs`. Each waits for the engine to start.
pub fn handlers(
    builder: RpcServerBuilder<PlayingRpcs>,
    startup: EngineHandle,
) -> RpcServerBuilder<PlayingRpcs> {
    let ready = move || {
        let startup = startup.clone();
        async move { startup.ready().await.map_err(|error| error.description) }
    };
    builder
        .handle({
            let ready = ready.clone();
            move |PlayInstance {
                      instance_id,
                      quick_play,
                  },
                  _| {
                let ready = ready();
                async move {
                    let desktop = ready.await.map_err(Failure::die)?;
                    play(&desktop, instance_id, quick_play).await
                }
            }
        })
        .handle_stream({
            let ready = ready.clone();
            move |_: WatchHiddenInstances, _| {
                stream::once(ready()).flat_map(|desktop| match desktop {
                    Ok(desktop) => watch_hidden(desktop).left_stream(),
                    Err(error) => {
                        stream::once(async { Err(Failure::die(error)) })
                            .right_stream()
                    }
                })
            }
        })
        .handle({
            let ready = ready.clone();
            move |SetInstanceHidden {
                      instance_id,
                      hidden,
                  },
                  _| {
                let ready = ready();
                async move {
                    let desktop = ready.await.map_err(Failure::die)?;
                    match crate::library::set_instance_hidden(
                        &desktop,
                        &instance_id,
                        hidden,
                    )
                    .await
                    {
                        // Signed out, nothing is hidden.
                        Err(error)
                            if engine::error_kinds(&error).any(|kind| {
                                matches!(kind, ErrorKind::NotLoggedIn)
                            }) => {}
                        result => result.map_err(die)?,
                    }
                    desktop.pool().reactivity().invalidate([HIDDEN]);
                    Ok(())
                }
            }
        })
        .handle_stream({
            let ready = ready.clone();
            move |_: WatchInstanceGroups, _| {
                stream::once(ready()).flat_map(|desktop| match desktop {
                    Ok(desktop) => watch_groups(desktop).left_stream(),
                    Err(error) => {
                        stream::once(async { Err(Failure::die(error)) })
                            .right_stream()
                    }
                })
            }
        })
        .handle({
            let ready = ready.clone();
            move |CreateInstanceGroup { name }, _| {
                let ready = ready();
                async move {
                    let desktop = ready.await.map_err(Failure::die)?;
                    let group = groups::create_group(&desktop, name)
                        .await
                        .map_err(invalid_name)?;
                    Ok(InstanceGroup {
                        id: group.id,
                        name: group.name,
                    })
                }
            }
        })
        .handle({
            let ready = ready.clone();
            move |RenameInstanceGroup { id, name }, _| {
                let ready = ready();
                async move {
                    let desktop = ready.await.map_err(Failure::die)?;
                    groups::rename_group(&desktop, id, name)
                        .await
                        .map(drop)
                        .map_err(invalid_name)
                }
            }
        })
        .handle({
            let ready = ready.clone();
            move |DeleteInstanceGroup { id }, _| {
                let ready = ready();
                async move {
                    let desktop = ready.await.map_err(Failure::die)?;
                    groups::delete_group(&desktop, id).await.map_err(die)
                }
            }
        })
        .handle({
            let ready = ready.clone();
            move |SetInstanceGroupOrder { ids }, _| {
                let ready = ready();
                async move {
                    let desktop = ready.await.map_err(Failure::die)?;
                    groups::set_group_order(&desktop, ids).await.map_err(die)
                }
            }
        })
        .handle({
            let ready = ready.clone();
            move |SetInstanceGroupMemberships { updates }, _| {
                let ready = ready();
                async move {
                    let desktop = ready.await.map_err(Failure::die)?;
                    let updates = updates
                        .into_iter()
                        .map(|update| groups::InstanceGroupMembershipUpdate {
                            instance_id: update.instance_id,
                            group_ids: update.group_ids,
                        })
                        .collect();
                    groups::set_group_memberships(&desktop, updates)
                        .await
                        .map_err(die)
                }
            }
        })
        .handle(|GetDefaultLauncherPath { launcher_type }, _| async move {
            Ok(import::get_default_launcher_path(launcher(launcher_type))
                .map(|path| path.to_string_lossy().into_owned()))
        })
        .handle(
            |ListImportableInstances {
                 launcher_type,
                 base_path,
             },
             _| async move {
                import::get_importable_instances(
                    launcher(launcher_type),
                    base_path.into(),
                )
                .await
                .map_err(|error| {
                    Failure::Fail(LauncherFolderUnreadable {
                        reason: format!("{error:#}"),
                    })
                })
            },
        )
        .handle_stream({
            let ready = ready.clone();
            move |WatchRecentWorlds { limit }, _| {
                let ready = ready();
                stream::once(ready).flat_map(move |desktop| match desktop {
                    Ok(desktop) => watch_recent_worlds(desktop, limit as usize)
                        .left_stream(),
                    Err(reason) => {
                        stream::once(async { Err(Failure::die(reason)) })
                            .right_stream()
                    }
                })
            }
        })
        .handle(
            |CreateShortcut {
                 instance_id,
                 quick_play,
                 name,
                 output_path,
             },
             _| async move {
                crate::desktop::shortcuts::create_instance_shortcut(
                    name,
                    instance_id,
                    quick_play,
                    output_path.into(),
                )
                .await
                .map(|path| path.to_string_lossy().into_owned())
                .map_err(|error| not_written(format!("{error:#}")))
            },
        )
        .handle({
            let ready = ready.clone();
            move |StopSyncingServers { instance_id }, _| {
                let ready = ready();
                async move {
                    let desktop = ready.await.map_err(Failure::die)?;
                    let found = crate::synced_options::stop_instance_option(
                        &desktop,
                        &instance_id,
                        SyncedOption::MultiplayerServers,
                    )
                    .await
                    .map_err(die)?;
                    if found {
                        Ok(())
                    } else {
                        Err(Failure::Fail(InstanceNotFound { instance_id }))
                    }
                }
            }
        })
        .handle({
            let ready = ready.clone();
            move |ExportModpack {
                      instance_id,
                      path,
                      name,
                      version_id,
                      description,
                      include,
                  },
                  _| {
                let ready = ready();
                async move {
                    let desktop = ready.await.map_err(Failure::die)?;
                    engine::instance::export_mrpack(
                        &desktop,
                        &instance_id,
                        path.into(),
                        include,
                        Vec::new(),
                        Some(version_id),
                        description,
                        Some(name),
                    )
                    .await
                    .map_err(|error| not_written(format!("{error:#}")))
                }
            }
        })
        .handle(move |GetInstancePath { instance_id }, _| {
            let ready = ready();
            async move {
                let desktop = ready.await.map_err(Failure::die)?;
                if engine::state::get_instance(&instance_id, desktop.pool())
                    .await
                    .map_err(die)?
                    .is_none()
                {
                    return Err(InstanceNotFound { instance_id }.into());
                }
                engine::instance::get_full_path(desktop.engine(), &instance_id)
                    .await
                    .map(|path| path.to_string_lossy().into_owned())
                    .map_err(die)
            }
        })
}

/// Launches the instance, naming why it could not start.
async fn play(
    desktop: &Desktop,
    instance_id: String,
    quick_play: QuickPlay,
) -> Result<(), Failure<PlayInstanceError>> {
    let Some(instance) =
        engine::state::get_instance(&instance_id, desktop.pool())
            .await
            .map_err(die)?
    else {
        return Err(Failure::Fail(InstanceNotFound { instance_id }.into()));
    };
    if instance.launch_blocked {
        return Err(Failure::Fail(InstanceLocked { instance_id }.into()));
    }
    let quick_play = match quick_play {
        QuickPlay::None {} => QuickPlayType::None,
        QuickPlay::Server { address } => {
            QuickPlayType::Server(ServerAddress::Unresolved(address))
        }
        QuickPlay::World { world } => QuickPlayType::Singleplayer(world),
    };
    crate::launch::launch(desktop, &instance_id, quick_play)
        .await
        .map(drop)
        .map_err(|error| {
            let kinds = || engine::error_kinds(&error);
            Failure::Fail(
                if kinds().any(|kind| matches!(kind, ErrorKind::NotLoggedIn)) {
                    MinecraftAccountRequired {}.into()
                } else if kinds()
                    .any(|kind| matches!(kind, ErrorKind::InstallPaused))
                {
                    InstallPaused { instance_id }.into()
                } else {
                    tracing::warn!("Could not launch {instance_id}: {error:#}");
                    let reason = format!("{error:#}");
                    if crate::accounts::error_code(&error)
                        .starts_with("minecraft_auth_")
                    {
                        crate::accounts::rpc::minecraft_sign_in_failed(&error)
                            .into()
                    } else if kinds().any(|kind| {
                        matches!(kind, ErrorKind::NoLoaderVersion { .. })
                    }) {
                        NoLoaderVersion {
                            instance_id,
                            reason,
                        }
                        .into()
                    } else {
                        LaunchFailed {
                            instance_id,
                            reason,
                        }
                        .into()
                    }
                },
            )
        })
}

/// The hidden instances now, then after each change.
fn watch_hidden<E>(
    desktop: Desktop,
) -> impl Stream<Item = Result<Vec<String>, Failure<E>>> + Send + 'static
where
    E: Send + 'static,
{
    let reader = desktop.clone();
    desktop
        .pool()
        .reactive([HIDDEN], move || {
            let desktop = reader.clone();
            async move { crate::library::get_hidden_instance_ids(&desktop).await }
        })
        .map(|ids| ids.map_err(die))
}

fn launcher(launcher: ImportLauncherType) -> import::ImportLauncherType {
    match launcher {
        ImportLauncherType::MultiMC => import::ImportLauncherType::MultiMC,
        ImportLauncherType::PrismLauncher => {
            import::ImportLauncherType::PrismLauncher
        }
        ImportLauncherType::ATLauncher => {
            import::ImportLauncherType::ATLauncher
        }
        ImportLauncherType::GDLauncher => {
            import::ImportLauncherType::GDLauncher
        }
        ImportLauncherType::Curseforge => {
            import::ImportLauncherType::Curseforge
        }
        ImportLauncherType::Unknown => import::ImportLauncherType::Unknown,
    }
}

/// The recent worlds now, then after each play or change to a world.
fn watch_recent_worlds<E>(
    desktop: Desktop,
    limit: usize,
) -> impl Stream<Item = Result<Vec<RecentWorld>, Failure<E>>> + Send + 'static
where
    E: Send + 'static,
{
    let reader = desktop.clone();
    desktop
        .pool()
        .reactive([engine::keys::RECENT_WORLDS], move || {
            let desktop = reader.clone();
            async move { recent_worlds(&desktop, limit).await }
        })
        .map(|worlds| worlds.map_err(die))
}

async fn recent_worlds(
    desktop: &Desktop,
    limit: usize,
) -> engine::Result<Vec<RecentWorld>> {
    use engine::worlds::DisplayStatus;
    let joins = crate::library::join_log::all_joins(desktop.db()).await?;
    let shown = DisplayStatus::Normal | DisplayStatus::Favorite;
    let worlds =
        engine::worlds::get_recent_worlds(desktop, limit, shown, &joins)
            .await?;
    Ok(worlds
        .into_iter()
        .map(|recent| RecentWorld {
            instance_id: recent.instance_id,
            world: engine::rpc::instance_world(recent.world),
        })
        .collect())
}

/// The groups and their members now, then after each change.
fn watch_groups<E>(
    desktop: Desktop,
) -> impl Stream<Item = Result<InstanceGroups, Failure<E>>> + Send + 'static
where
    E: Send + 'static,
{
    let reader = desktop.clone();
    desktop
        .pool()
        .reactive([groups::GROUPS_KEY], move || {
            let db = reader.db().clone();
            async move {
                let list = groups::list_groups(&db).await?;
                let memberships = groups::list_memberships(&db).await?;
                Ok(InstanceGroups {
                    groups: list
                        .into_iter()
                        .map(|group| InstanceGroup {
                            id: group.id,
                            name: group.name,
                        })
                        .collect(),
                    memberships: memberships.into_iter().collect(),
                })
            }
        })
        .map(|groups| groups.map_err(die))
}

/// A refused name answers `InvalidGroupName`; anything else is a bug.
fn invalid_name<E: From<InvalidGroupName>>(error: engine::Error) -> Failure<E> {
    let reason = engine::error_kinds(&error).find_map(|kind| match kind {
        ErrorKind::InputError(reason) => Some(reason.clone()),
        _ => None,
    });
    match reason {
        Some(reason) => Failure::Fail(InvalidGroupName { reason }.into()),
        None => die(error),
    }
}

/// Reading or writing app.db failed: a bug, not an answer.
fn die<E>(error: engine::Error) -> Failure<E> {
    Failure::die(format!("{error:#}"))
}

fn not_written<E: From<FileNotWritten>>(reason: String) -> Failure<E> {
    Failure::Fail(FileNotWritten { reason }.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Playing needs a Minecraft account, so with none it is refused before a game could start.
    #[tokio::test(flavor = "multi_thread")]
    async fn playing_without_a_minecraft_account_is_refused() {
        engine::install_crypto_provider();
        let dir = tempfile::tempdir().unwrap();
        let desktop = crate::hooks::tests::offline_engine(dir.path()).await;
        let id = crate::hooks::tests::create(&desktop).await.instance.id;

        let played = play(&desktop, id, QuickPlay::None {}).await;

        assert!(matches!(
            played,
            Err(Failure::Fail(PlayInstanceError::MinecraftAccountRequired(
                _
            )))
        ));
    }
}
