//! The Java that games and servers run on. copal-run finds, checks and installs it; which one runs
//! each major is kept here.

use std::path::PathBuf;

use anyhow::Context;
use copal_install::download::Existing;
use copal_run::{Java, JavaError};
use dashmap::DashMap;

use super::Games;
use crate::LoadingBarType;
use crate::api::jre::check_jre;
use crate::feeds::{LoadingBarId, emit_loading, init_loading};
use crate::install::{
    InstallJavaStep, InstallPhaseDetails, InstallPhaseId, InstallProgress,
    InstallProgressReporter,
};
use crate::state::{InstanceLaunchContext, JavaVersion};

/// How many steps an install of Java shows.
const STEPS: u64 = 4;
/// How often a download that fails partway starts over.
const DOWNLOAD_RETRIES: usize = 2;
const PROGRESS_STEP_BYTES: u64 = 256 * 1024;

/// Where a Java install shows how far it is.
#[derive(Clone, Copy)]
pub enum JavaProgress<'a> {
    Hidden,
    LoadingBar,
    Install(&'a InstallProgressReporter),
}

impl JavaProgress<'_> {
    fn step(self, major: u32, current: u64, step: InstallJavaStep) {
        self.show(major, current, STEPS, step);
    }

    fn show(self, major: u32, current: u64, total: u64, step: InstallJavaStep) {
        if let Self::Install(reporter) = self {
            reporter.show(
                InstallPhaseId::PreparingJava,
                Some(InstallProgress {
                    current,
                    total,
                    secondary: None,
                }),
                InstallPhaseDetails::Java {
                    major_version: major,
                    step,
                },
            );
        }
    }
}

impl Games {
    /// The Java kept for each major, without those that are gone.
    pub async fn java_versions(
        &self,
    ) -> crate::Result<DashMap<u32, JavaVersion>> {
        JavaVersion::get_all(&self.pool).await
    }

    /// Keeps `java` as the one that runs its major.
    pub async fn keep_java(&self, java: &JavaVersion) -> crate::Result<()> {
        let _installing = self.store.runtime_cache_lock.read().await;
        java.upsert(&self.pool).await
    }

    /// Every working Java on this computer, or only those of one major.
    pub async fn find_java(
        &self,
        major: Option<u32>,
    ) -> crate::Result<Vec<JavaVersion>> {
        let installed = self.directories.java_versions_dir();
        let found = Java::find(&installed).await;
        Ok(found
            .into_iter()
            .filter(|java| major.is_none_or(|major| java.major == major))
            .map(JavaVersion::from)
            .collect())
    }

    /// The Java that is kept for `major`, installed first when there is none.
    pub async fn java(
        &self,
        major: u32,
        progress: JavaProgress<'_>,
    ) -> crate::Result<JavaVersion> {
        if let Some(java) = JavaVersion::get(major, &self.pool).await? {
            return Ok(java);
        }
        // Until it is kept, a clean-up would take the new one for unused.
        let _installing = self.store.runtime_cache_lock.read().await;
        let java = self.install_java(major, progress).await?;
        self.keep_java(&java).await?;
        Ok(java)
    }

    /// The Java an instance has: its own while that works, or the one kept for `major`.
    pub(crate) async fn known_java(
        &self,
        context: &InstanceLaunchContext,
        major: u32,
    ) -> crate::Result<Option<JavaVersion>> {
        if let Some(path) = &context.launch_overrides.java_path
            && let Ok(java) = check_jre(PathBuf::from(path)).await
        {
            return Ok(Some(java));
        }
        JavaVersion::get(major, &self.pool).await
    }

    /// The Java that starts an instance: the one it has, checked, or a new one.
    pub(crate) async fn java_for(
        &self,
        context: &InstanceLaunchContext,
        major: u32,
        progress: JavaProgress<'_>,
    ) -> crate::Result<JavaVersion> {
        progress.step(major, 0, InstallJavaStep::Resolving);
        let Some(java) = self.known_java(context, major).await? else {
            return self.java(major, progress).await;
        };
        progress.step(major, STEPS, InstallJavaStep::Validating);
        check_jre(PathBuf::from(java.path)).await
    }

    /// [`Self::java_for`] an installed instance, before it starts.
    pub(crate) async fn java_to_launch(
        &self,
        context: &InstanceLaunchContext,
    ) -> crate::Result<JavaVersion> {
        let _installing = self.store.runtime_cache_lock.read().await;
        let side = context.instance.kind.side();
        let game = self
            .find_installed(&context.applied_content_set, side)
            .await?;
        let info = self.info(&game, Existing::Keep).await?;
        self.java_for(context, info.java_major(), JavaProgress::LoadingBar)
            .await
    }

    /// Installs the newest Java of `major`. [`Self::keep_java`] then makes it the one that is used.
    pub async fn install_java(
        &self,
        major: u32,
        progress: JavaProgress<'_>,
    ) -> crate::Result<JavaVersion> {
        let _installing = self.store.runtime_cache_lock.read().await;
        let bar = match progress {
            JavaProgress::LoadingBar => Some(
                init_loading(
                    &self.feeds,
                    LoadingBarType::JavaDownload { version: major },
                    100.0,
                    "Downloading java version",
                )
                .await?,
            ),
            JavaProgress::Hidden | JavaProgress::Install(_) => None,
        };

        let folder = self.directories.java_versions_dir();
        let (mut retries, mut shown) = (0, 0.0);
        loop {
            progress.step(major, 1, InstallJavaStep::FetchingMetadata);
            let mut last = 0;
            let downloaded = |current: u64, total: u64| {
                let done = total > 0 && current >= total;
                let step = (total / 200).max(PROGRESS_STEP_BYTES);
                if !done && current - last < step {
                    return;
                }
                last = current;
                if done {
                    progress.step(major, 3, InstallJavaStep::Extracting);
                } else {
                    let step = InstallJavaStep::Downloading;
                    progress.show(major, current, total, step);
                }
                if let Some(bar) = &bar
                    && total > 0
                {
                    let percent = 90.0 * current as f64 / total as f64;
                    move_bar(bar, percent - shown, done);
                    shown = percent;
                }
            };
            match Java::install(major, &folder, downloaded).await {
                Ok(java) => return Ok(java.into()),
                Err(JavaError::Download(error))
                    if retries < DOWNLOAD_RETRIES =>
                {
                    retries += 1;
                    tracing::warn!("Downloading Java {major} again: {error}");
                }
                Err(error) => {
                    return Err(error).with_context(|| {
                        format!(
                            "could not install Java {major} in {}",
                            folder.display()
                        )
                    });
                }
            }
        }
    }
}

fn move_bar(bar: &LoadingBarId, percent: f64, done: bool) {
    let message = if done {
        "Extracting java"
    } else {
        "Downloading java version"
    };
    if let Err(error) = emit_loading(bar, percent, Some(message)) {
        tracing::debug!("The loading bar of Java is gone: {error:#}");
    }
}
