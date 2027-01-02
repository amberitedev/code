//! Installing the Minecraft an instance runs on, with its loader.

use std::future::Future;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use anyhow::Context;
use copal_install::download::Existing;
use copal_install::game::Install;
use copal_install::processor::Steps;
use shared::Side;

use super::java::JavaProgress;
use super::{Game, Games, install_side, on_launcher_meta};
use crate::install::{
    InstallPhaseDetails, InstallPhaseId, InstallProgress,
    InstallProgressReporter,
};
use crate::launcher::read_protocol_version_from_jar;
use ::instances::commands::{
    set_applied_content_set_loader_version,
    set_applied_content_set_protocol_version,
};
use ::instances::{
    InstanceInstallStage, InstanceLaunchContext, ModLoader, RecordError,
};

const PROGRESS_STEP_BYTES: u64 = 256 * 1024;

/// What an install found out about the versions an instance asks for.
#[derive(Default)]
struct Versions {
    /// The loader version it got, when that is not the one it asks for.
    loader: Option<Option<String>>,
    protocol: Option<u32>,
}

impl Games {
    /// Installs what the instance runs on. `repairing` replaces the files that are already there.
    /// What it found out about the versions is written last and at once, so an install that fails or
    /// is stopped leaves the instance on those it had.
    ///
    /// Boxed, so that callers do not carry its size.
    pub(crate) fn install(
        &self,
        context: &InstanceLaunchContext,
        repairing: bool,
        reporter: &InstallProgressReporter,
    ) -> impl Future<Output = crate::Result<()>> + Send {
        Box::pin(self.install_or_restore_stage(context, repairing, reporter))
    }

    /// [`Self::install`] for the instance `id`.
    pub(crate) async fn install_for(
        &self,
        id: &str,
        reporter: &InstallProgressReporter,
    ) -> crate::Result<()> {
        let context =
            ::instances::commands::get_instance_launch_context(id, &self.pool)
                .await?
                .with_context(|| {
                    format!("tried to install a nonexistent instance {id}")
                })?;
        self.install(&context, false, reporter).await
    }

    async fn install_or_restore_stage(
        &self,
        context: &InstanceLaunchContext,
        repairing: bool,
        reporter: &InstallProgressReporter,
    ) -> crate::Result<()> {
        let instance = &context.instance;
        let _installing = self.store.runtime_cache_lock.read().await;
        self.set_stage(&instance.id, InstanceInstallStage::MinecraftInstalling)
            .await?;
        let result = async {
            let versions =
                Box::pin(self.install_files(context, repairing, reporter))
                    .await?;
            self.write(&instance.id, versions).await
        }
        .await;
        if result.is_err()
            && let Err(error) =
                self.set_stage(&instance.id, instance.install_stage).await
        {
            tracing::error!(
                "Failed to restore install stage for instance {}: {error:#}",
                instance.id
            );
        }
        result
    }

    async fn set_stage(
        &self,
        id: &str,
        stage: InstanceInstallStage,
    ) -> crate::Result<()> {
        ::instances::commands::set_instance_install_stage(
            id, stage, &self.pool,
        )
        .await?;
        ::instances::changes::instance(&self.pool, id);
        Ok(())
    }

    async fn write(&self, id: &str, versions: Versions) -> crate::Result<()> {
        ::instances::io::before_change();
        self.pool
            .with_transaction(async |tx| {
                if let Some(loader) = &versions.loader {
                    set_applied_content_set_loader_version(
                        id,
                        loader.as_deref(),
                        &mut *tx,
                    )
                    .await?;
                }
                set_applied_content_set_protocol_version(
                    id,
                    versions.protocol,
                    &mut *tx,
                )
                .await?;
                Ok::<_, RecordError>(())
            })
            .await?;
        Ok(())
    }

    /// Gets every file the instance runs on. Nothing of the instance itself changes.
    async fn install_files(
        &self,
        context: &InstanceLaunchContext,
        repairing: bool,
        reporter: &InstallProgressReporter,
    ) -> crate::Result<Versions> {
        let mut versions = Versions::default();
        let content = &context.applied_content_set;
        let side = context.instance.kind.side();
        let existing = if repairing {
            Existing::Replace
        } else {
            Existing::Keep
        };
        let details = InstallPhaseDetails::Minecraft {
            game_version: content.game_version.clone(),
            loader: content.loader,
        };
        let show = |phase, progress: Option<(u64, u64)>| {
            let progress = progress.map(|(current, total)| InstallProgress {
                current,
                total,
                secondary: None,
            });
            reporter.show(phase, progress, details.clone());
        };

        // One after the other, so a failure names the one that failed.
        show(InstallPhaseId::ResolvingMinecraft, None);
        let (catalog, index) = self.minecraft(&content.game_version).await?;
        if content.loader != ModLoader::Vanilla {
            show(InstallPhaseId::ResolvingLoader, None);
        }
        let loader = self.loader_of(content, side).await?;
        let mut game = Game {
            catalog,
            index,
            loader,
            side,
        };
        if game.loader.is_none() && on_launcher_meta(content.loader).is_some() {
            game.loader = self
                .loader(
                    &content.game_version,
                    content.loader,
                    Some("stable"),
                    side,
                )
                .await?;
            versions.loader =
                Some(game.loader.as_ref().map(|loader| loader.id.clone()));
        }

        let info = self.info(&game, existing).await?;
        let progress = JavaProgress::Install(reporter);
        let java = self.java_for(context, info.java_major(), progress).await?;
        // First, so that nothing is downloaded for a loader that can't be installed.
        let runner = if info.has_steps() {
            Some(Arc::new(self.step_runner(context, &java).await?))
        } else {
            None
        };

        tracing::info!("Downloading Minecraft {}", info.id);
        show(InstallPhaseId::DownloadingMinecraft, None);
        let folders = self.directories.game_folders();
        let install = Install {
            folders: &folders,
            version: &info,
            java_arch: &java.architecture,
            minecraft_updated: game.is_since("22w16a"),
            existing,
        };
        let game_version = &game.version().id;
        let progress = in_steps(|current, total| {
            show(InstallPhaseId::DownloadingMinecraft, Some((current, total)));
        });
        let downloaded = match side {
            Side::Client => {
                Box::pin(install.game(&self.downloads, &progress)).await
            }
            Side::Server => {
                let downloads = &self.downloads;
                Box::pin(install.server(game_version, downloads, &progress))
                    .await
            }
        };
        downloaded
            .with_context(|| format!("downloading Minecraft {}", info.id))?;
        if side == Side::Server && content.loader == ModLoader::Paper {
            let wanted = content.loader_version.as_deref();
            let build = copal_install::paper::install(
                &self.downloads,
                &folders,
                game_version,
                wanted.filter(|build| !matches!(*build, "latest" | "stable")),
                existing,
            )
            .await?;
            versions.loader = Some(Some(build));
        }

        if let Some(runner) = runner {
            let steps = Steps {
                folders: &folders,
                version: &info,
                game_version,
                side: install_side(side),
                java_arch: &java.architecture,
                work: &self.directories.loader_installs_dir(),
                existing,
                downloads: &self.downloads,
                runner,
            };
            steps
                .run(&|done, total| {
                    show(
                        InstallPhaseId::RunningLoaderProcessors,
                        Some((done as u64, total as u64)),
                    );
                })
                .await?;
        }

        let jar: PathBuf = match side {
            Side::Client => folders.client_jar(&info.id),
            Side::Server => folders.server_jar(game_version),
        };
        versions.protocol = read_protocol_version_from_jar(jar).await?;
        Ok(versions)
    }
}

/// Passes on the first and the last bytes of a download, and what is worth showing in between.
fn in_steps(
    show: impl Fn(u64, u64) + Send + Sync,
) -> impl Fn(u64, u64) + Send + Sync {
    let shown = AtomicU64::new(0);
    move |current, total| {
        if total == 0 {
            return;
        }
        let step = (total / 200).max(PROGRESS_STEP_BYTES);
        let moved = shown
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |last| {
                (current == 0 || current >= total || current >= last + step)
                    .then_some(current)
            })
            .is_ok();
        if moved {
            show(current, total);
        }
    }
}
