use super::model::{InstallPhaseDetails, InstallPhaseId, InstallProgress};
use crate::workflows::RunProgress;

/// Where an install's phase and progress go: its workflow run's row.
#[derive(Clone, Debug)]
pub struct InstallProgressReporter(RunProgress);

impl InstallProgressReporter {
    pub(crate) fn run(progress: RunProgress) -> Self {
        Self(progress)
    }

    pub async fn update(
        &self,
        phase: InstallPhaseId,
        progress: Option<InstallProgress>,
        details: InstallPhaseDetails,
    ) -> crate::Result<()> {
        self.show(phase, progress, details);
        Ok(())
    }

    pub(crate) fn show(
        &self,
        phase: InstallPhaseId,
        progress: Option<InstallProgress>,
        details: InstallPhaseDetails,
    ) {
        self.0.update(phase, progress, details);
    }
}
