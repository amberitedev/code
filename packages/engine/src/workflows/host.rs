//! Installs a host starts itself, as a Core does for its servers, and waits for.

use std::future::Future;
use std::path::PathBuf;
use std::time::Duration;

use rsfx::Exit;
use rsfx::workflow::WorkflowResult;
use uuid::Uuid;

use super::{Kind, Runs};
use crate::Engine;

rsfx::import!({
    ApplyShare, InstallExistingInstance, InstallFailed,
    InstallPackToExistingInstance, PackLocation, ShareVersion, WorkflowName,
    WorkflowStatus
} from "@amberite/contracts/engine");

/// How long [`cancel`] waits: a cleanup gives up on its own well before.
const CLEANUP_TIMEOUT: Duration = Duration::from_secs(30);

/// Installs Minecraft for an existing instance, or reinstalls it with `force`. Answers the run's
/// execution id.
pub async fn install_existing_instance(
    engine: &Engine,
    instance_id: &str,
    force: bool,
) -> crate::Result<String> {
    start(
        engine,
        InstallExistingInstance {
            run_id: Uuid::new_v4().to_string(),
            instance_id: instance_id.to_owned(),
            force,
        },
    )
    .await
}

/// Installs the `.mrpack` at `path` over an existing instance. Answers the run's execution id.
pub async fn install_pack_file(
    engine: &Engine,
    instance_id: &str,
    path: PathBuf,
) -> crate::Result<String> {
    start(
        engine,
        InstallPackToExistingInstance {
            run_id: Uuid::new_v4().to_string(),
            instance_id: instance_id.to_owned(),
            location: PackLocation::FromFile {
                path: path.to_string_lossy().into_owned(),
            },
        },
    )
    .await
}

/// Applies the latest version of share `shared_instance_id` to an instance that follows it as one
/// more member. Answers the run's execution id.
pub async fn apply_followed_share(
    engine: &Engine,
    instance_id: &str,
    shared_instance_id: &str,
) -> crate::Result<String> {
    start(
        engine,
        ApplyShare {
            run_id: Uuid::new_v4().to_string(),
            instance_id: instance_id.to_owned(),
            share: ShareVersion::Followed {
                shared_instance_id: shared_instance_id.to_owned(),
            },
        },
    )
    .await
}

async fn start<K: Kind>(engine: &Engine, payload: K) -> crate::Result<String> {
    engine.workflows.begin(engine, &payload).await?;
    Ok(engine.workflows.engine.execute_discard(payload).await)
}

/// Whether a run or a repair works on the instance, a failed run waiting for a resume or a cancel
/// included.
pub fn installing(engine: &Engine, instance_id: &str) -> bool {
    let runs = &engine.workflows.runs;
    !runs.for_instance(instance_id).is_empty() || runs.is_repairing(instance_id)
}

/// Waits until nothing works on the instance but failed runs, which wait for a resume or a cancel.
pub async fn idle(engine: &Engine, instance_id: &str) {
    let runs = &engine.workflows.runs;
    while working(runs, instance_id) || runs.is_repairing(instance_id) {
        runs.until(|runs| (!working(runs, instance_id)).then_some(()))
            .await;
        runs.repaired(instance_id).await;
    }
}

fn working(runs: &Runs, instance_id: &str) -> bool {
    runs.for_instance(instance_id)
        .iter()
        .any(|id| matches!(runs.status(id), Some(WorkflowStatus::Running {})))
}

/// Runs `work` once the instance is [`idle`]. A run that starts meanwhile waits for it to end.
pub async fn between<T>(
    engine: &Engine,
    instance_id: &str,
    work: impl Future<Output = T>,
) -> T {
    let mut work = Box::pin(work);
    loop {
        idle(engine, instance_id).await;
        let turn = async {
            // One that started since waits for this turn to end, or cleans up outside of its own.
            if working(&engine.workflows.runs, instance_id) {
                return None;
            }
            Some(work.as_mut().await)
        };
        if let Some(answer) =
            engine.instance_locks.install(instance_id, turn).await
        {
            return answer;
        }
    }
}

/// The execution id of the run applying a share to the instance, a failed one included.
pub fn applying_share(engine: &Engine, instance_id: &str) -> Option<String> {
    engine
        .workflows
        .runs
        .find(instance_id, WorkflowName::ApplyShare)
}

/// The execution id of the run installing Minecraft for the instance, a failed one included.
pub fn installing_minecraft(
    engine: &Engine,
    instance_id: &str,
) -> Option<String> {
    engine
        .workflows
        .runs
        .find(instance_id, WorkflowName::InstallExistingInstance)
}

/// Why a run did not finish.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum Unfinished {
    /// It failed and waits for a resume or a cancel.
    #[error("{0}")]
    Failed(String),
    #[error("The install was cancelled.")]
    Cancelled,
}

/// Waits until run `execution_id` finishes, or fails and waits for a resume or a cancel.
pub async fn settled(
    engine: &Engine,
    execution_id: &str,
) -> Result<(), Unfinished> {
    let runs = &engine.workflows.runs;
    loop {
        let failed = runs
            .until(|runs| match runs.status(execution_id) {
                Some(WorkflowStatus::Running {}) => None,
                Some(WorkflowStatus::Failed { error }) => Some(Some(error)),
                None => Some(None),
            })
            .await;
        if let Some(error) = failed {
            return Err(Unfinished::Failed(message(&error)));
        }
        // Every kind ends with `()` or `InstallFailed`, so any of them reads the result.
        match engine
            .workflows
            .engine
            .poll::<InstallExistingInstance>(execution_id)
            .await
        {
            Some(WorkflowResult::Complete {
                exit: Exit::Success { .. },
            }) => return Ok(()),
            Some(WorkflowResult::Complete { .. }) => {
                return Err(Unfinished::Cancelled);
            }
            // Not listed yet: it has not ended.
            _ => runs.until(|runs| runs.status(execution_id).map(drop)).await,
        }
    }
}

/// Waits until failed run `execution_id` is resumed or cancelled.
pub async fn resumed(engine: &Engine, execution_id: &str) {
    engine
        .workflows
        .runs
        .until(|runs| {
            let status = runs.status(execution_id);
            (!matches!(status, Some(WorkflowStatus::Failed { .. })))
                .then_some(())
        })
        .await;
}

/// Cancels run `execution_id` and waits until it put back what it changed. A cleanup that keeps
/// failing leaves the run waiting for another cancel.
pub async fn cancel(engine: &Engine, execution_id: &str) {
    engine.workflows.engine.interrupt_unsafe(execution_id).await;
    let gone = engine
        .workflows
        .runs
        .until(|runs| runs.status(execution_id).is_none().then_some(()));
    if rsfx::clock::timeout(CLEANUP_TIMEOUT, gone).await.is_err() {
        tracing::warn!(execution_id, "A cancelled install is not cleaned up");
    }
}

fn message(error: &InstallFailed) -> String {
    match &error.cause.0 {
        serde_json::Value::String(cause) => cause.clone(),
        cause => cause.to_string(),
    }
}
