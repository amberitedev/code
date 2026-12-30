//! `CreateInstance`: makes the instance, then installs Minecraft and its loader into it.

use std::sync::Arc;

use rsfx::workflow::WorkflowInstance;

use super::runs::{phase_details, phase_id};
use super::{Kind, Steps, link, new_instance};
use crate::install::runner::NewInstance;
use crate::install::{
    InstallPhaseDetails as Details, InstallPhaseId as Phase,
    InstallProgressReporter,
};
use crate::rpc::shared::to_engine_loader;
use crate::state::InstanceInstallStage;
use crate::{Engine, ErrorKind};

rsfx::import!({
    CreateInstance, InstallFailed, WorkflowName, WorkflowRun, WorkflowStatus
} from "@amberite/contracts/engine");

impl Kind for CreateInstance {
    const NAME: WorkflowName = WorkflowName::CreateInstance;

    fn key(&self) -> String {
        self.instance_id.clone()
    }

    fn instance_id(&self) -> &str {
        &self.instance_id
    }

    fn row(&self, execution_id: &str) -> WorkflowRun {
        let name = self.name.trim().to_owned();
        WorkflowRun {
            execution_id: execution_id.to_owned(),
            workflow: Self::NAME,
            instance_id: Some(self.instance_id.clone()),
            title: name.clone(),
            icon: self.icon_path.clone(),
            status: WorkflowStatus::Running {},
            phase: phase_id(Phase::PreparingInstance),
            details: phase_details(Details::Instance { name }),
            progress: None,
        }
    }

    async fn run(
        self,
        engine: Arc<Engine>,
        workflow: WorkflowInstance<Self>,
        steps: Steps,
    ) -> Result<(), InstallFailed> {
        let instance = NewInstance {
            name: self.name.clone(),
            game_version: self.game_version.clone(),
            loader: to_engine_loader(self.loader.clone()),
            loader_version: self.loader_version.clone(),
            icon_path: self.icon_path.clone(),
            icon_config: self.icon_config.clone(),
            link: link(self.link.clone()),
        };
        new_instance::make(
            &engine,
            &workflow,
            &steps,
            &self.instance_id,
            instance,
            InstanceInstallStage::NotInstalled,
        )
        .await?;

        let progress = steps.progress();
        progress.update(
            Phase::DownloadingMinecraft,
            None,
            Details::Minecraft {
                game_version: self.game_version.clone(),
                loader: to_engine_loader(self.loader.clone()),
            },
        );
        let install = install(&engine, &self.instance_id, progress);
        workflow.activity("install", steps.step(install)).await
    }
}

async fn install(
    engine: &Engine,
    instance_id: &str,
    progress: super::RunProgress,
) -> crate::Result<()> {
    engine
        .installs
        .run(async {
            let context =
                crate::state::instances::commands::get_instance_launch_context(
                    instance_id,
                    &engine.pool,
                )
                .await?
                .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
            #[cfg(any(test, feature = "testing"))]
            if let Some(step) = super::stub::next(instance_id) {
                return step.run().await;
            }
            let reporter = InstallProgressReporter::run(progress);
            crate::launcher::install_minecraft_with_reporter(
                &context, false, reporter, engine,
            )
            .await
        })
        .await
}
