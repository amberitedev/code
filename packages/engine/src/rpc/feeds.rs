use std::future::Future;

use futures::{Stream, StreamExt, stream};
use rsfx::import;
use rsfx::rpc::{RpcContext, RpcServerBuilder};

use super::{EngineError, EngineRpcs, Handlers, streams};
use crate::feeds::LoadingBarType;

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
        let bars = self
            .engine
            .feeds
            .loading_bars()
            .changes()
            .map(|bars| Ok(bars.into_iter().map(loading_bar).collect()));
        let rpc = self.clone();
        allowed(async move { rpc.host(&call).await.map(drop) }, bars)
    }

    fn watch_warnings(
        &self,
        _: WatchWarnings,
        call: RpcContext,
    ) -> impl Stream<Item = Result<Warning, EngineError>> + Send + use<> {
        let warnings = self
            .engine
            .feeds
            .warnings()
            .subscribe()
            .map(|message| Ok(Warning { message }));
        let rpc = self.clone();
        allowed(async move { rpc.host(&call).await.map(drop) }, warnings)
    }
}

/// `stream`, once `check` passes; else `check`'s error alone.
fn allowed<T: Send + 'static>(
    check: impl Future<Output = Result<(), EngineError>> + Send + 'static,
    stream: impl Stream<Item = Result<T, EngineError>> + Send + 'static,
) -> impl Stream<Item = Result<T, EngineError>> + Send {
    stream::once(async move { check.await.map(|()| stream) }).flat_map(|made| {
        match made {
            Ok(stream) => stream.left_stream(),
            Err(error) => stream::iter([Err(error)]).right_stream(),
        }
    })
}

fn loading_bar(bar: crate::feeds::LoadingBar) -> LoadingBar {
    LoadingBar {
        id: bar.loading_bar_uuid.to_string(),
        message: bar.message,
        total: bar.total,
        current: bar.current,
        kind: loading_bar_kind(bar.bar_type),
    }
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
        LoadingBarType::SharedInstancePublish {
            instance_id,
            instance_name,
        } => LoadingBarKind::SharedInstancePublish {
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
