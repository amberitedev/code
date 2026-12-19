//! Installs a host starts itself, as a Core does for its servers, and waits for.

use std::path::PathBuf;

use rsfx::Exit;
use rsfx::workflow::WorkflowResult;
use uuid::Uuid;

use super::Kind;
use crate::Engine;

rsfx::import!({
    ApplyShare, InstallExistingInstance, InstallFailed,
    InstallPackToExistingInstance, PackLocation, ShareVersion, WorkflowStatus
} from "@amberite/contracts/engine");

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

/// Whether a run works on the instance, a failed one waiting for a resume or a cancel included.
pub fn installing(engine: &Engine, instance_id: &str) -> bool {
    !engine.workflows.runs.for_instance(instance_id).is_empty()
}

/// Waits until no run works on the instance but failed ones, which wait for a resume or a cancel.
pub async fn idle(engine: &Engine, instance_id: &str) {
    engine
        .workflows
        .runs
        .until(|runs| {
            let working = runs.for_instance(instance_id).iter().any(|id| {
                matches!(runs.status(id), Some(WorkflowStatus::Running {}))
            });
            (!working).then_some(())
        })
        .await;
}

/// Waits until run `execution_id` finishes, or fails and waits for a resume or a cancel. Answers
/// why when it did not finish.
pub async fn settled(
    engine: &Engine,
    execution_id: &str,
) -> Result<(), String> {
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
            return Err(message(&error));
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
                return Err("The install was cancelled.".to_owned());
            }
            // Not listed yet: it has not ended.
            _ => runs.until(|runs| runs.status(execution_id).map(drop)).await,
        }
    }
}

fn message(error: &InstallFailed) -> String {
    match &error.cause.0 {
        serde_json::Value::String(cause) => cause.clone(),
        cause => cause.to_string(),
    }
}
