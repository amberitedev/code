//! `ApplyShare` updates a shared instance to a share: its latest, or a kept version its owner puts
//! back. It backs up what the update can change first, and cancelling puts the instance back from
//! that backup.

use std::sync::Arc;

use rsfx::workflow::WorkflowInstance;

use super::runs::{phase_details, phase_id};
use super::{Kind, RunProgress, Steps, backup};
use crate::event::InstancePayloadType;
use crate::event::emit::emit_instance;
use crate::install::report::Report;
use crate::install::runner::{
    disabled_project_ids, lock_instance, restore_disabled_projects,
    shared_update_backup_scope,
};
use crate::install::shared_instance::{
    apply_shared_instance_update, finalize_shared_instance_attachment,
};
use crate::install::{
    InstallPhaseDetails as Details, InstallPhaseId as Phase,
    SharedInstanceInstallData,
};
use crate::state::InstanceMetadata;
use crate::{Engine, ErrorKind};

rsfx::import!({
    ApplyShare, InstallFailed, WorkflowName, WorkflowRun, WorkflowStatus
} from "@amberite/contracts/engine");

impl Kind for ApplyShare {
    const NAME: WorkflowName = WorkflowName::ApplyShare;
    const MAKES_INSTANCE: bool = false;

    fn key(&self) -> String {
        self.run_id.clone()
    }

    fn instance_id(&self) -> &str {
        &self.instance_id
    }

    fn row(&self, execution_id: &str) -> WorkflowRun {
        WorkflowRun {
            execution_id: execution_id.to_owned(),
            workflow: Self::NAME,
            instance_id: Some(self.instance_id.clone()),
            title: String::new(),
            icon: None,
            status: WorkflowStatus::Running {},
            phase: phase_id(Phase::PreparingInstance),
            details: phase_details(Details::Empty),
            progress: None,
        }
    }

    async fn run(
        self,
        engine: Arc<Engine>,
        workflow: WorkflowInstance<Self>,
        steps: Steps,
    ) -> Result<(), InstallFailed> {
        let (metadata, share) = workflow
            .activity("plan", steps.step(plan(&engine, &self)))
            .await?;
        backup::guard(&engine, &workflow, &metadata).await?;
        let owner = workflow.execution_id().to_owned();
        let take =
            take_backup(&engine, &owner, &metadata, &share, steps.progress());
        workflow.activity("backup", steps.step(take)).await?;
        let update =
            update(&engine, &owner, &metadata, &share, steps.progress());
        workflow.activity("update", steps.step(update)).await?;
        backup::discard(&engine, &workflow, &steps).await
    }
}

/// The instance before the update, to restore it from, and the share it applies. Stored, so a
/// retry applies the same version even when a newer one is pushed meanwhile.
async fn plan(
    engine: &Engine,
    payload: &ApplyShare,
) -> crate::Result<(InstanceMetadata, SharedInstanceInstallData)> {
    let id = &payload.instance_id;
    let metadata = crate::state::instances::commands::get_instance_metadata(
        id,
        &engine.pool,
    )
    .await?
    .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    crate::api::instance::ensure_metadata_content_unlocked(&metadata)?;
    let share = match payload.version {
        Some(version) => {
            crate::api::instance::restore_data(engine, id, version).await?
        }
        None => {
            crate::api::instance::shared_instance_update_data(id, engine)
                .await?
        }
    };
    Ok((metadata, share))
}

async fn take_backup(
    engine: &Engine,
    owner: &str,
    metadata: &InstanceMetadata,
    share: &SharedInstanceInstallData,
    progress: RunProgress,
) -> crate::Result<()> {
    let _permit = engine.installs.job_semaphore.acquire().await?;
    lock_instance(&metadata.instance.id, engine).await?;
    progress.update(Phase::PreparingInstance, None, Details::Empty);
    let report = Report::Run(progress);
    let scope =
        shared_update_backup_scope(&report, engine, metadata, share).await?;
    backup::take(engine, owner, metadata, scope).await
}

async fn update(
    engine: &Engine,
    owner: &str,
    metadata: &InstanceMetadata,
    share: &SharedInstanceInstallData,
    progress: RunProgress,
) -> crate::Result<()> {
    let _permit = engine.installs.job_semaphore.acquire().await?;
    let id = &metadata.instance.id;
    backup::start_change(engine, owner, metadata).await?;
    #[cfg(test)]
    if let Some(step) = super::stub::next(id) {
        return step.run().await;
    }
    let disabled = disabled_project_ids(id, engine).await?;
    apply_shared_instance_update(&mut Report::Run(progress), engine, id, share)
        .await?;
    restore_disabled_projects(id, disabled, engine).await?;
    finalize_shared_instance_attachment(id, share, engine).await?;
    emit_instance(&engine.events, id, InstancePayloadType::Edited).await
}
