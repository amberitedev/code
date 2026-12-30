//! The steps every install that makes an instance starts with. Cancelling deletes the instance.

use std::future::ready;
use std::sync::Arc;

use rsfx::workflow::WorkflowInstance;

use super::{Kind, Steps};
use crate::Engine;
use crate::install::runner::NewInstance;
use crate::state::InstanceInstallStage;
use crate::state::instances::adapters::sqlite::instance_rows;
use crate::util::io;

rsfx::import!({ InstallFailed } from "@amberite/contracts/engine");

/// Picks a free folder for `instance`, registers the cleanup that deletes it, then creates it in
/// that folder. `stage` is `PackInstalling` when the run puts files in it next: synced options
/// leave it alone until they are in.
pub(super) async fn make<K: Kind>(
    engine: &Arc<Engine>,
    workflow: &WorkflowInstance<K>,
    steps: &Steps,
    instance_id: &str,
    instance: NewInstance,
    stage: InstanceInstallStage,
) -> Result<(), InstallFailed> {
    let folder = workflow
        .activity("folder", steps.step(free_folder(engine, &instance.name)))
        .await?;
    // Before `create`: a cancel drops a step mid-way, and only a stored step compensates.
    let (undo, id, kept) =
        (Arc::clone(engine), instance_id.to_owned(), folder.clone());
    workflow
        .with_compensation(ready(Ok::<_, InstallFailed>(())), move |(), _| {
            delete(undo, id, kept)
        })
        .await?;
    workflow
        .activity(
            "create",
            steps.step(create(engine, instance_id, &folder, instance, stage)),
        )
        .await
}

async fn free_folder(engine: &Engine, name: &str) -> crate::Result<String> {
    engine.instances.free_folder(name.trim()).await
}

/// Creates the instance in the folder this run picked, unless a run that stopped already did.
async fn create(
    engine: &Engine,
    id: &str,
    folder: &str,
    instance: NewInstance,
    stage: InstanceInstallStage,
) -> crate::Result<()> {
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
    NewInstance {
        name: instance.name.trim().to_owned(),
        ..instance
    }
    .create(engine, Some(id.to_owned()), Some(folder.to_owned()), stage)
    .await
    .map(drop)
}

async fn delete(engine: Arc<Engine>, instance_id: String, folder: String) {
    super::cleanup("delete the cancelled instance", || {
        remove(&engine, &instance_id, &folder)
    })
    .await;
}

/// Deletes the instance, and its folder whether or not its row is left.
async fn remove(
    engine: &Engine,
    instance_id: &str,
    folder: &str,
) -> crate::Result<()> {
    #[cfg(any(test, feature = "testing"))]
    super::stub::removal(instance_id)?;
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
