use uuid::Uuid;

use super::model::{
    InstallJobState, InstallPhaseDetails, InstallPhaseId, InstallProgress,
    InstallProgressSecondary,
};
use super::runner::{
    update_content_progress_with_bytes, update_live_content_progress,
    update_progress,
};
use crate::Engine;
use crate::install::InstallProgressReporter;
use crate::workflows::RunProgress;

/// Where an install step reports its phase and progress: the job running it, or its workflow
/// run. A job also pauses and cancels at each report.
pub(crate) enum Report<'a> {
    Job {
        id: Uuid,
        state: &'a mut InstallJobState,
    },
    Run(RunProgress),
}

impl Report<'_> {
    /// Names the install in logs.
    pub(crate) fn id(&self) -> String {
        match self {
            Self::Job { id, .. } => id.to_string(),
            Self::Run(run) => run.execution_id().to_owned(),
        }
    }

    pub(crate) fn reporter(&self, engine: &Engine) -> InstallProgressReporter {
        match self {
            Self::Job { id, state } => {
                InstallProgressReporter::new(*id, (*state).clone(), engine)
            }
            Self::Run(run) => InstallProgressReporter::run(run.clone()),
        }
    }

    pub(crate) async fn phase(
        &mut self,
        engine: &Engine,
        phase: InstallPhaseId,
        details: InstallPhaseDetails,
    ) -> crate::Result<()> {
        match self {
            Self::Job { id, state } => {
                update_progress(*id, state, engine, phase, details).await
            }
            Self::Run(run) => {
                run.update(phase, None, details);
                Ok(())
            }
        }
    }

    /// Content downloaded so far, stored for a job.
    pub(crate) async fn content(
        &mut self,
        engine: &Engine,
        current: u64,
        total: u64,
        bytes: Option<InstallProgressSecondary>,
    ) -> crate::Result<()> {
        match self {
            Self::Job { id, state } => {
                update_content_progress_with_bytes(
                    *id, state, engine, current, total, bytes,
                )
                .await
            }
            Self::Run(run) => {
                downloading(run, current, total, bytes);
                Ok(())
            }
        }
    }

    /// [`content`](Self::content) without touching the database, for while content installs
    /// hold its write lock.
    pub(crate) async fn live_content(
        &mut self,
        engine: &Engine,
        current: u64,
        total: u64,
        bytes: Option<InstallProgressSecondary>,
    ) -> crate::Result<()> {
        match self {
            Self::Job { id, state } => {
                update_live_content_progress(
                    *id,
                    state,
                    &engine.installs,
                    &engine.events,
                    current,
                    total,
                    bytes,
                )
                .await
            }
            Self::Run(run) => {
                downloading(run, current, total, bytes);
                Ok(())
            }
        }
    }
}

fn downloading(
    run: &RunProgress,
    current: u64,
    total: u64,
    secondary: Option<InstallProgressSecondary>,
) {
    run.update(
        InstallPhaseId::DownloadingContent,
        Some(InstallProgress {
            current,
            total,
            secondary,
        }),
        InstallPhaseDetails::Empty,
    );
}
