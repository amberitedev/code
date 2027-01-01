//! A workflow that changes an existing instance's files backs up what it can change first. A
//! cancel restores the backup, a retry of the change restores it before trying again, and the
//! workflow deletes it once the change is done.

use std::future::ready;
use std::path::PathBuf;
use std::sync::Arc;

use rsfx::workflow::WorkflowInstance;

use super::{Kind, Steps};
use crate::install::recovery::{
    discard_instance_update_backup, instance_update_backup_dir,
    instance_update_backup_is_complete, prepare_instance_update_backup,
    restore_instance_update, restore_to_its_end,
};
use crate::install::runner::lock_instance;
use crate::state::InstanceMetadata;
use crate::{Engine, ErrorKind};

rsfx::import!({ InstallFailed, WorkflowStatus } from "@amberite/contracts/engine");

/// Marks a backup a change has started from, so a retry restores first.
const CHANGING: &str = "changing";

/// Registers the cleanup that puts the instance back as `metadata` holds it. Before the backup:
/// a cancel drops a step mid-way, and only a stored step compensates.
pub(super) async fn guard<K: Kind>(
    engine: &Arc<Engine>,
    workflow: &WorkflowInstance<K>,
    metadata: &InstanceMetadata,
) -> Result<(), InstallFailed> {
    let (undo, owner) =
        (Arc::clone(engine), workflow.execution_id().to_owned());
    workflow
        .with_compensation(
            ready(Ok::<_, InstallFailed>(metadata.clone())),
            move |metadata, _| restore(undo, owner, metadata),
        )
        .await
        .map(drop)
}

/// Marks that run `owner` began on its instance. One left behind belongs to no listed run.
fn begun(owner: &str, engine: &Engine) -> PathBuf {
    engine
        .directories
        .install_backups_dir()
        .join(format!("{owner}.begun"))
}

/// Lets run `owner` begin on the instance, or answers the run that began before it and is still
/// going, which a restart can wake second. Refuses while that one failed and waits: retrying or
/// cancelling it undoes its changes, over what this one would change.
pub(super) async fn begin(
    engine: &Engine,
    instance_id: &str,
    owner: &str,
) -> crate::Result<Option<String>> {
    let mark = begun(owner, engine);
    if tokio::fs::try_exists(&mark).await? {
        return Ok(None);
    }
    let runs = &engine.workflows.runs;
    for run in runs.for_instance(instance_id) {
        if run == owner || !tokio::fs::try_exists(begun(&run, engine)).await? {
            continue;
        }
        match runs.status(&run) {
            Some(WorkflowStatus::Running {}) => return Ok(Some(run)),
            Some(WorkflowStatus::Failed { .. }) => {
                return Err(ErrorKind::InstallPaused.into());
            }
            None => {}
        }
    }
    crate::util::io::create_dir_all(engine.directories.install_backups_dir())
        .await?;
    crate::util::io::write(mark, []).await?;
    Ok(None)
}

/// Lets another run begin on the instance: `owner` finished, or put back what it changed.
pub(super) async fn end(engine: &Engine, owner: &str) -> crate::Result<()> {
    crate::util::io::before_change();
    match tokio::fs::remove_file(begun(owner, engine)).await {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            Err(error.into())
        }
        _ => Ok(()),
    }
}

/// Backs up `scope`, the instance paths the change can write, never its worlds.
pub(super) async fn take(
    engine: &Engine,
    owner: &str,
    metadata: &InstanceMetadata,
    scope: Vec<String>,
) -> crate::Result<()> {
    prepare_instance_update_backup(owner, metadata, Some(scope), engine)
        .await
        .map(drop)
}

/// Starts the change: restores the backup when a try before this one started, and refuses an
/// instance whose game is open.
pub(super) async fn start_change(
    engine: &Arc<Engine>,
    owner: &str,
    metadata: &InstanceMetadata,
) -> crate::Result<()> {
    let staging = instance_update_backup_dir(owner, &engine.directories);
    let started = staging.join(CHANGING);
    if tokio::fs::try_exists(&started).await? {
        restore_to_its_end(staging, metadata, engine).await?;
    }
    crate::util::io::write(&started, []).await?;
    lock_instance(&metadata.instance.id, engine).await
}

/// Deletes the backup once the change is done.
pub(super) async fn discard<K: Kind>(
    engine: &Engine,
    workflow: &WorkflowInstance<K>,
    instance_id: &str,
    steps: &Steps,
) -> Result<(), InstallFailed> {
    let staging = instance_update_backup_dir(
        workflow.execution_id(),
        &engine.directories,
    );
    let discard = discard_instance_update_backup(&staging, instance_id, engine);
    workflow
        .activity("discard backup", steps.step(discard))
        .await
}

async fn restore(
    engine: Arc<Engine>,
    owner: String,
    metadata: InstanceMetadata,
) {
    super::cleanup("put the instance back from its backup", || {
        put_back(&engine, &owner, &metadata)
    })
    .await;
}

/// Restores the instance from a whole backup, then deletes it. With none, the change touched
/// nothing but the instance's stage, or it finished and deleted its backup.
async fn put_back(
    engine: &Engine,
    owner: &str,
    metadata: &InstanceMetadata,
) -> crate::Result<()> {
    let id = &metadata.instance.id;
    let staging = instance_update_backup_dir(owner, &engine.directories);
    let exists = crate::state::get_instance(id, &engine.pool)
        .await?
        .is_some();
    if exists {
        if instance_update_backup_is_complete(&staging).await? {
            restore_instance_update(&staging, metadata, engine).await?;
        } else {
            crate::state::instances::commands::set_instance_install_stage(
                id,
                metadata.instance.install_stage,
                &engine.pool,
            )
            .await?;
        }
    }
    discard_instance_update_backup(&staging, id, engine).await?;
    if exists {
        crate::changes::instance(&engine.pool, id);
    }
    Ok(())
}
