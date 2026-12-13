//! `CreateInstance`: makes the instance, then installs Minecraft and its loader into it.
//! Cancelling deletes the instance.

use std::future::ready;
use std::sync::Arc;

use rsfx::workflow::WorkflowInstance;

use super::runs::{phase_details, phase_id};
use super::{Kind, Steps};
use crate::install::{
    InstallPhaseDetails as Details, InstallPhaseId as Phase,
    InstallProgressReporter,
};
use crate::rpc::shared::{modrinth, to_engine_loader};
use crate::state::InstanceLink;
use crate::state::instances::adapters::sqlite::instance_rows;
use crate::util::io;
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
        let folder = workflow
            .activity("folder", steps.step(free_folder(&engine, &self.name)))
            .await?;
        // Before `create`: a cancel drops a step mid-way, and only a stored step compensates.
        let (undo, instance_id, kept) = (
            Arc::clone(&engine),
            self.instance_id.clone(),
            folder.clone(),
        );
        workflow
            .with_compensation(
                ready(Ok::<_, InstallFailed>(())),
                move |(), _| delete(undo, instance_id, kept),
            )
            .await?;
        workflow
            .activity("create", steps.step(create(&engine, &self, &folder)))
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

async fn free_folder(engine: &Engine, name: &str) -> crate::Result<String> {
    crate::state::instances::commands::free_instance_folder(name.trim(), engine)
        .await
}

/// Creates the instance in the folder this run picked, unless a run that stopped already did.
async fn create(
    engine: &Engine,
    payload: &CreateInstance,
    folder: &str,
) -> crate::Result<()> {
    let id = &payload.instance_id;
    if instance_rows::get_instance_by_id(id, &engine.pool)
        .await?
        .is_some()
    {
        return Ok(());
    }
    // A run stopped mid-way may have made the folder; it was free when this run picked it.
    let full = engine.directories.instances_dir().join(folder);
    if full.exists()
        && instance_rows::get_instance_by_path(folder, &engine.pool)
            .await?
            .is_none()
    {
        io::remove_dir_all(&full).await?;
    }
    crate::api::instance::create(
        engine,
        payload.name.trim().to_owned(),
        payload.game_version.clone(),
        to_engine_loader(payload.loader.clone()),
        payload.loader_version.clone(),
        payload.icon_path.clone(),
        payload.icon_config.as_ref().map(modrinth),
        InstanceLink::Unmanaged,
        Some(id.clone()),
        Some(folder.to_owned()),
    )
    .await
    .map(drop)
}

/// The compensation: a cleanup that fails dies, so the run waits as failed and a retry runs it
/// again.
async fn delete(engine: Arc<Engine>, instance_id: String, folder: String) {
    if let Err(error) = remove(&engine, &instance_id, &folder).await {
        rsfx::die(format!(
            "Could not delete the cancelled instance: {error:#}"
        ));
    }
}

/// Deletes the instance, and its folder whether or not its row is left.
async fn remove(
    engine: &Engine,
    instance_id: &str,
    folder: &str,
) -> crate::Result<()> {
    crate::api::instance::remove(engine, instance_id).await?;
    let full = engine.directories.instances_dir().join(folder);
    if full.exists()
        && instance_rows::get_instance_by_path(folder, &engine.pool)
            .await?
            .is_none()
    {
        io::remove_dir_all(&full).await?;
    }
    Ok(())
}

async fn install(
    engine: &Engine,
    instance_id: &str,
    progress: super::RunProgress,
) -> crate::Result<()> {
    let _permit = engine.installs.job_semaphore.acquire().await?;
    let context =
        crate::state::instances::commands::get_instance_launch_context(
            instance_id,
            &engine.pool,
        )
        .await?
        .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    #[cfg(test)]
    if let Some(step) = super::stub::next(instance_id) {
        return step.run().await;
    }
    let reporter = InstallProgressReporter::run(progress);
    crate::launcher::install_minecraft_with_reporter(
        &context,
        false,
        Some(reporter),
        engine,
    )
    .await
}
