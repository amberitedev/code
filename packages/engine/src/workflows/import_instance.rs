//! `ImportInstance`: makes an instance named after the other launcher's folder, then copies that
//! instance into it.

use std::path::PathBuf;
use std::sync::Arc;

use rsfx::workflow::WorkflowInstance;

use super::runs::{phase_details, phase_id};
use super::{Kind, RunProgress, Steps, new_instance};
use crate::Engine;
use crate::api::pack::import::{
    ImportLauncherType as Launcher, import_instance_with_reporter,
};
use crate::install::runner::NewInstance;
use crate::install::{
    InstallPhaseDetails as Details, InstallPhaseId as Phase,
    InstallProgressReporter,
};
use crate::state::{InstanceInstallStage, InstanceLink, ModLoader};

rsfx::import!({
    ImportInstance, ImportLauncherType, InstallFailed, WorkflowName,
    WorkflowRun, WorkflowStatus
} from "@amberite/contracts/engine");

impl Kind for ImportInstance {
    const NAME: WorkflowName = WorkflowName::ImportInstance;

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
            title: self.instance_folder.clone(),
            icon: None,
            status: WorkflowStatus::Running {},
            phase: phase_id(Phase::PreparingInstance),
            details: phase_details(details(self)),
            progress: None,
        }
    }

    async fn run(
        self,
        engine: Arc<Engine>,
        workflow: WorkflowInstance<Self>,
        steps: Steps,
    ) -> Result<(), InstallFailed> {
        // The import sets the versions; these hold until it does.
        let instance = NewInstance {
            name: self.instance_folder.clone(),
            game_version: "1.19.4".to_owned(),
            loader: ModLoader::Vanilla,
            loader_version: Some("latest".to_owned()),
            icon_path: None,
            icon_config: None,
            link: InstanceLink::Unmanaged,
        };
        new_instance::make(
            &engine,
            &workflow,
            &steps,
            &self.instance_id,
            instance,
            InstanceInstallStage::PackInstalling,
        )
        .await?;

        let progress = steps.progress();
        progress.update(Phase::PreparingInstance, None, details(&self));
        let import = import(&engine, &self, progress);
        workflow.activity("import", steps.step(import)).await
    }
}

fn details(payload: &ImportInstance) -> Details {
    Details::Import {
        launcher_type: launcher(&payload.launcher_type),
        instance_folder: payload.instance_folder.clone(),
    }
}

fn launcher(launcher: &ImportLauncherType) -> Launcher {
    match launcher {
        ImportLauncherType::MultiMC => Launcher::MultiMC,
        ImportLauncherType::PrismLauncher => Launcher::PrismLauncher,
        ImportLauncherType::ATLauncher => Launcher::ATLauncher,
        ImportLauncherType::GDLauncher => Launcher::GDLauncher,
        ImportLauncherType::Curseforge => Launcher::Curseforge,
        ImportLauncherType::Unknown => Launcher::Unknown,
    }
}

async fn import(
    engine: &Engine,
    payload: &ImportInstance,
    progress: RunProgress,
) -> crate::Result<()> {
    engine
        .installs
        .run(async {
            #[cfg(any(test, feature = "testing"))]
            if let Some(step) = super::stub::next(&payload.instance_id) {
                return step.run().await;
            }
            import_instance_with_reporter(
                engine,
                &payload.instance_id,
                launcher(&payload.launcher_type),
                PathBuf::from(&payload.base_path),
                payload.instance_folder.clone(),
                InstallProgressReporter::run(progress),
            )
            .await
        })
        .await
}
