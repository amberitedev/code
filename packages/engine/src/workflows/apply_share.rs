//! `ApplyShare` applies a version of a share to an instance: its own share's latest, a kept version
//! its owner puts back, or the latest of a share a server follows. It backs up what the update can
//! change first, and cancelling puts the instance back from that backup.

use std::sync::Arc;

use rsfx::workflow::WorkflowInstance;

use super::runs::{phase_details, phase_id};
use super::{Kind, RunProgress, Steps, backup};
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
    ApplyShare, InstallFailed, ShareVersion, WorkflowName, WorkflowRun, WorkflowStatus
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
        backup::discard(&engine, &workflow, &metadata.instance.id, &steps).await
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
    let share = match &payload.share {
        ShareVersion::Latest {} => {
            crate::api::instance::shared_instance_update_data(id, engine)
                .await?
        }
        ShareVersion::Kept { version } => {
            crate::api::instance::restore_data(engine, id, *version).await?
        }
        ShareVersion::Followed { shared_instance_id } => {
            crate::api::instance::followed_shared_instance_version(
                engine,
                id,
                shared_instance_id,
            )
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
    engine
        .installs
        .run(async {
            lock_instance(&metadata.instance.id, engine).await?;
            progress.update(Phase::PreparingInstance, None, Details::Empty);
            let scope =
                shared_update_backup_scope(&progress, engine, metadata, share)
                    .await?;
            backup::take(engine, owner, metadata, scope).await
        })
        .await
}

async fn update(
    engine: &Arc<Engine>,
    owner: &str,
    metadata: &InstanceMetadata,
    share: &SharedInstanceInstallData,
    progress: RunProgress,
) -> crate::Result<()> {
    engine
        .installs
        .run(async {
            let id = &metadata.instance.id;
            backup::start_change(engine, owner, metadata).await?;
            #[cfg(any(test, feature = "testing"))]
            if let Some(step) = super::stub::next(id) {
                return step.run().await;
            }
            let disabled = disabled_project_ids(id, engine).await?;
            apply_shared_instance_update(&progress, engine, id, share).await?;
            restore_disabled_projects(id, disabled, engine).await?;
            finalize_shared_instance_attachment(id, share, engine).await?;
            crate::changes::instance(&engine.pool, id);
            crate::changes::share(engine, id);
            Ok(())
        })
        .await
        // Where its files are may be why, so the next try asks again.
        .inspect_err(|_| engine.shares.forget(&share.shared_instance_id))
}
