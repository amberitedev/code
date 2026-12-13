//! `InstallExistingInstance` installs Minecraft for an instance that exists, or reinstalls it.
//! Cancelling puts back the instance's install stage and leaves its files: running it again is
//! how a half-done install is repaired.

use std::future::ready;
use std::sync::Arc;

use rsfx::workflow::WorkflowInstance;

use super::runs::{phase_details, phase_id};
use super::{Kind, RunProgress, Steps};
use crate::event::InstancePayloadType;
use crate::event::emit::emit_instance;
use crate::install::{
    InstallPhaseDetails as Details, InstallPhaseId as Phase,
    InstallProgressReporter,
};
use crate::state::InstanceInstallStage;
use crate::{Engine, ErrorKind};

rsfx::import!({
    InstallExistingInstance, InstallFailed, WorkflowName, WorkflowRun, WorkflowStatus
} from "@amberite/contracts/engine");

impl Kind for InstallExistingInstance {
    const NAME: WorkflowName = WorkflowName::InstallExistingInstance;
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
        let stage = workflow
            .activity("stage", steps.step(stage(&engine, &self.instance_id)))
            .await?;
        // Before `install`: a cancel drops a step mid-way, and only a stored step compensates.
        let (undo, id) = (Arc::clone(&engine), self.instance_id.clone());
        workflow
            .with_compensation(
                ready(Ok::<_, InstallFailed>(stage)),
                |stage, _| restore(undo, id, stage),
            )
            .await?;
        let install = install(&engine, &self, steps.progress());
        workflow.activity("install", steps.step(install)).await
    }
}

/// The instance's install stage before this run.
async fn stage(
    engine: &Engine,
    instance_id: &str,
) -> crate::Result<InstanceInstallStage> {
    let instance = crate::state::get_instance(instance_id, &engine.pool)
        .await?
        .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    if instance.content_locked {
        return Err(ErrorKind::InputError(
            "content in quarantined instances cannot be changed".to_string(),
        )
        .into());
    }
    Ok(instance.instance.install_stage)
}

async fn install(
    engine: &Engine,
    payload: &InstallExistingInstance,
    progress: RunProgress,
) -> crate::Result<()> {
    engine
        .installs
        .run(async {
            let id = &payload.instance_id;
            crate::install::runner::lock_instance(id, engine).await?;
            #[cfg(test)]
            if let Some(step) = super::stub::next(id) {
                return step.run().await;
            }
            progress.update(Phase::DownloadingMinecraft, None, Details::Empty);
            let context =
                crate::state::instances::commands::get_instance_launch_context(
                    id,
                    &engine.pool,
                )
                .await?
                .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
            crate::launcher::install_minecraft_with_reporter(
                &context,
                payload.force,
                Some(InstallProgressReporter::run(progress)),
                engine,
            )
            .await
        })
        .await
}

async fn restore(
    engine: Arc<Engine>,
    instance_id: String,
    stage: InstanceInstallStage,
) {
    super::cleanup("put back the instance's install stage", || async {
        crate::state::instances::commands::set_instance_install_stage(
            &instance_id,
            stage,
            &engine.pool,
        )
        .await?;
        emit_instance(&engine.events, &instance_id, InstancePayloadType::Edited)
            .await
    })
    .await;
}
