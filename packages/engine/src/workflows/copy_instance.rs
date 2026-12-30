//! `CopyInstance` duplicates an instance: makes one with the source's versions, then copies the
//! source's files into it and installs Minecraft.

use std::sync::Arc;

use rsfx::workflow::WorkflowInstance;

use super::runs::{phase_details, phase_id};
use super::{Kind, RunProgress, Steps, new_instance};
use crate::install::new_worlds::NewWorlds;
use crate::install::runner::NewInstance;
use crate::install::{
    InstallPhaseDetails as Details, InstallPhaseId as Phase,
    InstallProgressReporter,
};
use crate::state::InstanceInstallStage;
use crate::{Engine, ErrorKind};

rsfx::import!({
    CopyInstance, InstallFailed, WorkflowName, WorkflowRun, WorkflowStatus
} from "@amberite/contracts/engine");

impl Kind for CopyInstance {
    const NAME: WorkflowName = WorkflowName::CopyInstance;

    fn key(&self) -> String {
        self.instance_id.clone()
    }

    fn instance_id(&self) -> &str {
        &self.instance_id
    }

    fn row(&self, execution_id: &str) -> WorkflowRun {
        WorkflowRun {
            execution_id: execution_id.to_owned(),
            workflow: Self::NAME,
            instance_id: Some(self.instance_id.clone()),
            title: self.name.clone(),
            icon: None,
            status: WorkflowStatus::Running {},
            phase: phase_id(Phase::PreparingInstance),
            details: phase_details(Details::Instance {
                name: self.name.clone(),
            }),
            progress: None,
        }
    }

    async fn run(
        self,
        engine: Arc<Engine>,
        workflow: WorkflowInstance<Self>,
        steps: Steps,
    ) -> Result<(), InstallFailed> {
        let instance = workflow
            .activity("source", steps.step(source(&engine, &self)))
            .await?;
        new_instance::make(
            &engine,
            &workflow,
            &steps,
            &self.instance_id,
            instance,
            InstanceInstallStage::PackInstalling,
        )
        .await?;
        let copy = copy(&engine, &self, steps.progress());
        workflow.activity("copy", steps.step(copy)).await
    }
}

/// The copy, with the source's versions, icon and link.
async fn source(
    engine: &Engine,
    payload: &CopyInstance,
) -> crate::Result<NewInstance> {
    let source =
        crate::state::get_instance(&payload.source_instance_id, &engine.pool)
            .await?
            .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    if source.instance.kind.is_server() {
        return Err(ErrorKind::InputError(
            "a server cannot be duplicated".to_string(),
        )
        .into());
    }
    if source.quarantined {
        return Err(ErrorKind::InputError(
            "quarantined instances cannot be duplicated".to_string(),
        )
        .into());
    }
    Ok(NewInstance {
        name: payload.name.clone(),
        game_version: source.applied_content_set.game_version,
        loader: source.applied_content_set.loader,
        loader_version: source.applied_content_set.loader_version,
        icon_path: source.instance.icon_path,
        icon_config: None,
        link: source.link,
    })
}

async fn copy(
    engine: &Engine,
    payload: &CopyInstance,
    progress: RunProgress,
) -> crate::Result<()> {
    engine
        .installs
        .run(async {
            let id = &payload.instance_id;
            engine
                .hooks()
                .copied(&payload.source_instance_id, id)
                .await?;
            #[cfg(any(test, feature = "testing"))]
            if let Some(step) = super::stub::next(id) {
                return step.run().await;
            }
            progress.update(Phase::PreparingInstance, None, Details::Empty);
            let from = crate::api::instance::get_full_path(
                engine,
                &payload.source_instance_id,
            )
            .await?;
            let worlds = NewWorlds::of(engine, id).await?;
            crate::api::pack::import::copy_dotminecraft_with_reporter(
                engine,
                id,
                from,
                &engine.io_semaphore,
                InstallProgressReporter::run(progress.clone()),
                Details::Empty,
                &worlds,
            )
            .await?;
            let context =
                crate::state::instances::commands::get_instance_launch_context(
                    id,
                    &engine.pool,
                )
                .await?
                .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
            engine
                .games
                .install(
                    &context,
                    false,
                    &InstallProgressReporter::run(progress),
                )
                .await?;
            worlds.move_in(engine).await?;
            crate::changes::instance(&engine.pool, id);
            Ok(())
        })
        .await
}
