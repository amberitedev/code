use std::future::{Future, ready};

use futures::{Stream, StreamExt, stream};
use rsfx::import;
use rsfx::rpc::{RpcContext, RpcServerBuilder};
use tokio::sync::broadcast::error::RecvError;

use super::{EngineError, EngineRpcs, Handlers, Lagged, streams};
use crate::access::Caller;
use crate::event::{
    Event, EventSink, InstancePayload, InstancePayloadType, LoadingBarType,
    ProcessPayload, ProcessPayloadType,
};

import!({ InstanceEvent, LoadingBar, LoadingBarKind, ProcessEvent, Warning } from "@amberite/contracts/engine");

use super::engine_rpcs::{
    WatchInstanceEvents, WatchLoadingBars, WatchProcessEvents, WatchWarnings,
};

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    streams!(
        builder,
        rpc,
        [
            watch_loading_bars,
            watch_instance_events,
            watch_process_events,
            watch_warnings,
        ]
    )
}

impl Handlers {
    fn watch_loading_bars(
        &self,
        _: WatchLoadingBars,
        call: RpcContext,
    ) -> impl Stream<Item = Result<Vec<LoadingBar>, EngineError>> + Send + use<>
    {
        let events = self.engine.events.clone();
        // Missed changes only make the next list fresher.
        let changes = receive(&events).filter_map(|received| {
            ready(
                matches!(
                    received,
                    Received::Event(Event::Loading(_)) | Received::Lagged
                )
                .then_some(()),
            )
        });
        let bars = stream::once(ready(()))
            .chain(changes)
            .map(move |()| Ok(loading_bars(&events)));
        let rpc = self.clone();
        allowed(async move { rpc.host(&call).await.map(drop) }, bars)
    }

    fn watch_instance_events(
        &self,
        _: WatchInstanceEvents,
        call: RpcContext,
    ) -> impl Stream<Item = Result<InstanceEvent, EngineError>> + Send + use<>
    {
        let rpc = self.clone();
        let events = changes(&self.engine.events, |event| match event {
            Event::Instance(payload) => Some(instance_event(payload)),
            Event::FilesChanged { instance_id } => {
                Some(InstanceEvent::FilesChanged { instance_id })
            }
            _ => None,
        });
        let check = {
            let rpc = rpc.clone();
            async move { rpc.caller(&call).await }
        };
        as_caller(check, move |caller| {
            events.filter_map(move |event| {
                let (rpc, caller) = (rpc.clone(), caller.clone());
                async move {
                    let Ok(event) = event else { return Some(event) };
                    let instance = instance_of(&event).to_owned();
                    let allowed = rpc.access.require(&caller, Some(&instance));
                    allowed.await.is_ok().then_some(Ok(event))
                }
            })
        })
    }

    fn watch_process_events(
        &self,
        _: WatchProcessEvents,
        call: RpcContext,
    ) -> impl Stream<Item = Result<ProcessEvent, EngineError>> + Send + use<>
    {
        let rpc = self.clone();
        let events = changes(&self.engine.events, |event| match event {
            Event::Process(payload) => Some(process_event(payload)),
            _ => None,
        });
        let check = {
            let rpc = rpc.clone();
            async move { rpc.caller(&call).await }
        };
        as_caller(check, move |caller| {
            events.filter_map(move |event| {
                let (rpc, caller) = (rpc.clone(), caller.clone());
                async move {
                    let Ok(event) = event else { return Some(event) };
                    let instance = match &event {
                        ProcessEvent::Launched { instance_id, .. }
                        | ProcessEvent::Finished { instance_id, .. } => {
                            instance_id.clone()
                        }
                    };
                    let allowed = rpc.access.require(&caller, Some(&instance));
                    allowed.await.is_ok().then_some(Ok(event))
                }
            })
        })
    }

    fn watch_warnings(
        &self,
        _: WatchWarnings,
        call: RpcContext,
    ) -> impl Stream<Item = Result<Warning, EngineError>> + Send + use<> {
        let warnings = changes(&self.engine.events, |event| match event {
            Event::Warning(warning) => Some(Warning {
                message: warning.message,
            }),
            _ => None,
        });
        let rpc = self.clone();
        allowed(async move { rpc.host(&call).await.map(drop) }, warnings)
    }
}

/// What a subscriber to the engine's events gets.
pub(super) enum Received {
    Event(Event),
    /// It fell behind, and the events it missed are gone.
    Lagged,
}

/// The engine's events from now on.
pub(super) fn receive(
    events: &EventSink,
) -> impl Stream<Item = Received> + Send + use<> {
    stream::unfold(events.subscribe(), |mut receiver| async move {
        let received = match receiver.recv().await {
            Ok(event) => Received::Event(event),
            Err(RecvError::Lagged(_)) => Received::Lagged,
            Err(RecvError::Closed) => return None,
        };
        Some((received, receiver))
    })
}

/// The events `pick` keeps, as a stream of changes. A change missed can't be sent again, so a
/// subscriber that falls behind gets [`Lagged`], which ends the stream.
fn changes<T, F>(
    events: &EventSink,
    pick: F,
) -> impl Stream<Item = Result<T, EngineError>> + Send + use<T, F>
where
    T: Send + 'static,
    F: Fn(Event) -> Option<T> + Send + 'static,
{
    receive(events).filter_map(move |received| {
        ready(match received {
            Received::Event(event) => pick(event).map(Ok),
            Received::Lagged => Some(Err(lagged())),
        })
    })
}

pub(super) fn lagged() -> EngineError {
    Lagged {
        message: "The stream fell behind and missed changes.".into(),
    }
    .into()
}

/// `stream` made for the caller `caller` finds; else `caller`'s error alone.
fn as_caller<T: Send + 'static, S>(
    caller: impl Future<Output = Result<Caller, EngineError>> + Send + 'static,
    stream: impl FnOnce(Caller) -> S + Send + 'static,
) -> impl Stream<Item = Result<T, EngineError>> + Send
where
    S: Stream<Item = Result<T, EngineError>> + Send + 'static,
{
    allowed_with(async move { caller.await.map(stream) })
}

/// `stream`, once `check` passes; else `check`'s error alone.
pub(super) fn allowed<T: Send + 'static>(
    check: impl Future<Output = Result<(), EngineError>> + Send + 'static,
    stream: impl Stream<Item = Result<T, EngineError>> + Send + 'static,
) -> impl Stream<Item = Result<T, EngineError>> + Send {
    allowed_with(async move { check.await.map(|()| stream) })
}

pub(super) fn allowed_with<T: Send + 'static, S>(
    stream: impl Future<Output = Result<S, EngineError>> + Send + 'static,
) -> impl Stream<Item = Result<T, EngineError>> + Send
where
    S: Stream<Item = Result<T, EngineError>> + Send + 'static,
{
    stream::once(stream).flat_map(|made| match made {
        Ok(stream) => stream.left_stream(),
        Err(error) => stream::iter([Err(error)]).right_stream(),
    })
}

fn loading_bars(events: &EventSink) -> Vec<LoadingBar> {
    events
        .loading_bars()
        .into_iter()
        .map(|(id, bar)| LoadingBar {
            id: id.to_string(),
            message: bar.message,
            total: bar.total,
            current: bar.current,
            kind: loading_bar_kind(bar.bar_type),
        })
        .collect()
}

fn loading_bar_kind(kind: LoadingBarType) -> LoadingBarKind {
    match kind {
        LoadingBarType::LegacyDataMigration => {
            LoadingBarKind::LegacyDataMigration {}
        }
        LoadingBarType::DirectoryMove { old, new } => {
            LoadingBarKind::DirectoryMove { from: old, to: new }
        }
        LoadingBarType::JavaDownload { version } => {
            LoadingBarKind::JavaDownload { version }
        }
        LoadingBarType::PackFileDownload {
            instance_id,
            pack_name,
            icon,
            pack_version,
        } => LoadingBarKind::PackFileDownload {
            instance_id,
            pack_name,
            icon,
            pack_version,
        },
        LoadingBarType::PackDownload {
            instance_id,
            pack_name,
            icon,
            pack_id,
            pack_version,
        } => LoadingBarKind::PackDownload {
            instance_id,
            pack_name,
            icon,
            pack_id,
            pack_version,
        },
        LoadingBarType::PackImport { pack_name } => {
            LoadingBarKind::PackImport { pack_name }
        }
        LoadingBarType::MinecraftDownload {
            instance_id,
            instance_name,
        } => LoadingBarKind::MinecraftDownload {
            instance_id,
            instance_name,
        },
        LoadingBarType::ZipExtract {
            instance_id,
            instance_name,
        } => LoadingBarKind::ZipExtract {
            instance_id,
            instance_name,
        },
        LoadingBarType::PackExport {
            instance_id,
            instance_name,
        } => LoadingBarKind::PackExport {
            instance_id,
            instance_name,
        },
        LoadingBarType::ConfigChange { new_path } => {
            LoadingBarKind::ConfigChange { new_path }
        }
        LoadingBarType::CopyInstance {
            import_location,
            instance_name,
        } => LoadingBarKind::CopyInstance {
            import_location,
            instance_name,
        },
        LoadingBarType::LauncherUpdate {
            version,
            current_version,
        } => LoadingBarKind::LauncherUpdate {
            version,
            current_version,
        },
    }
}

fn instance_event(
    InstancePayload { instance_id, event }: InstancePayload,
) -> InstanceEvent {
    match event {
        InstancePayloadType::Created => InstanceEvent::Created { instance_id },
        InstancePayloadType::Edited => InstanceEvent::Edited { instance_id },
        InstancePayloadType::Removed => InstanceEvent::Removed { instance_id },
        InstancePayloadType::Synced => InstanceEvent::Synced { instance_id },
        InstancePayloadType::ServersUpdated => {
            InstanceEvent::ServersUpdated { instance_id }
        }
        InstancePayloadType::ScreenshotsUpdated => {
            InstanceEvent::ScreenshotsUpdated { instance_id }
        }
        InstancePayloadType::WorldUpdated { world } => {
            InstanceEvent::WorldUpdated { instance_id, world }
        }
        InstancePayloadType::ServerJoined {
            host,
            port,
            timestamp,
        } => InstanceEvent::ServerJoined {
            instance_id,
            host,
            port,
            timestamp,
        },
        InstancePayloadType::ContentInstallFinished { project_ids } => {
            InstanceEvent::ContentInstallFinished {
                instance_id,
                project_ids,
            }
        }
        InstancePayloadType::ContentInstallFailed {
            project_ids,
            message,
        } => InstanceEvent::ContentInstallFailed {
            instance_id,
            project_ids,
            message,
        },
    }
}

fn instance_of(event: &InstanceEvent) -> &str {
    match event {
        InstanceEvent::Created { instance_id }
        | InstanceEvent::Edited { instance_id }
        | InstanceEvent::Removed { instance_id }
        | InstanceEvent::Synced { instance_id }
        | InstanceEvent::ServersUpdated { instance_id }
        | InstanceEvent::ScreenshotsUpdated { instance_id }
        | InstanceEvent::WorldUpdated { instance_id, .. }
        | InstanceEvent::ServerJoined { instance_id, .. }
        | InstanceEvent::ContentInstallFinished { instance_id, .. }
        | InstanceEvent::ContentInstallFailed { instance_id, .. }
        | InstanceEvent::FilesChanged { instance_id } => instance_id,
    }
}

fn process_event(payload: ProcessPayload) -> ProcessEvent {
    let ProcessPayload {
        instance_id,
        uuid,
        event,
        crashed,
        message,
    } = payload;
    match event {
        ProcessPayloadType::Launched => ProcessEvent::Launched {
            instance_id,
            process_id: uuid,
            message,
        },
        ProcessPayloadType::Finished => ProcessEvent::Finished {
            instance_id,
            process_id: uuid,
            crashed,
            message,
        },
    }
}
