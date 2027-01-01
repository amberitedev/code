//! `ScreenshotRpcs`: every instance's screenshots and the groups they are sorted into.

use futures::{Stream, StreamExt as _, stream};
use rsfx::Never;
use rsfx::rpc::{Failure, RpcServerBuilder};

use crate::engine_handle::EngineHandle;
use crate::state::Desktop;

rsfx::import!({
    ScreenshotActionFailed, ScreenshotGroup, ScreenshotKey, ScreenshotRpcs
} from "@amberite/contracts/desktop");

use screenshot_rpcs::{
    CreateScreenshotGroup, DeleteScreenshotGroup, DeleteScreenshots,
    ExportScreenshots, MoveScreenshots, RenameScreenshotGroup,
    SaveEditedScreenshot, SetScreenshotGroup, WatchScreenshotGroups,
    WatchScreenshots,
};

/// Every handler of `ScreenshotRpcs`. Each waits for the engine to start.
pub fn handlers(
    builder: RpcServerBuilder<ScreenshotRpcs>,
    startup: EngineHandle,
) -> RpcServerBuilder<ScreenshotRpcs> {
    let ready = move || {
        let startup = startup.clone();
        async move { startup.ready().await.map_err(|error| error.description) }
    };
    builder
        .handle_stream({
            let ready = ready.clone();
            move |_: WatchScreenshots, _| {
                watch(ready(), super::watch_screenshots)
            }
        })
        .handle_stream({
            let ready = ready.clone();
            move |_: WatchScreenshotGroups, _| watch(ready(), watch_groups)
        })
        .handle({
            let ready = ready.clone();
            move |DeleteScreenshots { keys }, _| {
                let ready = ready();
                async move {
                    let desktop = ready.await.map_err(Failure::die)?;
                    super::delete_screenshots(&desktop, &keys_of(keys))
                        .await
                        .map_err(refused)
                }
            }
        })
        .handle({
            let ready = ready.clone();
            move |ExportScreenshots { keys, export_path }, _| {
                let ready = ready();
                async move {
                    let desktop = ready.await.map_err(Failure::die)?;
                    super::export_screenshots(
                        &desktop,
                        &keys_of(keys),
                        export_path.into(),
                    )
                    .await
                    .map_err(refused)
                }
            }
        })
        .handle({
            let ready = ready.clone();
            move |SaveEditedScreenshot {
                      key,
                      image,
                      replace,
                  },
                  _| {
                let ready = ready();
                async move {
                    let desktop = ready.await.map_err(Failure::die)?;
                    super::save_edited_screenshot(
                        &desktop,
                        key_of(key),
                        image.0,
                        replace,
                    )
                    .await
                    .map_err(refused)
                }
            }
        })
        .handle({
            let ready = ready.clone();
            move |MoveScreenshots {
                      keys,
                      target_instance_id,
                  },
                  _| {
                let ready = ready();
                async move {
                    let desktop = ready.await.map_err(Failure::die)?;
                    super::move_screenshots(
                        &desktop,
                        &keys_of(keys),
                        &target_instance_id,
                    )
                    .await
                    .map(drop)
                    .map_err(refused)
                }
            }
        })
        .handle({
            let ready = ready.clone();
            move |CreateScreenshotGroup {
                      name,
                      screenshot_ids,
                  },
                  _| {
                let ready = ready();
                async move {
                    let desktop = ready.await.map_err(Failure::die)?;
                    super::create_screenshot_group(
                        &desktop,
                        name,
                        screenshot_ids,
                    )
                    .await
                    .map(group)
                    .map_err(refused)
                }
            }
        })
        .handle({
            let ready = ready.clone();
            move |RenameScreenshotGroup { id, name }, _| {
                let ready = ready();
                async move {
                    let desktop = ready.await.map_err(Failure::die)?;
                    super::rename_screenshot_group(&desktop, id, name)
                        .await
                        .map(drop)
                        .map_err(refused)
                }
            }
        })
        .handle({
            let ready = ready.clone();
            move |DeleteScreenshotGroup { id }, _| {
                let ready = ready();
                async move {
                    let desktop = ready.await.map_err(Failure::die)?;
                    super::delete_screenshot_group(&desktop, id)
                        .await
                        .map_err(refused)
                }
            }
        })
        .handle(
            move |SetScreenshotGroup {
                      screenshot_ids,
                      group_id,
                  },
                  _| {
                let ready = ready();
                async move {
                    let desktop = ready.await.map_err(Failure::die)?;
                    let updates = screenshot_ids
                        .into_iter()
                        .map(|screenshot_id| {
                            super::ScreenshotGroupMembershipUpdate {
                                screenshot_id,
                                group_id: group_id.clone(),
                            }
                        })
                        .collect();
                    super::set_screenshot_group_memberships(&desktop, updates)
                        .await
                        .map_err(refused)
                }
            },
        )
}

/// The groups now, then after each change to the screenshots.
fn watch_groups(
    desktop: &Desktop,
) -> impl Stream<Item = engine::Result<Vec<ScreenshotGroup>>> + Send + use<> {
    let reader = desktop.clone();
    desktop.pool().reactive(
        [instances::changes::keys::SCREENSHOTS],
        move || {
            let desktop = reader.clone();
            async move {
                Ok(super::list_screenshot_groups(&desktop)
                    .await?
                    .into_iter()
                    .map(group)
                    .collect())
            }
        },
    )
}

/// One watch, once the engine is ready.
fn watch<T, S>(
    ready: impl Future<Output = Result<Desktop, String>> + Send + 'static,
    section: fn(&Desktop) -> S,
) -> impl Stream<Item = Result<T, Failure<Never>>> + Send + 'static
where
    T: Send + 'static,
    S: Stream<Item = engine::Result<T>> + Send + 'static,
{
    stream::once(ready).flat_map(move |desktop| match desktop {
        Ok(desktop) => section(&desktop)
            .map(|item| {
                item.map_err(|error| Failure::die(format!("{error:#}")))
            })
            .left_stream(),
        Err(reason) => {
            stream::once(async { Err(Failure::die(reason)) }).right_stream()
        }
    })
}

fn keys_of(keys: Vec<ScreenshotKey>) -> Vec<super::ScreenshotKey> {
    keys.into_iter().map(key_of).collect()
}

fn key_of(key: ScreenshotKey) -> super::ScreenshotKey {
    super::ScreenshotKey {
        instance_id: key.instance_id,
        file_name: key.file_name,
    }
}

fn group(group: super::ScreenshotGroup) -> ScreenshotGroup {
    ScreenshotGroup {
        id: group.id,
        name: group.name,
    }
}

fn refused<E: From<ScreenshotActionFailed>>(
    error: engine::Error,
) -> Failure<E> {
    Failure::Fail(
        ScreenshotActionFailed {
            reason: format!("{error:#}"),
        }
        .into(),
    )
}
