//! `CreateModpackInstance`: makes the instance the pack describes, then installs the pack into it.

use std::path::PathBuf;
use std::sync::Arc;

use rsfx::workflow::WorkflowInstance;

use super::runs::{phase_details, phase_id};
use super::{Kind, RunProgress, Steps, link, new_instance};
use crate::Engine;
use crate::api::pack::install_from::{
    CreatePackLocation, get_local_pack_instance,
};
use crate::install::InstallPhaseId as Phase;
use crate::install::new_worlds::NewWorlds;
use crate::install::runner::{
    NewInstance, install_pack, modpack_details, modpack_instance,
};
use crate::state::InstanceInstallStage;
use crate::util::fetch::DownloadReason;

rsfx::import!({
    CreateModpackInstance, InstallFailed, PackLocation, WorkflowName,
    WorkflowRun, WorkflowStatus
} from "@amberite/contracts/engine");

impl Kind for CreateModpackInstance {
    const NAME: WorkflowName = WorkflowName::CreateModpackInstance;

    fn key(&self) -> String {
        self.instance_id.clone()
    }

    fn instance_id(&self) -> &str {
        &self.instance_id
    }

    fn row(&self, execution_id: &str) -> WorkflowRun {
        let location = location(&self.location);
        let (title, icon) = match &location {
            CreatePackLocation::FromVersionId {
                title, icon_url, ..
            } => (title.clone(), icon_url.clone()),
            CreatePackLocation::FromFile { path } => {
                (get_local_pack_instance(path).name, None)
            }
        };
        WorkflowRun {
            execution_id: execution_id.to_owned(),
            workflow: Self::NAME,
            instance_id: Some(self.instance_id.clone()),
            title,
            icon,
            status: WorkflowStatus::Running {},
            phase: phase_id(Phase::ResolvingPack),
            details: phase_details(modpack_details(&location)),
            progress: None,
        }
    }

    async fn run(
        self,
        engine: Arc<Engine>,
        workflow: WorkflowInstance<Self>,
        steps: Steps,
    ) -> Result<(), InstallFailed> {
        let location = location(&self.location);
        let pack = workflow
            .activity(
                "pack",
                steps.step(modpack_instance(&engine, location.clone(), None)),
            )
            .await?;
        // The install keeps a server project's link, so setting it here is enough.
        let instance = match self.link.clone() {
            None => pack,
            server => NewInstance {
                link: link(server),
                ..pack
            },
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
        progress.update(Phase::ResolvingPack, None, modpack_details(&location));
        let install = install(&engine, &self.instance_id, location, progress);
        workflow.activity("install", steps.step(install)).await
    }
}

pub(super) fn location(location: &PackLocation) -> CreatePackLocation {
    match location.clone() {
        PackLocation::FromVersionId {
            project_id,
            version_id,
            title,
            icon_url,
        } => CreatePackLocation::FromVersionId {
            project_id,
            version_id,
            title,
            icon_url,
        },
        PackLocation::FromFile { path } => CreatePackLocation::FromFile {
            path: PathBuf::from(path),
        },
    }
}

async fn install(
    engine: &Engine,
    instance_id: &str,
    location: CreatePackLocation,
    progress: RunProgress,
) -> crate::Result<()> {
    engine
        .installs
        .run(async {
            #[cfg(any(test, feature = "testing"))]
            if let Some(step) = super::stub::next(instance_id) {
                return step.run().await;
            }
            let worlds = NewWorlds::of(engine, instance_id).await?;
            install_pack(
                &progress,
                location,
                instance_id.to_owned(),
                DownloadReason::Modpack,
                false,
                engine,
                false,
                false,
                &worlds,
            )
            .await?;
            worlds.move_in(engine).await
        })
        .await
}
