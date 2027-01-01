//! `CreateSharedInstance`: makes the instance of the share's latest version, attaches it to the
//! share, then installs the version's content.

use std::sync::Arc;

use rsfx::workflow::WorkflowInstance;

use super::runs::{phase_details, phase_id};
use super::{Kind, RunProgress, Steps, new_instance};
use crate::Engine;
use crate::api::instance::shared_install_data;
use crate::install::runner::shared_instance;
use crate::install::shared_instance::{
    apply_shared_instance_content, attach_pending_shared_instance,
    finalize_shared_instance_attachment,
};
use crate::install::{
    InstallPhaseDetails as Details, InstallPhaseId as Phase,
    SharedInstanceInstallData,
};
use ::instances::InstanceInstallStage;

rsfx::import!({
    CreateSharedInstance, InstallFailed, WorkflowName, WorkflowRun,
    WorkflowStatus
} from "@amberite/contracts/engine");

impl Kind for CreateSharedInstance {
    const NAME: WorkflowName = WorkflowName::CreateSharedInstance;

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
            icon: self.instance_icon_url.clone(),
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
        let (data, instance) = workflow
            .activity("share", steps.step(share(&engine, &self)))
            .await?;
        new_instance::make(
            &engine,
            &workflow,
            &steps,
            &self.instance_id,
            instance,
            InstanceInstallStage::NotInstalled,
        )
        .await?;
        workflow
            .activity(
                "attach",
                steps.step(attach(&engine, &self.instance_id, &data)),
            )
            .await?;
        let install =
            install(&engine, &self.instance_id, &data, steps.progress());
        workflow.activity("install", steps.step(install)).await
    }
}

/// The share's latest version, as the caller installs it, and the instance it makes.
async fn share(
    engine: &Engine,
    payload: &CreateSharedInstance,
) -> crate::Result<(
    SharedInstanceInstallData,
    crate::install::runner::NewInstance,
)> {
    let data = shared_install_data(
        engine,
        &payload.shared_instance_id,
        payload.name.clone(),
        payload.manager_id.clone(),
        payload.server_manager_name.clone(),
        payload.server_manager_icon_url.clone(),
        payload.instance_icon_url.clone(),
        payload.instance_icon_config.clone(),
    )
    .await?;
    if payload.version.is_some_and(|shown| shown != data.version) {
        return Err(crate::ErrorKind::InputError(
            "The shared instance was updated just now. Install it again to see what it has.".into(),
        )
        .into());
    }
    let instance = shared_instance(engine, &data).await?;
    Ok((data, instance))
}

async fn attach(
    engine: &Engine,
    instance_id: &str,
    data: &SharedInstanceInstallData,
) -> crate::Result<()> {
    attach_pending_shared_instance(instance_id, data, &engine.pool).await?;
    ::instances::changes::instance(&engine.pool, instance_id);
    Ok(())
}

async fn install(
    engine: &Engine,
    instance_id: &str,
    data: &SharedInstanceInstallData,
    progress: RunProgress,
) -> crate::Result<()> {
    engine
        .installs
        .run(async {
            #[cfg(any(test, feature = "testing"))]
            if let Some(step) = super::stub::next(instance_id) {
                return step.run().await;
            }
            apply_shared_instance_content(&progress, engine, instance_id, data)
                .await?;
            finalize_shared_instance_attachment(instance_id, data, engine)
                .await?;
            ::instances::changes::instance(&engine.pool, instance_id);
            Ok(())
        })
        .await
        // Where its files are may be why, so the next try asks again.
        .inspect_err(|_| engine.shares.forget(&data.shared_instance_id))
}
