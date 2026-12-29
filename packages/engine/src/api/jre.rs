//! The Java that instances run on. copal-run finds, checks and installs it; which one runs each major
//! is kept here.
use std::path::{Path, PathBuf};

use anyhow::Context;
use copal_run::{Java, JavaError};
use dashmap::DashMap;
use sysinfo::{MemoryRefreshKind, RefreshKind};
use tokio::sync::watch;

use crate::feeds::{emit_loading, init_loading};
use crate::install::{
    InstallJavaStep, InstallPhaseDetails, InstallPhaseId, InstallProgress,
    InstallProgressReporter,
};
use crate::state::JavaVersion;
use crate::{Engine, LoadingBarType};

pub async fn get_java_versions(
    state: &Engine,
) -> crate::Result<DashMap<u32, JavaVersion>> {
    JavaVersion::get_all(&state.pool).await
}

pub async fn set_java_version(
    state: &Engine,
    java_version: JavaVersion,
) -> crate::Result<()> {
    let _runtime_lease = state.content_store.runtime_cache_lock.read().await;
    java_version.upsert(&state.pool).await?;
    Ok(())
}

/// Every working Java on this computer, or only those of one major.
pub async fn find_filtered_jres(
    state: &Engine,
    java_version: Option<u32>,
) -> crate::Result<Vec<JavaVersion>> {
    let installed = state.directories.java_versions_dir();
    let found = Java::find(&installed).await;
    Ok(found
        .into_iter()
        .filter(|java| java_version.is_none_or(|major| java.major == major))
        .map(JavaVersion::from)
        .collect())
}

pub async fn auto_install_java(
    state: &crate::Engine,
    java_version: u32,
) -> crate::Result<PathBuf> {
    auto_install_java_with_loading(state, java_version, true).await
}

pub async fn auto_install_java_with_loading(
    state: &crate::Engine,
    java_version: u32,
    show_loading: bool,
) -> crate::Result<PathBuf> {
    auto_install_java_inner(state, java_version, show_loading, None).await
}

pub async fn auto_install_java_with_reporter(
    state: &crate::Engine,
    java_version: u32,
    reporter: InstallProgressReporter,
) -> crate::Result<PathBuf> {
    auto_install_java_inner(state, java_version, false, Some(reporter)).await
}

const JAVA_INSTALL_STEPS: u64 = 4;
/// How often a download that fails partway starts over.
const JAVA_DOWNLOAD_RETRIES: usize = 2;
const JAVA_DOWNLOAD_PROGRESS_MIN_BYTES: u64 = 256 * 1024;

async fn update_java_install_progress(
    reporter: Option<&InstallProgressReporter>,
    java_version: u32,
    step: InstallJavaStep,
    progress: Option<InstallProgress>,
) -> crate::Result<()> {
    if let Some(reporter) = reporter {
        reporter
            .update(
                InstallPhaseId::PreparingJava,
                progress,
                InstallPhaseDetails::Java {
                    major_version: java_version,
                    step,
                },
            )
            .await?;
    }

    Ok(())
}

fn java_step_progress(current: u64) -> InstallProgress {
    InstallProgress {
        current,
        total: JAVA_INSTALL_STEPS,
        secondary: None,
    }
}

async fn auto_install_java_inner(
    state: &Engine,
    java_version: u32,
    show_loading: bool,
    reporter: Option<InstallProgressReporter>,
) -> crate::Result<PathBuf> {
    let _runtime_lease = state.content_store.runtime_cache_lock.read().await;
    let loading_bar = if show_loading {
        Some(
            init_loading(
                &state.feeds,
                LoadingBarType::JavaDownload {
                    version: java_version,
                },
                100.0,
                "Downloading java version",
            )
            .await?,
        )
    } else {
        None
    };
    update_java_install_progress(
        reporter.as_ref(),
        java_version,
        InstallJavaStep::FetchingMetadata,
        Some(java_step_progress(1)),
    )
    .await?;

    let folder = state.directories.java_versions_dir();
    let (downloaded, mut progress) = watch::channel((0, 0));
    let install = async {
        install_java(java_version, &folder, downloaded)
            .await
            .with_context(|| {
                format!(
                    "could not install Java {java_version} in {}",
                    folder.display()
                )
            })
    };

    let mut shown = 0.0;
    let report = async {
        while progress.changed().await.is_ok() {
            let (current, total) = *progress.borrow_and_update();
            let done = total > 0 && current >= total;
            if let Some(loading_bar) = &loading_bar
                && total > 0
            {
                let percent = 90.0 * current as f64 / total as f64;
                emit_loading(
                    loading_bar,
                    percent - shown,
                    done.then_some("Extracting java"),
                )?;
                shown = percent;
            }
            let (step, progress) = if done {
                (InstallJavaStep::Extracting, java_step_progress(3))
            } else {
                (
                    InstallJavaStep::Downloading,
                    InstallProgress {
                        current,
                        total,
                        secondary: None,
                    },
                )
            };
            update_java_install_progress(
                reporter.as_ref(),
                java_version,
                step,
                Some(progress),
            )
            .await?;
        }
        crate::Result::Ok(())
    };

    let (java, ()) = tokio::try_join!(install, report)?;
    if let Some(loading_bar) = &loading_bar {
        emit_loading(loading_bar, 100.0 - shown, Some("Done extracting java"))?;
    }
    Ok(PathBuf::from(JavaVersion::from(java).path))
}

async fn install_java(
    major: u32,
    folder: &Path,
    downloaded: watch::Sender<(u64, u64)>,
) -> Result<Java, JavaError> {
    let mut retries = 0;
    loop {
        let mut last = 0;
        let installed = Java::install(major, folder, |current, total| {
            let step = (total / 200).max(JAVA_DOWNLOAD_PROGRESS_MIN_BYTES);
            if current >= total || current - last >= step {
                last = current;
                downloaded.send_replace((current, total));
            }
        })
        .await;
        match installed {
            Err(JavaError::Download(error))
                if retries < JAVA_DOWNLOAD_RETRIES =>
            {
                retries += 1;
                tracing::warn!("Downloading Java {major} again: {error}");
            }
            installed => return installed,
        }
    }
}

/// Checks the Java at `path`, its program or the folder it is installed in.
pub async fn check_jre(path: PathBuf) -> crate::Result<JavaVersion> {
    Ok(Java::check(&path).await?.into())
}

/// Whether `path` is a working Java of `major_version`.
pub async fn test_jre(
    path: PathBuf,
    major_version: u32,
) -> crate::Result<bool> {
    match Java::check(&path).await {
        Ok(java) => Ok(java.major == major_version),
        Err(error) => {
            tracing::warn!("{error}");
            Ok(false)
        }
    }
}

impl From<Java> for JavaVersion {
    fn from(java: Java) -> Self {
        let mut path = dunce::canonicalize(&java.path).unwrap_or(java.path);
        if cfg!(windows) {
            // The Java that opens no console window beside a game.
            let windowless = path.with_file_name("javaw.exe");
            if windowless.is_file() {
                path = windowless;
            }
        }
        Self {
            parsed_version: java.major,
            version: java.version,
            architecture: java.arch,
            path: path.to_string_lossy().into_owned(),
        }
    }
}

fn system_memory_bytes() -> u64 {
    sysinfo::System::new_with_specifics(
        RefreshKind::nothing()
            .with_memory(MemoryRefreshKind::nothing().with_ram()),
    )
    .total_memory()
}

/// Recommended default max heap (MiB) for new instances based on system RAM.
pub fn default_memory_max_mb() -> u32 {
    const BYTES_PER_GIB: u64 = 1024 * 1024 * 1024;
    let system_gib = system_memory_bytes() / BYTES_PER_GIB;

    if system_gib < 8 {
        1024 * 2
    } else if system_gib >= 24 {
        1024 * 6
    } else {
        1024 * 4
    }
}

// Gets maximum memory in KiB.
pub async fn get_max_memory() -> crate::Result<u64> {
    Ok(system_memory_bytes() / 1024)
}
