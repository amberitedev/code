use std::future::{Future, ready};

use futures::{Stream, StreamExt, stream};
use rsfx::import;
use rsfx::rpc::{RpcContext, RpcServerBuilder};
use tokio::sync::broadcast::error::RecvError;

use super::{EngineError, EngineRpcs, Handlers, Lagged, streams};
use crate::event::{Event, EventSink, LoadingBarType};

import!({ LoadingBar, LoadingBarKind, Warning } from "@amberite/contracts/engine");

use super::engine_rpcs::{WatchLoadingBars, WatchWarnings};

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    streams!(builder, rpc, [watch_loading_bars, watch_warnings])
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
