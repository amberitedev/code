//! `InstallPackToExistingInstance` installs a modpack over an instance that exists. It backs up
//! what the install can change first, and cancelling puts the instance back from that backup.

use std::future::ready;
use std::sync::Arc;

use rsfx::workflow::WorkflowInstance;

use super::create_modpack_instance::location;
use super::runs::{phase_details, phase_id};
use super::{Kind, RunProgress, Steps};
use crate::api::pack::install_from::CreatePackLocation;
use crate::event::InstancePayloadType;
use crate::event::emit::emit_instance;
use crate::install::recovery::{
    discard_instance_update_backup, instance_update_backup_dir,
    instance_update_backup_is_complete, prepare_instance_update_backup,
    restore_instance_update,
};
use crate::install::report::Report;
use crate::install::runner::{
    apply_post_install_edit, install_pack, instance_icon_is_replaceable,
    lock_instance, pack_backup_scope, remove_existing_pack_content,
    restore_disabled_projects,
};
use crate::install::{
    InstallPhaseDetails as Details, InstallPhaseId as Phase,
    InstallPostInstallEdit,
};
use crate::state::{InstanceLink, InstanceMetadata};
use crate::util::fetch::DownloadReason;
use crate::{Engine, ErrorKind};

rsfx::import!({
    InstallFailed, InstallPackToExistingInstance, WorkflowName, WorkflowRun,
    WorkflowStatus
} from "@amberite/contracts/engine");

/// Marks a backup an install has started changing the instance from, so a retry restores first.
const INSTALLING: &str = "installing";

impl Kind for InstallPackToExistingInstance {
    const NAME: WorkflowName = WorkflowName::InstallPackToExistingInstance;
    const MAKES_INSTANCE: bool = false;

    fn key(&self) -> String {
        self.run_id.clone()
    }

    fn instance_id(&self) -> &str {
        &self.instance_id
    }

    fn row(&self, execution_id: &str) -> WorkflowRun {
        WorkflowRun {
            execution_id: execution_id.to_owned(),
            workflow: Self::NAME,
            instance_id: Some(self.instance_id.clone()),
            title: String::new(),
            icon: None,
            status: WorkflowStatus::Running {},
            phase: phase_id(Phase::PreparingInstance),
            details: phase_details(Details::Empty),
            progress: None,
        }
    }

    async fn run(
        self,
        engine: Arc<Engine>,
        workflow: WorkflowInstance<Self>,
        steps: Steps,
    ) -> Result<(), InstallFailed> {
        let metadata = workflow
            .activity("instance", steps.step(instance(&engine, &self)))
            .await?;
        let owner = workflow.execution_id().to_owned();
        // Before `backup`: a cancel drops a step mid-way, and only a stored step compensates.
        let (undo, kept) = (Arc::clone(&engine), owner.clone());
        workflow
            .with_compensation(
                ready(Ok::<_, InstallFailed>(metadata.clone())),
                move |metadata, _| restore(undo, kept, metadata),
            )
            .await?;
        let pack = location(&self.location);
        let backup =
            backup(&engine, &owner, &metadata, &pack, steps.progress());
        workflow.activity("backup", steps.step(backup)).await?;
        let install =
            install(&engine, &owner, &metadata, pack, steps.progress());
        workflow.activity("install", steps.step(install)).await?;
        let staging = instance_update_backup_dir(&owner, &engine.directories);
        let discard =
            discard_instance_update_backup(&staging, &engine.content_store);
        workflow
            .activity("discard backup", steps.step(discard))
            .await
    }
}

/// The instance before the install, to restore it from.
async fn instance(
    engine: &Engine,
    payload: &InstallPackToExistingInstance,
) -> crate::Result<InstanceMetadata> {
    let metadata = crate::state::instances::commands::get_instance_metadata(
        &payload.instance_id,
        &engine.pool,
    )
    .await?
    .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    crate::api::instance::ensure_metadata_content_unlocked(&metadata)?;
    Ok(metadata)
}

async fn backup(
    engine: &Engine,
    owner: &str,
    metadata: &InstanceMetadata,
    pack: &CreatePackLocation,
    progress: RunProgress,
) -> crate::Result<()> {
    let _permit = engine.installs.job_semaphore.acquire().await?;
    lock_instance(&metadata.instance.id, engine).await?;
    progress.update(Phase::PreparingInstance, None, Details::Empty);
    let scope =
        pack_backup_scope(&Report::Run(progress), engine, metadata, pack)
            .await?;
    prepare_instance_update_backup(owner, metadata, Some(scope), engine)
        .await
        .map(drop)
}

/// Removes the pack the instance follows and installs the new one. A retry first puts back
/// what the try before it changed.
async fn install(
    engine: &Arc<Engine>,
    owner: &str,
    metadata: &InstanceMetadata,
    pack: CreatePackLocation,
    progress: RunProgress,
) -> crate::Result<()> {
    let _permit = engine.installs.job_semaphore.acquire().await?;
    let id = &metadata.instance.id;
    let staging = instance_update_backup_dir(owner, &engine.directories);
    let started = staging.join(INSTALLING);
    if tokio::fs::try_exists(&started).await? {
        restore_instance_update(&staging, metadata, engine).await?;
    }
    crate::util::io::write(&started, []).await?;
    lock_instance(id, engine).await?;
    #[cfg(test)]
    if let Some(step) = super::stub::next(id) {
        return step.run().await;
    }
    let edit = post_install_edit(metadata, &pack);
    engine.before_pack_update(id).await?;
    let preserve_icon = !instance_icon_is_replaceable(id, engine).await?;
    let report = Report::Run(progress);
    let disabled = remove_existing_pack_content(&report, engine, id).await?;
    install_pack(
        &report,
        pack,
        id.clone(),
        DownloadReason::Modpack,
        false,
        engine,
        false,
        preserve_icon,
    )
    .await?;
    restore_disabled_projects(id, disabled, engine).await?;
    apply_post_install_edit(id, edit, engine).await
}

/// A server's modpack keeps its name, icon and server when it moves to another version of its
/// pack, as the pack's own name and link would replace them.
fn post_install_edit(
    metadata: &InstanceMetadata,
    pack: &CreatePackLocation,
) -> Option<InstallPostInstallEdit> {
    let InstanceLink::ServerProjectModpack {
        server_project_id,
        content_project_id,
        ..
    } = &metadata.link
    else {
        return None;
    };
    let CreatePackLocation::FromVersionId {
        project_id,
        version_id,
        ..
    } = pack
    else {
        return None;
    };
    (project_id == content_project_id).then(|| InstallPostInstallEdit {
        name: Some(metadata.instance.name.clone()),
        icon_path: Some(metadata.instance.icon_path.clone()),
        link: Some(InstanceLink::ServerProjectModpack {
            server_project_id: server_project_id.clone(),
            content_project_id: content_project_id.clone(),
            content_version_id: version_id.clone(),
        }),
    })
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

/// Restores the instance from a whole backup, then deletes it. With none, the install changed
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
        emit_instance(&engine.events, id, InstancePayloadType::Edited).await?;
    }
    Ok(())
}
