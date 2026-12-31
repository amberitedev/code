//! `BulkUpdateContent` updates an instance's projects to the versions chosen. It backs up the
//! content folders first, and cancelling puts them back.

use std::sync::Arc;

use rsfx::workflow::WorkflowInstance;

use super::runs::{phase_details, phase_id};
use super::{Kind, RunProgress, Steps, backup};
use crate::install::runner::{content_folders, lock_instance};
use crate::install::{
    ContentUpdateSelection, InstallPhaseDetails as Details,
    InstallPhaseId as Phase, InstallProgressReporter,
};
use crate::modrinth_content::BulkUpdatePlan;
use crate::state::{InstanceInstallStage, InstanceMetadata};
use crate::{Engine, ErrorKind};

rsfx::import!({
    BulkUpdateContent, InstallFailed, WorkflowName, WorkflowRun, WorkflowStatus
} from "@amberite/contracts/engine");

impl Kind for BulkUpdateContent {
    const NAME: WorkflowName = WorkflowName::BulkUpdateContent;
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
            phase: phase_id(Phase::ResolvingPack),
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
        let (metadata, plan) = workflow
            .activity("plan", steps.step(plan(&engine, &self)))
            .await?;
        backup::guard(&engine, &workflow, &metadata).await?;
        let owner = workflow.execution_id().to_owned();
        let take = take_backup(&engine, &owner, &metadata, &self);
        workflow.activity("backup", steps.step(take)).await?;
        let update =
            update(&engine, &owner, &metadata, &self, plan, steps.progress());
        workflow.activity("update", steps.step(update)).await?;
        backup::discard(&engine, &workflow, &metadata.instance.id, &steps).await
    }
}

/// The instance before the update, to restore it from, and what the update downloads. Stored,
/// so a retry installs the same versions.
async fn plan(
    engine: &Engine,
    payload: &BulkUpdateContent,
) -> crate::Result<(InstanceMetadata, BulkUpdatePlan)> {
    let id = &payload.instance_id;
    let metadata = crate::state::instances::commands::get_instance_metadata(
        id,
        &engine.pool,
    )
    .await?
    .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    crate::api::instance::ensure_metadata_content_unlocked(&metadata)?;
    if metadata.instance.install_stage != InstanceInstallStage::Installed {
        return Err(ErrorKind::InputError(
            "this instance is not ready to update content".to_string(),
        )
        .into());
    }
    if payload.updates.is_empty() {
        return Err(ErrorKind::InputError(
            "Choose the content to update.".to_string(),
        )
        .into());
    }
    // A test's step stands in for planning, which asks Modrinth.
    #[cfg(any(test, feature = "testing"))]
    if let Some(step) = super::stub::next(id) {
        step.run().await?;
        return Ok((metadata, BulkUpdatePlan::default()));
    }
    let selections = payload
        .updates
        .iter()
        .map(|update| ContentUpdateSelection {
            project_path: update.project_path.clone(),
            version_id: update.version_id.clone(),
        })
        .collect::<Vec<_>>();
    let plan =
        Box::pin(engine.modrinth_content.plan_bulk_update(id, &selections))
            .await?;
    Ok((metadata, plan))
}

async fn take_backup(
    engine: &Engine,
    owner: &str,
    metadata: &InstanceMetadata,
    payload: &BulkUpdateContent,
) -> crate::Result<()> {
    engine
        .installs
        .run(async {
            lock_instance(&metadata.instance.id, engine).await?;
            let updated =
                payload.updates.iter().map(|update| &update.project_path);
            let scope = content_folders().into_iter().chain(updated.cloned());
            backup::take(engine, owner, metadata, scope.collect()).await
        })
        .await
}

async fn update(
    engine: &Arc<Engine>,
    owner: &str,
    metadata: &InstanceMetadata,
    payload: &BulkUpdateContent,
    plan: BulkUpdatePlan,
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
            let reporter = InstallProgressReporter::run(progress);
            engine
                .modrinth_content
                .apply_bulk_update(id, plan, reporter)
                .await?;
            let paths = payload
                .updates
                .iter()
                .map(|update| update.project_path.as_str())
                .collect::<Vec<_>>();
            engine.hooks().content_changed(engine, id, &paths).await;
            Ok(())
        })
        .await
}
