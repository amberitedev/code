//! Serves `HostRpcs`: the App as a whole. Calls about the App itself answer before the engine
//! starts; the rest wait for it.

use std::{collections::BTreeMap, path::PathBuf, sync::Arc, time::Duration};

use engine::instance::InstanceContentSnapshot;
use engine::instances::diagnostics::{
    DebugInfoExportProgress, DebugInfoExportStage,
};
use futures::{Stream, StreamExt as _, stream};
use rsfx::rpc::{Failure, RpcServerBuilder};
use tokio::io::AsyncWriteExt as _;
use tokio_util::sync::CancellationToken;

use super::{opening::OpenRequests, updater::Updater};
use crate::{engine_handle::EngineHandle, state::Desktop};

rsfx::import!({
    AppDirectory,
    AppFolder,
    AppInfo,
    BlockedProgram,
    BlockedReason,
    DebugExportProgress,
    DebugExportStage,
    HostRpcs,
    JobFailed,
    LogLevel,
    NotJava,
    Onboarding,
    Platform,
    Progress,
} from "@amberite/contracts/host");
rsfx::import!({ JavaVersion } from "@amberite/contracts/engine");

pub(crate) use host_rpcs::*;

/// What the handlers reach.
#[derive(Clone)]
pub struct Host {
    pub engine: EngineHandle,
    pub updater: Arc<Updater>,
    pub open_requests: OpenRequests,
    /// Tauri's app identifier, which names the App's data folder.
    pub identifier: Arc<str>,
    /// The App's version, from its Tauri package info.
    pub version: String,
}

impl Host {
    async fn ready<E>(&self) -> Result<Desktop, Failure<E>> {
        self.engine
            .ready()
            .await
            .map_err(|error| Failure::die(error.description))
    }
}

/// Every handler of `HostRpcs`.
pub fn handlers(
    builder: RpcServerBuilder<HostRpcs>,
    host: Host,
) -> RpcServerBuilder<HostRpcs> {
    let info = app_info(host.version.clone());
    builder
        .handle(move |_: GetAppInfo, _| {
            let info = info.clone();
            async move { Ok(info) }
        })
        .handle_stream({
            let host = host.clone();
            move |_: WatchAppUpdate, _| host.updater.state().changes().map(Ok)
        })
        .handle({
            let host = host.clone();
            move |_: CheckForUpdate, _| {
                let updater = Arc::clone(&host.updater);
                async move {
                    updater.check().await.map_err(|error| {
                        Failure::Fail(CheckForUpdateError::from(error))
                    })
                }
            }
        })
        .handle({
            let host = host.clone();
            move |_: DownloadUpdate, _| {
                let updater = Arc::clone(&host.updater);
                async move {
                    updater.download().await.map_err(|error| {
                        Failure::Fail(DownloadUpdateError::from(error))
                    })
                }
            }
        })
        .handle({
            let host = host.clone();
            move |_: RestartApp, _| {
                let updater = Arc::clone(&host.updater);
                async move {
                    updater.restart().await;
                    Ok(())
                }
            }
        })
        .handle_stream({
            let host = host.clone();
            move |_: WatchOnboarding, _| {
                let host = host.clone();
                stream::once(async move { host.ready::<rsfx::Never>().await })
                    .flat_map(|desktop| match desktop {
                        Ok(desktop) => crate::onboarding::watch(&desktop)
                            .map(|item| item.map(onboarding).map_err(die))
                            .left_stream(),
                        Err(failure) => {
                            stream::once(async { Err(failure) }).right_stream()
                        }
                    })
            }
        })
        .handle({
            let host = host.clone();
            move |_: SkipCreateInstanceOnboarding, _| {
                let host = host.clone();
                async move {
                    let desktop = host.ready().await?;
                    crate::onboarding::mark_created_instance(&desktop)
                        .await
                        .map_err(die)
                }
            }
        })
        .handle_stream({
            let host = host.clone();
            move |_: WatchOpenRequests, _| {
                host.open_requests.pending().changes().map(Ok)
            }
        })
        .handle({
            let host = host.clone();
            move |TakeOpenRequest { id }, _| {
                let taken = host.open_requests.take(id);
                async move { Ok(taken) }
            }
        })
        .handle({
            let host = host.clone();
            move |OpenAppFolder { folder }, _| {
                let host = host.clone();
                async move {
                    let desktop = host.ready().await?;
                    let path =
                        app_folder(&desktop, folder).await.map_err(die)?;
                    tokio::fs::create_dir_all(&path).await.map_err(die_io)?;
                    tokio::task::spawn_blocking(move || {
                        tauri_plugin_opener::open_path(path, None::<&str>)
                    })
                    .await
                    .map_err(die_io)?
                    .map_err(die_io)
                }
            }
        })
        .handle(|LogFromWebview { lines }, _| {
            for line in lines {
                let message = line.message;
                match line.level {
                    LogLevel::Trace => {
                        tracing::trace!(target: "webview", "{message}")
                    }
                    LogLevel::Debug => {
                        tracing::debug!(target: "webview", "{message}")
                    }
                    LogLevel::Info => {
                        tracing::info!(target: "webview", "{message}")
                    }
                    LogLevel::Warn => {
                        tracing::warn!(target: "webview", "{message}")
                    }
                    LogLevel::Error => {
                        tracing::error!(target: "webview", "{message}")
                    }
                }
            }
            async { Ok(()) }
        })
        .handle(|_: CheckNetworkMetered, _| async {
            super::network::is_network_metered().await.map_err(die_io)
        })
        .handle(|GetJavaAt { path }, _| async move {
            engine::jre::check_jre(PathBuf::from(&path))
                .await
                .map(|java| JavaVersion {
                    parsed_version: java.parsed_version,
                    version: java.version,
                    architecture: java.architecture,
                    path: java.path,
                })
                .map_err(|error| {
                    NotJava {
                        path,
                        detail: format!("{error:#}"),
                    }
                    .into()
                })
        })
        .handle(
            |TestJavaAt {
                 path,
                 major_version,
             },
             _| async move {
                engine::jre::test_jre(PathBuf::from(path), major_version)
                    .await
                    .map_err(die)
            },
        )
        .handle_stream({
            let host = host.clone();
            move |_: WatchAppDirectory, _| {
                let host = host.clone();
                stream::once(async move {
                    let desktop = host.ready().await?;
                    let default = crate::data_dir::resolve(&host.identifier)
                        .map_err(|error| Failure::die(format!("{error:#}")))?;
                    Ok(crate::data_dir::watch_location(
                        desktop.engine().pool(),
                        default.to_string_lossy().into_owned(),
                    )
                    .map(|location| location.map_err(die)))
                })
                .flat_map(|watch| match watch {
                    Ok(watch) => watch.left_stream(),
                    Err(failure) => {
                        stream::once(async { Err(failure) }).right_stream()
                    }
                })
            }
        })
        .handle({
            let host = host.clone();
            move |_: CancelDirectoryChange, _| {
                let host = host.clone();
                async move {
                    match host.engine.ready().await {
                        Ok(desktop) => crate::data_dir::cancel_move(
                            desktop.engine().pool(),
                        )
                        .await
                        .map_err(die),
                        Err(_) => crate::data_dir::cancel_directory_change(
                            &host.identifier,
                        )
                        .await
                        .map_err(die),
                    }
                }
            }
        })
        .handle({
            let host = host.clone();
            move |_: ClearCache, _| {
                let host = host.clone();
                async move {
                    let desktop = host.ready().await?;
                    engine::cache::clear_cache(&desktop).await.map_err(die)
                }
            }
        })
        .handle({
            let host = host.clone();
            move |_: GetSandboxUnavailableReason, _| {
                let host = host.clone();
                async move {
                    let desktop = host.ready().await?;
                    Ok(engine::settings::sandbox_unavailable_reason(&desktop))
                }
            }
        })
        .handle({
            let host = host.clone();
            move |GetBlockedPrograms { instance_id }, _| {
                let host = host.clone();
                async move {
                    let desktop = host.ready().await?;
                    let blocked = engine::settings::blocked_programs(
                        &desktop,
                        &instance_id,
                    )
                    .await
                    .map_err(die)?;
                    Ok(blocked.map(|all| {
                        all.into_iter().map(blocked_program).collect()
                    }))
                }
            }
        })
        .handle_stream({
            let host = host.clone();
            move |ExportDebugInfo { path, instance_id }, _| {
                let host = host.clone();
                let preparing = DebugExportProgress {
                    done: 0,
                    total: None,
                    stage: DebugExportStage::Preparing,
                };
                job(preparing, move |report, cancel| async move {
                    let desktop = host.ready().await?;
                    let path = PathBuf::from(path);
                    let report =
                        move |progress| report(export_progress(progress));
                    // On its own, so a canceled export still deletes its copy of the database.
                    let exported = tokio::spawn(async move {
                        match instance_id {
                            Some(id) => {
                                let content = InstanceContentSnapshot::load(
                                    &desktop, &id,
                                );
                                desktop
                                    .diagnostics
                                    .export_instance(
                                        &id, content, path, cancel, report,
                                    )
                                    .await
                            }
                            None => {
                                desktop
                                    .diagnostics
                                    .export(path, cancel, report)
                                    .await
                            }
                        }
                    });
                    exported
                        .await
                        .map_err(engine::Error::from)
                        .flatten()
                        .map_err(|error| JobFailed {
                            detail: format!("{error:#}"),
                        })?;
                    Ok(())
                })
            }
        })
        .handle_stream({
            move |SaveExternalFile { url, path, headers }, _| {
                let host = host.clone();
                let started = Progress {
                    done: 0,
                    total: None,
                };
                job(started, move |report, _| async move {
                    let desktop = host.ready().await?;
                    let path = PathBuf::from(path);
                    desktop
                        .engine()
                        .files
                        .check_save_destination(&path)
                        .await
                        .map_err(|error| JobFailed {
                            detail: format!("{error:#}"),
                        })?;
                    save_external(&url, &path, headers, report).await.map_err(
                        |error| {
                            JobFailed {
                                detail: format!("{error:#}"),
                            }
                            .into()
                        },
                    )
                })
            }
        })
}

/// A long job as a stream of its progress, ending when it does. Dropping the stream cancels it.
fn job<P, F>(
    started: P,
    run: impl FnOnce(Box<dyn Fn(P) + Send + Sync>, CancellationToken) -> F,
) -> impl Stream<Item = Result<P, Failure<JobFailed>>> + Send + 'static
where
    P: Clone + Send + Sync + 'static,
    F: Future<Output = Result<(), Failure<JobFailed>>> + Send + 'static,
{
    let progress = rsfx::SubscriptionRef::new(started);
    let cancel = CancellationToken::new();
    let report = {
        let progress = progress.clone();
        Box::new(move |value| progress.set(value))
    };
    let guard = cancel.clone().drop_guard();
    let ran = run(report, cancel);
    let updates = progress.changes().map(Ok);
    let ended = stream::once(async move {
        let _guard = guard;
        ran.await
    })
    .filter_map(|ended| async move { ended.err().map(Err) });
    // The job's end ends the stream, after the progress it reported.
    futures::stream::select(
        updates.map(Some),
        ended.map(Some).chain(stream::once(async { None })),
    )
    .take_while(|item| std::future::ready(item.is_some()))
    .filter_map(std::future::ready)
}

fn blocked_program(
    blocked: engine::settings::BlockedProgram,
) -> BlockedProgram {
    use engine::settings::BlockedBy;
    BlockedProgram {
        address: blocked.address.to_string(),
        name: blocked.name,
        reason: match blocked.by {
            BlockedBy::ThisComputer => BlockedReason::NetworkOff,
            BlockedBy::ClosedProgram => BlockedReason::NeverAllowed,
        },
    }
}

fn export_progress(progress: DebugInfoExportProgress) -> DebugExportProgress {
    use DebugInfoExportStage as Stage;
    DebugExportProgress {
        done: progress.processed_bytes,
        total: progress.total_bytes,
        stage: match progress.stage {
            Stage::Preparing => DebugExportStage::Preparing,
            Stage::Exporting => DebugExportStage::Exporting,
            Stage::Finishing => DebugExportStage::Finishing,
        },
    }
}

async fn save_external(
    url: &str,
    path: &std::path::Path,
    headers: BTreeMap<String, String>,
    report: Box<dyn Fn(Progress) + Send + Sync>,
) -> anyhow::Result<()> {
    let url = url::Url::parse(url)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https"))
        .ok_or_else(|| anyhow::anyhow!("Only web links download"))?;
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(60))
        .user_agent(crate::user_agent())
        .build()?;
    let mut request = client.get(url);
    for (name, value) in headers {
        request = request.header(name, value);
    }
    let mut response = request.send().await?.error_for_status()?;
    let total = response.content_length();
    let parent = path
        .parent()
        .ok_or_else(|| anyhow::anyhow!("Invalid save destination"))?;
    let (file, temporary) =
        tempfile::NamedTempFile::new_in(parent)?.into_parts();
    let mut file = tokio::fs::File::from_std(file);
    let mut done = 0u64;
    while let Some(chunk) = response.chunk().await? {
        file.write_all(&chunk).await?;
        done += chunk.len() as u64;
        report(Progress { done, total });
    }
    instances::io::finish(&mut file).await?;
    drop(file);
    instances::io::place(temporary, path).await?;
    Ok(())
}

async fn app_folder(
    desktop: &Desktop,
    folder: AppFolder,
) -> engine::Result<PathBuf> {
    Ok(match folder {
        AppFolder::Data => desktop.directories.config_dir.clone(),
        AppFolder::Logs => {
            desktop.directories.launcher_logs_dir().ok_or_else(|| {
                anyhow::anyhow!("the engine keeps no launcher logs")
            })?
        }
        AppFolder::DatabaseBackups => crate::db_backup::app_db_backup_dir()?,
        AppFolder::SyncedOptions => {
            sync::get_synced_options_folder(desktop.synced_options()).await?
        }
    })
}

fn onboarding(
    checklist: crate::onboarding::state::OnboardingChecklist,
) -> Onboarding {
    Onboarding {
        created_instance: checklist.has_created_instance,
        signed_into_minecraft: checklist.has_logged_into_minecraft,
        show_checklist: checklist.show_checklist,
    }
}

fn app_info(version: String) -> AppInfo {
    AppInfo {
        version,
        platform: if cfg!(target_os = "windows") {
            Platform::Windows
        } else if cfg!(target_os = "macos") {
            Platform::Macos
        } else {
            Platform::Linux
        },
        os_version: os_info::get().version().to_string(),
        dev: cfg!(debug_assertions),
        updates_enabled: cfg!(feature = "updater")
            && std::env::var("MODRINTH_EXTERNAL_UPDATE_PROVIDER").is_err(),
    }
}

/// Reading or writing app.db failed: a bug, not an answer.
fn die<E>(error: engine::Error) -> Failure<E> {
    Failure::die(format!("{error:#}"))
}

fn die_io<E>(error: impl std::fmt::Display) -> Failure<E> {
    Failure::die(error.to_string())
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    async fn save(url: String, path: &std::path::Path) -> anyhow::Result<()> {
        save_external(&url, path, BTreeMap::default(), Box::new(|_| {})).await
    }

    #[tokio::test]
    async fn an_unreachable_server_fails_the_save() {
        let dir = tempfile::tempdir().unwrap();
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/backup.zip", closed.local_addr().unwrap());
        drop(closed);

        assert!(save(url, &dir.path().join("backup.zip")).await.is_err());
    }

    #[tokio::test]
    async fn a_refused_download_saves_nothing() {
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = [0; 1024];
            let _ = stream.read(&mut request).await;
            stream
                .write_all(
                    b"HTTP/1.1 401 Unauthorized
content-length: 7
connection: close

expired",
                )
                .await
                .unwrap();
        });
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("backup.zip");

        let saved = save(format!("http://{address}/backup.zip"), &path).await;

        assert!(saved.is_err());
        assert!(!path.exists());
    }
}
