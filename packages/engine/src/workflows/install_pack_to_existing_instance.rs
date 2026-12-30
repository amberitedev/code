//! `InstallPackToExistingInstance` installs a modpack over an instance that exists. It backs up
//! what the install can change first, and cancelling puts the instance back from that backup.

use std::sync::Arc;

use rsfx::workflow::WorkflowInstance;

use super::create_modpack_instance::location;
use super::runs::{phase_details, phase_id};
use super::{Kind, RunProgress, Steps, backup};
use crate::api::pack::install_from::CreatePackLocation;
use crate::install::new_worlds::NewWorlds;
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
        backup::guard(&engine, &workflow, &metadata).await?;
        let owner = workflow.execution_id().to_owned();
        let pack = location(&self.location);
        let take =
            take_backup(&engine, &owner, &metadata, &pack, steps.progress());
        workflow.activity("backup", steps.step(take)).await?;
        let install =
            install(&engine, &owner, &metadata, pack, steps.progress());
        workflow.activity("install", steps.step(install)).await?;
        backup::discard(&engine, &workflow, &metadata.instance.id, &steps).await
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

async fn take_backup(
    engine: &Engine,
    owner: &str,
    metadata: &InstanceMetadata,
    pack: &CreatePackLocation,
    progress: RunProgress,
) -> crate::Result<()> {
    engine
        .installs
        .run(async {
            lock_instance(&metadata.instance.id, engine).await?;
            progress.update(Phase::PreparingInstance, None, Details::Empty);
            let scope =
                pack_backup_scope(&progress, engine, metadata, pack).await?;
            backup::take(engine, owner, metadata, scope).await
        })
        .await
}

/// Removes the pack the instance follows and installs the new one.
async fn install(
    engine: &Arc<Engine>,
    owner: &str,
    metadata: &InstanceMetadata,
    pack: CreatePackLocation,
    progress: RunProgress,
) -> crate::Result<()> {
    engine
        .installs
        .run(async {
            let id = &metadata.instance.id;
            backup::start_change(engine, owner, metadata).await?;
            #[cfg(any(test, feature = "testing"))]
            if let Some(step) = super::stub::next(id) {
                return step.run().await;
            }
            let edit = post_install_edit(metadata, &pack);
            engine.before_pack_update(id).await?;
            let preserve_icon =
                !instance_icon_is_replaceable(id, engine).await?;
            let disabled =
                remove_existing_pack_content(&progress, engine, id).await?;
            let worlds = NewWorlds::of(engine, id).await?;
            install_pack(
                &progress,
                pack,
                id.clone(),
                DownloadReason::Modpack,
                false,
                engine,
                false,
                preserve_icon,
                &worlds,
            )
            .await?;
            restore_disabled_projects(id, disabled, engine).await?;
            apply_post_install_edit(id, edit, engine).await?;
            worlds.move_in(engine).await
        })
        .await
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
