//! The steps every install that makes an instance starts with. Cancelling deletes the instance,
//! unless someone put a world in it.

use std::future::ready;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::Arc;

use rsfx::workflow::WorkflowInstance;

use super::{Kind, Steps};
use crate::Engine;
use crate::feeds::emit_warning;
use crate::install::new_worlds::{forget_gathered, has_worlds};
use crate::install::runner::NewInstance;
use ::instances::{
    Instance, InstanceInstallStage, adapters::sqlite::instance_rows,
    commands::set_instance_install_stage, io,
};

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
    let (undo, owner) =
        (Arc::clone(engine), workflow.execution_id().to_owned());
    let (id, made) = (instance_id.to_owned(), folder.clone());
    workflow
        .with_compensation(ready(Ok::<_, InstallFailed>(())), move |(), _| {
            delete(undo, owner, id, made)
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
    Ok(engine.instances.free_folder(name.trim()).await?)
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
    // A run stopped mid-way may have made the folder, with nothing in it yet.
    let full = engine.directories.instances_dir().join(folder);
    if belongs_to_none(engine, folder, &full).await? {
        remove_empty(&full).await?;
    }
    NewInstance {
        name: instance.name.trim().to_owned(),
        ..instance
    }
    .create(engine, Some(id.to_owned()), Some(folder.to_owned()), stage)
    .await
    .map(drop)
}

async fn delete(
    engine: Arc<Engine>,
    owner: String,
    instance_id: String,
    folder: String,
) {
    super::cleanup("delete the cancelled instance", || {
        remove(&engine, &owner, &instance_id, &folder)
    })
    .await;
}

/// Deletes the instance with its folder. One with a world of someone's stays, not installed, and so
/// does a folder that this run did not make.
async fn remove(
    engine: &Engine,
    owner: &str,
    instance_id: &str,
    folder: &str,
) -> crate::Result<()> {
    #[cfg(any(test, feature = "testing"))]
    super::stub::removal(instance_id)?;
    // The row goes before the files. From then on only this tells the folder from someone's.
    let backups = engine.directories.install_backups_dir();
    let mark = backups.join(format!("{owner}.deleting"));
    if let Some(instance) =
        instance_rows::get_instance_by_id(instance_id, &engine.pool).await?
    {
        let root = engine.directories.instances_dir().join(&instance.path);
        if has_worlds(&root).await? {
            keep(engine, &instance, &root).await?;
            return remove_mark(&mark).await;
        }
        if instance.path == folder {
            io::create_dir_all(&backups).await?;
            io::write(&mark, []).await?;
        }
    }
    crate::api::instance::remove(engine, instance_id).await?;
    let full = engine.directories.instances_dir().join(folder);
    if belongs_to_none(engine, folder, &full).await? {
        if !tokio::fs::try_exists(&mark).await? {
            remove_empty(&full).await?;
        } else if !has_worlds(&full).await? {
            io::remove_dir_all(&full).await?;
        }
    }
    remove_mark(&mark).await
}

async fn remove_mark(mark: &Path) -> crate::Result<()> {
    match io::remove_file(mark).await {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

/// Deletes the folder at `full`, unless there is something in it: then it is someone's.
async fn remove_empty(full: &Path) -> crate::Result<()> {
    use ErrorKind::{DirectoryNotEmpty, NotADirectory};
    match io::remove_dir(full).await {
        Err(error)
            if !matches!(error.kind(), DirectoryNotEmpty | NotADirectory) =>
        {
            Err(error.into())
        }
        _ => Ok(()),
    }
}

/// Whether `folder` is there, at `full`, and no instance has it.
async fn belongs_to_none(
    engine: &Engine,
    folder: &str,
    full: &Path,
) -> crate::Result<bool> {
    Ok(full.exists()
        && instance_rows::get_instance_by_path(folder, &engine.pool)
            .await?
            .is_none())
}

async fn keep(
    engine: &Engine,
    instance: &Instance,
    root: &Path,
) -> crate::Result<()> {
    if let Err(error) = forget_gathered(root) {
        tracing::warn!("Could not delete unfinished worlds: {error}");
    }
    set_instance_install_stage(
        &instance.id,
        InstanceInstallStage::NotInstalled,
        &engine.pool,
    )
    .await?;
    ::instances::changes::instance(&engine.pool, &instance.id);
    let name = &instance.name;
    emit_warning(
        &engine.feeds,
        &format!(
            "{name} was not deleted, because it has a world that its installation did not put there. Mods may be missing, so move that world to another instance before you play it. Then you can delete {name}."
        ),
    )
    .await
}
