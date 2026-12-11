use path_util::SafeRelativeUtf8UnixPathBuf;
use rsfx::import;
use rsfx::rpc::{Rpc, RpcContext, RpcServerBuilder};

use super::engine_rpcs::{
    AddProjectFromVersion, CheckProjectInstalled, CountLinkedModpackContent,
    GetLinkedModpack, InstallModpack, InstallProjectWithDependencies,
    ListContentItems, ListDependencyContentItems, ListInstallCandidates,
    ListInstalledProjectIds, ListInstanceProjects, ListLinkedModpackContent,
    ListPackExportCandidates, RefreshContentUpdates, RemoveProject,
    RepairContent, RepairModpack, SetProjectLocked, SetSide, SetSidesUnlocked,
    SwitchProjectVersion, SyncContentFiles, ToggleProject, UnlinkModpack,
    UpdateModpackVersion, UpdateProject,
};
use super::shared::{from_wire, modrinth, to_engine_project_type, to_wire};
use super::{
    EngineError, EngineRpcs, Handlers, failed, inside_instance, invalid,
    invalid_input, unary,
};
use crate::{
    Engine, instance,
    state::{self, ContentItem, InstanceLink},
};

import!({
    CacheBehaviour, ContentSide, DownloadReason, InstallJobSnapshot, ResolveContentPlan,
} from "@amberite/contracts/engine");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    unary!(
        builder,
        rpc,
        [
            list_instance_projects,
            list_installed_project_ids,
            check_project_installed,
            list_install_candidates,
            list_content_items,
            refresh_content_updates,
            sync_content_files,
            list_dependency_content_items,
            get_linked_modpack,
            list_linked_modpack_content,
            count_linked_modpack_content,
            add_project_from_version,
            install_project_with_dependencies,
            update_project,
            switch_project_version,
            toggle_project,
            set_project_locked,
            remove_project,
            install_modpack,
            update_modpack_version,
            unlink_modpack,
            repair_modpack,
            list_pack_export_candidates,
            set_side,
            set_sides_unlocked,
            repair_content,
        ]
    )
}

type Answer<R> = Result<<R as Rpc>::Success, EngineError>;

impl Handlers {
    async fn list_instance_projects(
        &self,
        ListInstanceProjects {
            instance_id,
            cache_behaviour,
        }: ListInstanceProjects,
        call: RpcContext,
    ) -> Answer<ListInstanceProjects> {
        self.instance(&call, &instance_id).await?;
        let behaviour = behaviour(cache_behaviour.as_ref())?;
        let projects =
            instance::get_projects(&self.engine, &instance_id, behaviour)
                .await
                .map_err(failed)?;
        let projects: std::collections::HashMap<_, _> =
            projects.into_iter().collect();
        to_wire(&projects)
    }

    async fn list_installed_project_ids(
        &self,
        ListInstalledProjectIds { instance_id }: ListInstalledProjectIds,
        call: RpcContext,
    ) -> Answer<ListInstalledProjectIds> {
        self.instance(&call, &instance_id).await?;
        instance::get_installed_project_ids(&self.engine, &instance_id)
            .await
            .map_err(failed)
    }

    async fn check_project_installed(
        &self,
        CheckProjectInstalled {
            instance_id,
            project_id,
        }: CheckProjectInstalled,
        call: RpcContext,
    ) -> Answer<CheckProjectInstalled> {
        self.instance(&call, &instance_id).await?;
        let projects =
            instance::get_projects(&self.engine, &instance_id, None).await;
        Ok(projects.is_ok_and(|projects| {
            projects.iter().any(|project| {
                project
                    .metadata
                    .as_ref()
                    .is_some_and(|metadata| metadata.project_id == project_id)
            })
        }))
    }

    async fn list_install_candidates(
        &self,
        ListInstallCandidates {
            project_id,
            project_type,
            targets,
        }: ListInstallCandidates,
        call: RpcContext,
    ) -> Answer<ListInstallCandidates> {
        self.host(&call).await?;
        let targets = targets
            .into_iter()
            .map(|target| state::InstanceInstallTarget {
                game_version: target.game_version,
                loader: target.loader,
            })
            .collect();
        let candidates = instance::get_install_candidates(
            &self.engine,
            &project_id,
            to_engine_project_type(project_type),
            targets,
        )
        .await
        .map_err(failed)?;
        to_wire(&candidates)
    }

    async fn list_content_items(
        &self,
        ListContentItems {
            instance_id,
            cache_behaviour,
        }: ListContentItems,
        call: RpcContext,
    ) -> Answer<ListContentItems> {
        self.instance(&call, &instance_id).await?;
        let behaviour = behaviour(cache_behaviour.as_ref())?;
        let items =
            instance::get_content_items(&self.engine, &instance_id, behaviour)
                .await
                .map_err(failed)?;
        to_wire(&without_host_paths(&self.engine, items))
    }

    async fn refresh_content_updates(
        &self,
        RefreshContentUpdates { instance_id }: RefreshContentUpdates,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        instance::refresh_content_updates(&self.engine, &instance_id)
            .await
            .map_err(failed)
    }

    async fn sync_content_files(
        &self,
        SyncContentFiles { instance_id }: SyncContentFiles,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        instance::sync_content_files(&self.engine, &instance_id)
            .await
            .map(drop)
            .map_err(failed)
    }

    async fn list_dependency_content_items(
        &self,
        ListDependencyContentItems {
            dependencies,
            cache_behaviour,
        }: ListDependencyContentItems,
        call: RpcContext,
    ) -> Answer<ListDependencyContentItems> {
        self.host(&call).await?;
        let behaviour = behaviour(cache_behaviour.as_ref())?;
        let dependencies = dependencies
            .iter()
            .map(from_wire)
            .collect::<Result<_, _>>()?;
        let items = instance::get_dependencies_as_content_items(
            &self.engine,
            dependencies,
            behaviour,
        )
        .await
        .map_err(failed)?;
        to_wire(&items)
    }

    async fn get_linked_modpack(
        &self,
        GetLinkedModpack {
            instance_id,
            cache_behaviour,
        }: GetLinkedModpack,
        call: RpcContext,
    ) -> Answer<GetLinkedModpack> {
        self.instance(&call, &instance_id).await?;
        let behaviour = behaviour(cache_behaviour.as_ref())?;
        let info = instance::get_linked_modpack_info(
            &self.engine,
            &instance_id,
            behaviour,
        )
        .await
        .map_err(failed)?;
        to_wire(&info)
    }

    async fn list_linked_modpack_content(
        &self,
        ListLinkedModpackContent {
            instance_id,
            cache_behaviour,
        }: ListLinkedModpackContent,
        call: RpcContext,
    ) -> Answer<ListLinkedModpackContent> {
        self.instance(&call, &instance_id).await?;
        let behaviour = behaviour(cache_behaviour.as_ref())?;
        let items = instance::get_linked_modpack_content(
            &self.engine,
            &instance_id,
            behaviour,
        )
        .await
        .map_err(failed)?;
        to_wire(&without_host_paths(&self.engine, items))
    }

    async fn count_linked_modpack_content(
        &self,
        CountLinkedModpackContent { instance_id }: CountLinkedModpackContent,
        call: RpcContext,
    ) -> Answer<CountLinkedModpackContent> {
        self.instance(&call, &instance_id).await?;
        let counts = instance::get_linked_modpack_content_counts(
            &self.engine,
            &instance_id,
        )
        .await
        .map_err(failed)?;
        to_wire(&counts)
    }

    async fn add_project_from_version(
        &self,
        AddProjectFromVersion {
            instance_id,
            version_id,
            reason,
            dependent_on_version_id,
        }: AddProjectFromVersion,
        call: RpcContext,
    ) -> Answer<AddProjectFromVersion> {
        self.instance(&call, &instance_id).await?;
        instance::add_project_from_version(
            &self.engine,
            &instance_id,
            &version_id,
            from_wire(&reason)?,
            dependent_on_version_id,
        )
        .await
        .map_err(failed)
    }

    async fn install_project_with_dependencies(
        &self,
        InstallProjectWithDependencies {
            instance_id,
            project_id,
            version_id,
            content_type,
            selected,
        }: InstallProjectWithDependencies,
        call: RpcContext,
    ) -> Result<ResolveContentPlan, EngineError> {
        self.instance(&call, &instance_id).await?;
        let request = instance::InstallProjectWithDependenciesRequest {
            project_id,
            version_id,
            content_type: modrinth(&content_type),
            selected: selected.as_ref().map(modrinth).unwrap_or_default(),
        };
        let plan = instance::install_project_with_dependencies(
            &self.engine,
            &instance_id,
            request,
        )
        .await
        .map_err(invalid)?;
        Ok(modrinth(&plan))
    }

    async fn update_project(
        &self,
        UpdateProject {
            instance_id,
            project_path,
        }: UpdateProject,
        call: RpcContext,
    ) -> Answer<UpdateProject> {
        self.instance(&call, &instance_id).await?;
        let path = inside_instance(&project_path)?;
        instance::update_project(&self.engine, &instance_id, path, None)
            .await
            .map_err(failed)
    }

    async fn switch_project_version(
        &self,
        SwitchProjectVersion {
            instance_id,
            project_path,
            version_id,
        }: SwitchProjectVersion,
        call: RpcContext,
    ) -> Answer<SwitchProjectVersion> {
        self.instance(&call, &instance_id).await?;
        instance::switch_project_version_with_dependencies(
            &self.engine,
            &instance_id,
            inside_instance(&project_path)?,
            &version_id,
        )
        .await
        .map_err(failed)
    }

    async fn toggle_project(
        &self,
        ToggleProject {
            instance_id,
            project_path,
            desired_enabled,
        }: ToggleProject,
        call: RpcContext,
    ) -> Answer<ToggleProject> {
        self.instance(&call, &instance_id).await?;
        instance::toggle_disable_project(
            &self.engine,
            &instance_id,
            inside_instance(&project_path)?,
            desired_enabled,
        )
        .await
        .map_err(failed)
    }

    async fn set_project_locked(
        &self,
        SetProjectLocked {
            instance_id,
            project_path,
            locked,
        }: SetProjectLocked,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        instance::set_project_locked(
            &self.engine,
            &instance_id,
            inside_instance(&project_path)?,
            locked,
        )
        .await
        .map_err(failed)
    }

    async fn remove_project(
        &self,
        RemoveProject {
            instance_id,
            project_path,
        }: RemoveProject,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        let path = inside_instance(&project_path)?;
        instance::remove_project(&self.engine, &instance_id, path)
            .await
            .map_err(failed)
    }

    async fn install_modpack(
        &self,
        InstallModpack {
            instance_id,
            project_id,
            version_id,
        }: InstallModpack,
        call: RpcContext,
    ) -> Result<InstallJobSnapshot, EngineError> {
        self.instance(&call, &instance_id).await?;
        let job = instance::install_modrinth_modpack(
            &self.engine,
            &instance_id,
            &project_id,
            &version_id,
        )
        .await
        .map_err(failed)?;
        to_wire(&job)
    }

    async fn update_modpack_version(
        &self,
        UpdateModpackVersion {
            instance_id,
            version_id,
        }: UpdateModpackVersion,
        call: RpcContext,
    ) -> Result<InstallJobSnapshot, EngineError> {
        self.instance(&call, &instance_id).await?;
        self.follows_modrinth_pack(&instance_id).await?;
        let job = instance::update_managed_modrinth_version(
            &self.engine,
            &instance_id,
            &version_id,
        )
        .await
        .map_err(failed)?;
        to_wire(&job)
    }

    async fn unlink_modpack(
        &self,
        UnlinkModpack { instance_id }: UnlinkModpack,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        let edit = state::EditInstance {
            link: Some(InstanceLink::Unmanaged),
            ..Default::default()
        };
        instance::edit(&self.engine, &instance_id, edit)
            .await
            .map(drop)
            .map_err(failed)
    }

    async fn repair_modpack(
        &self,
        RepairModpack { instance_id }: RepairModpack,
        call: RpcContext,
    ) -> Result<InstallJobSnapshot, EngineError> {
        self.instance(&call, &instance_id).await?;
        self.follows_modrinth_pack(&instance_id).await?;
        let job = instance::repair_managed_modrinth(&self.engine, &instance_id)
            .await
            .map_err(failed)?;
        to_wire(&job)
    }

    async fn list_pack_export_candidates(
        &self,
        ListPackExportCandidates {
            instance_id,
            parent,
        }: ListPackExportCandidates,
        call: RpcContext,
    ) -> Answer<ListPackExportCandidates> {
        self.instance(&call, &instance_id).await?;
        let parent = parent
            .map(SafeRelativeUtf8UnixPathBuf::try_from)
            .transpose()
            .map_err(|_| {
                invalid_input("The parent is not a folder in the instance")
            })?;
        let candidates = instance::get_pack_export_candidates_for_parent(
            &self.engine,
            &instance_id,
            parent,
        )
        .await
        .map_err(failed)?;
        to_wire(&candidates)
    }

    async fn set_side(
        &self,
        SetSide {
            instance_id,
            project_path,
            side,
            enabled,
        }: SetSide,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        let side = match side {
            ContentSide::Server => instance::ContentSide::Server,
            ContentSide::Player => instance::ContentSide::Player,
        };
        instance::set_content_side(
            &self.engine,
            &instance_id,
            &project_path,
            side,
            enabled,
        )
        .await
        .map_err(invalid)
    }

    async fn set_sides_unlocked(
        &self,
        SetSidesUnlocked {
            instance_id,
            project_path,
            unlocked,
        }: SetSidesUnlocked,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        instance::set_content_sides_unlocked(
            &self.engine,
            &instance_id,
            &project_path,
            unlocked,
        )
        .await
        .map_err(invalid)
    }

    async fn repair_content(
        &self,
        RepairContent { instance_id }: RepairContent,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        instance::repair_content(&self.engine, &instance_id)
            .await
            .map_err(invalid)
    }

    /// The engine refuses an instance that follows no Modrinth pack too, but as an internal error.
    async fn follows_modrinth_pack(&self, id: &str) -> Result<(), EngineError> {
        let metadata = instance::get(&self.engine, id).await.map_err(failed)?;
        if let Some(metadata) = metadata
            && !matches!(
                metadata.link,
                InstanceLink::ModrinthModpack { .. }
                    | InstanceLink::ServerProjectModpack { .. }
            )
        {
            return Err(invalid_input(
                "This instance does not follow a Modrinth pack.",
            ));
        }
        Ok(())
    }
}

fn behaviour(
    behaviour: Option<&CacheBehaviour>,
) -> Result<Option<state::CacheBehaviour>, EngineError> {
    behaviour.map(from_wire).transpose()
}

/// A Core's callers are remote: an embedded icon's cached copy is a path on its machine.
fn without_host_paths(
    engine: &Engine,
    mut items: Vec<ContentItem>,
) -> Vec<ContentItem> {
    if engine.side == contracts::Side::Server {
        for metadata in items
            .iter_mut()
            .filter_map(|item| item.embedded_metadata.as_mut())
        {
            metadata.icon_path = None;
        }
    }
    items
}
