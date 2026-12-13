//! `CreateInstance`: makes the instance, then installs Minecraft and its loader into it.
//! Cancelling deletes the instance.

use std::future::Future;
use std::sync::{Arc, Weak};

use rsfx::workflow::{WorkflowEngine, WorkflowInstance};

use super::runs::{Runs, wire};
use crate::install::control::{CURRENT_INSTALL, InstallControl};
use crate::install::{
    InstallPhaseDetails as Details, InstallPhaseId as Phase,
    InstallProgressReporter,
};
use crate::rpc::shared::{modrinth, to_engine_loader};
use crate::state::InstanceLink;
use crate::state::instances::adapters::sqlite::instance_rows;
use crate::{Engine, ErrorKind};

rsfx::import!({
    CreateInstance, InstallFailed, WorkflowName, WorkflowRun, WorkflowStatus
} from "@amberite/contracts/engine");

pub(super) async fn register(workflows: &WorkflowEngine, engine: Weak<Engine>) {
    workflows
        .register(
            |payload: &CreateInstance| payload.instance_id.clone(),
            move |payload, workflow| {
                let engine = engine.clone();
                async move {
                    // An engine dropped mid-run stores nothing, so the next one replays it.
                    let Some(engine) = engine.upgrade() else {
                        return std::future::pending().await;
                    };
                    run(engine, payload, workflow).await
                }
            },
        )
        .await;
}

pub(super) fn row(execution_id: &str, payload: &CreateInstance) -> WorkflowRun {
    WorkflowRun {
        execution_id: execution_id.to_owned(),
        workflow: WorkflowName::CreateInstance,
        instance_id: Some(payload.instance_id.clone()),
        title: payload.name.trim().to_owned(),
        icon: payload.icon_path.clone(),
        status: WorkflowStatus::Running {},
        phase: wire(&Phase::PreparingInstance),
        details: wire(&Details::Instance {
            name: payload.name.trim().to_owned(),
        }),
        progress: None,
    }
}

async fn run(
    engine: Arc<Engine>,
    payload: CreateInstance,
    workflow: WorkflowInstance<CreateInstance>,
) -> Result<(), InstallFailed> {
    let runs = &engine.workflows.runs;
    let id = workflow.execution_id().to_owned();
    runs.begin(row(&id, &payload));
    let instance_id = payload.instance_id.clone();

    let create =
        workflow.activity("create", step(runs, &id, create(&engine, &payload)));
    let undo = Arc::clone(&engine);
    workflow
        .with_compensation(create, move |(), _| async move {
            if let Err(error) =
                crate::api::instance::remove(&undo, &instance_id).await
            {
                tracing::warn!(
                    "Could not delete a cancelled instance: {error:#}"
                );
            }
        })
        .await?;

    let progress = runs.progress(&id);
    progress.update(
        Phase::DownloadingMinecraft,
        None,
        Details::Minecraft {
            game_version: payload.game_version.clone(),
            loader: to_engine_loader(payload.loader.clone()),
        },
    );
    let install = install(&engine, &payload.instance_id, progress);
    workflow.activity("install", step(runs, &id, install)).await
}

/// Creates the instance with the id the caller picked, unless a run that stopped already did.
async fn create(
    engine: &Engine,
    payload: &CreateInstance,
) -> crate::Result<()> {
    let id = &payload.instance_id;
    if instance_rows::get_instance_by_id(id, &engine.pool)
        .await?
        .is_some()
    {
        return Ok(());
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
        None,
    )
    .await
    .map(drop)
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
    let reporter = InstallProgressReporter::run(progress);
    crate::launcher::install_minecraft_with_reporter(
        &context,
        false,
        Some(reporter),
        engine,
    )
    .await
}

/// An install step, as an install job ran it, failing with the phase it reached.
fn step<T>(
    runs: &Runs,
    execution_id: &str,
    work: impl Future<Output = crate::Result<T>> + Send,
) -> impl Future<Output = Result<T, InstallFailed>> + Send {
    let (runs, execution_id) = (runs.clone(), execution_id.to_owned());
    async move {
        CURRENT_INSTALL
            .scope(InstallControl::running(), work)
            .await
            .map_err(|error| {
                tracing::warn!("Install step failed: {error:#}");
                InstallFailed {
                    phase: runs.phase(&execution_id),
                    kind: crate::rpc::failure_kind(&error),
                    cause: crate::rpc::shared::cause(&error),
                }
            })
    }
}
