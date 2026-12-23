//! A workflow that changes an existing instance's files backs up what it can change first. A
//! cancel restores the backup, a retry of the change restores it before trying again, and the
//! workflow deletes it once the change is done.

use std::future::ready;
use std::sync::Arc;

use rsfx::workflow::WorkflowInstance;

use super::{Kind, Steps};
use crate::install::recovery::{
    discard_instance_update_backup, instance_update_backup_dir,
    instance_update_backup_is_complete, prepare_instance_update_backup,
    restore_instance_update,
};
use crate::install::runner::lock_instance;
use crate::state::InstanceMetadata;
use crate::{Engine, ErrorKind};

rsfx::import!({ InstallFailed } from "@amberite/contracts/engine");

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

/// Refuses run `owner` while another run on the instance still has its backup: retrying or
/// cancelling that one restores it, over what this one would change. A run that waited for the
/// instance's lock finds out only here that the one before it failed.
pub(super) async fn refuse_other(
    engine: &Engine,
    instance_id: &str,
    owner: &str,
) -> crate::Result<()> {
    for run in engine.workflows.runs.for_instance(instance_id) {
        let staging = instance_update_backup_dir(&run, &engine.directories);
        if run != owner && instance_update_backup_is_complete(&staging).await? {
            return Err(ErrorKind::InstallPaused.into());
        }
    }
    Ok(())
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
    engine: &Engine,
    owner: &str,
    metadata: &InstanceMetadata,
) -> crate::Result<()> {
    let staging = instance_update_backup_dir(owner, &engine.directories);
    let started = staging.join(CHANGING);
    if tokio::fs::try_exists(&started).await? {
        restore_instance_update(&staging, metadata, engine).await?;
    }
    crate::util::io::write(&started, []).await?;
    lock_instance(&metadata.instance.id, engine).await
}

/// Deletes the backup once the change is done.
pub(super) async fn discard<K: Kind>(
    engine: &Engine,
    workflow: &WorkflowInstance<K>,
    steps: &Steps,
) -> Result<(), InstallFailed> {
    let staging = instance_update_backup_dir(
        workflow.execution_id(),
        &engine.directories,
    );
    let discard =
        discard_instance_update_backup(&staging, &engine.content_store);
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
    discard_instance_update_backup(&staging, &engine.content_store).await?;
    if exists {
        crate::changes::instance(engine, id);
    }
    Ok(())
}
