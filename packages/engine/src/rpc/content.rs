use std::sync::Arc;

use futures::{Stream, StreamExt, TryStreamExt, stream};
use rsfx::import;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};
use serde::Serialize;
use shared::safe_path::SafeRelativeUtf8UnixPathBuf;

use super::engine_rpcs::{
    AddProjectFromVersion, AddProjectFromVersionError, CheckProjectInstalled,
    CheckProjectInstalledError, CountLinkedModpackContent,
    CountLinkedModpackContentError, CreateContentGroup,
    CreateContentGroupError, DeleteContentGroup, DeleteContentGroupError,
    GetContentList, GetContentListError, GetLinkedModpack,
    GetLinkedModpackError, InstallProjectWithDependencies,
    InstallProjectWithDependenciesError, ListDependencyContentItems,
    ListDependencyContentItemsError, ListInstallCandidates,
    ListInstallCandidatesError, ListInstalledProjectIds,
    ListInstalledProjectIdsError, ListInstanceProjects,
    ListInstanceProjectsError, ListLinkedModpackContent,
    ListLinkedModpackContentError, ListPackExportCandidates,
    ListPackExportCandidatesError, OrderContentGroups, OrderContentGroupsError,
    RefreshContentUpdates, RefreshContentUpdatesError, RemoveProject,
    RemoveProjectError, RenameContentGroup, RenameContentGroupError,
    RepairContent, RepairContentError, SetContentGroup, SetContentGroupError,
    SetProjectLocked, SetProjectLockedError, SetSide, SetSideError,
    SetSidesUnlocked, SetSidesUnlockedError, SwitchProjectVersion,
    SwitchProjectVersionError, SyncContentFiles, SyncContentFilesError,
    ToggleProject, ToggleProjectError, UnlinkModpack, UnlinkModpackError,
    UpdateProject, UpdateProjectError, WatchContent, WatchContentError,
    WatchContentGroups, WatchContentGroupsError,
};
use super::shared::{
    cause, die, fail, from_wire, to_engine_project_type, to_wire,
};
use super::workflows::instance_running;
use super::{EngineRpcs, Handlers, inside_instance, streams, unary};
use crate::modrinth_content::no_preferences;
use crate::saved::Freshness;
use crate::{
    Engine, ErrorKind, content_problem, disk_errors, error_kinds, instance,
};
use ::instances::{
    ContentItem, ContentProblem, InstanceLink,
    content_groups::ContentGroupError,
};

import!({
    ContentGroup, ContentGroupRefused,
    ContentDamaged, ContentLockReason, ContentLocked, ContentNotFound, ContentRow, ContentSide,
    DownloadReason, EarlierInstallFailed, FileBusy, InstanceNotFound,
    FollowsNoPack, FollowsSharedInstance, InvalidPath, ManagedBySharedInstance,
    ModrinthUnavailable, NoCompatibleVersion, NoUpdate, NotAnAddon, ProjectFrozen,
    ResolveContentPlan,
} from "@amberite/contracts/engine");

import!({ ProjectNotFound, VersionNotFound } from "@amberite/contracts/modrinth");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    let builder = streams!(builder, rpc, [watch_content, watch_content_groups]);
    unary!(
        builder,
        rpc,
        [
            list_instance_projects,
            list_installed_project_ids,
            check_project_installed,
            list_install_candidates,
            refresh_content_updates,
            sync_content_files,
            list_dependency_content_items,
            get_linked_modpack,
            list_linked_modpack_content,
            get_content_list,
            count_linked_modpack_content,
            add_project_from_version,
            install_project_with_dependencies,
            update_project,
            switch_project_version,
            toggle_project,
            set_project_locked,
            remove_project,
            unlink_modpack,
            list_pack_export_candidates,
            set_side,
            set_sides_unlocked,
            repair_content,
            create_content_group,
            rename_content_group,
            delete_content_group,
            order_content_groups,
            set_content_group,
        ]
    )
}

/// What the engine failed with that nobody can act on.
fn other<E>(error: &crate::Error) -> Failure<E> {
    die(format!("{error:#}"))
}

/// The engine's content lock, as the error a call that changes content declares.
fn locked<E: From<ContentLocked>>(
    problem: Option<ContentProblem>,
) -> Option<Failure<E>> {
    let reason = match problem? {
        ContentProblem::Quarantined => ContentLockReason::Quarantined,
        ContentProblem::Installing => ContentLockReason::Installing,
        _ => return None,
    };
    Some(fail(ContentLocked { reason }))
}

/// Modrinth, or a file of it, could not be fetched.
fn offline<E: From<ModrinthUnavailable>>(
    error: &crate::Error,
) -> Option<Failure<E>> {
    (crate::error_code(error) == "network_error").then(|| {
        fail(ModrinthUnavailable {
            cause: cause(error),
        })
    })
}

/// A value of the engine's in the contract's shape, which only fails if the two disagree.
fn wire<T: Serialize, U: rsfx::schema::JsonCodec, E>(
    value: &T,
) -> Result<U, Failure<E>> {
    to_wire(value).map_err(|error| die(format!("{error:?}")))
}

/// Another program holds the content file, as Windows does a running game's or server's jars.
fn busy<E: From<FileBusy>>(
    error: &crate::Error,
    path: &str,
) -> Option<Failure<E>> {
    let held = disk_errors(error)
        .find(|error| copal_files::is_held_elsewhere(error))?;
    Some(fail(FileBusy {
        path: path.to_owned(),
        cause: cause(held),
    }))
}

fn group_failure<E: From<ContentGroupRefused>>(
    error: ContentGroupError,
) -> Failure<E> {
    match error {
        ContentGroupError::Database(error) => other(&error.into()),
        refused => fail(ContentGroupRefused {
            reason: refused.to_string(),
        }),
    }
}

fn path_in<E: From<InvalidPath>>(path: &str) -> Result<&str, Failure<E>> {
    inside_instance(path).map_err(fail)
}

impl Handlers {
    async fn list_instance_projects(
        &self,
        ListInstanceProjects { instance_id }: ListInstanceProjects,
        call: RpcContext,
    ) -> Result<
        <ListInstanceProjects as rsfx::rpc::Rpc>::Success,
        Failure<ListInstanceProjectsError>,
    > {
        self.on_existing_instance(&call, &instance_id).await?;
        let projects =
            instance::get_projects(&self.engine, &instance_id, Freshness::Any)
                .await
                .map_err(|error| other(&error))?;
        let projects: std::collections::HashMap<_, _> =
            projects.into_iter().collect();
        wire(&projects)
    }

    async fn list_installed_project_ids(
        &self,
        ListInstalledProjectIds { instance_id }: ListInstalledProjectIds,
        call: RpcContext,
    ) -> Result<Vec<String>, Failure<ListInstalledProjectIdsError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        instance::get_installed_project_ids(&self.engine, &instance_id)
            .await
            .map_err(|error| other(&error))
    }

    async fn check_project_installed(
        &self,
        CheckProjectInstalled {
            instance_id,
            project_id,
        }: CheckProjectInstalled,
        call: RpcContext,
    ) -> Result<bool, Failure<CheckProjectInstalledError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        let projects =
            instance::get_projects(&self.engine, &instance_id, Freshness::Any)
                .await;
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
    ) -> Result<
        <ListInstallCandidates as rsfx::rpc::Rpc>::Success,
        Failure<ListInstallCandidatesError>,
    > {
        self.on_host(&call).await?;
        let targets = targets
            .into_iter()
            .map(|target| ::instances::InstanceInstallTarget {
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
        .map_err(|error| other(&error))?;
        wire(&candidates)
    }

    fn watch_content(
        &self,
        WatchContent { instance_id }: WatchContent,
        call: RpcContext,
    ) -> impl Stream<Item = Result<Vec<ContentRow>, Failure<WatchContentError>>>
    + Send
    + use<> {
        let rpc = self.clone();
        stream::once(async move {
            rpc.on_existing_instance(&call, &instance_id).await?;
            let rows = instance::watch_content(&rpc.engine, &instance_id);
            Ok::<_, Failure<WatchContentError>>(rows.map(
                move |rows| match rows {
                    Ok(Some(rows)) => Ok(rows),
                    Ok(None) => Err(fail(InstanceNotFound {
                        instance_id: instance_id.clone(),
                    })),
                    Err(error) => Err(other(&error)),
                },
            ))
        })
        .try_flatten()
    }

    async fn refresh_content_updates(
        &self,
        RefreshContentUpdates { instance_id }: RefreshContentUpdates,
        call: RpcContext,
    ) -> Result<(), Failure<RefreshContentUpdatesError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        instance::refresh_content_updates(&self.engine, &instance_id)
            .await
            .map_err(|error| offline(&error).unwrap_or_else(|| other(&error)))
    }

    async fn sync_content_files(
        &self,
        SyncContentFiles { instance_id }: SyncContentFiles,
        call: RpcContext,
    ) -> Result<(), Failure<SyncContentFilesError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        instance::sync_content_files(&self.engine, &instance_id)
            .await
            .map(drop)
            .map_err(|error| other(&error))
    }

    async fn list_dependency_content_items(
        &self,
        ListDependencyContentItems { dependencies }: ListDependencyContentItems,
        call: RpcContext,
    ) -> Result<
        <ListDependencyContentItems as rsfx::rpc::Rpc>::Success,
        Failure<ListDependencyContentItemsError>,
    > {
        self.on_host(&call).await?;
        let dependencies = dependencies
            .iter()
            .map(from_wire)
            .collect::<Result<_, _>>()
            .map_err(|error| die(format!("{error:?}")))?;
        let items = instance::get_dependencies_as_content_items(
            &self.engine,
            dependencies,
            Freshness::Any,
        )
        .await
        .map_err(|error| other(&error))?;
        wire(&items)
    }

    async fn get_linked_modpack(
        &self,
        GetLinkedModpack { instance_id }: GetLinkedModpack,
        call: RpcContext,
    ) -> Result<
        <GetLinkedModpack as rsfx::rpc::Rpc>::Success,
        Failure<GetLinkedModpackError>,
    > {
        self.on_existing_instance(&call, &instance_id).await?;
        let info = instance::get_linked_modpack_info(
            &self.engine,
            &instance_id,
            Freshness::Any,
        )
        .await
        .map_err(|error| match content_problem(&error) {
            Some(ContentProblem::ProjectMissing) => fail(ProjectNotFound {}),
            _ => offline(&error).unwrap_or_else(|| other(&error)),
        })?;
        wire(&info)
    }

    async fn list_linked_modpack_content(
        &self,
        ListLinkedModpackContent { instance_id }: ListLinkedModpackContent,
        call: RpcContext,
    ) -> Result<
        <ListLinkedModpackContent as rsfx::rpc::Rpc>::Success,
        Failure<ListLinkedModpackContentError>,
    > {
        self.on_existing_instance(&call, &instance_id).await?;
        let items = instance::get_linked_modpack_content(
            &self.engine,
            &instance_id,
            Freshness::Any,
        )
        .await
        .map_err(|error| other(&error))?;
        wire(&without_host_paths(&self.engine, items))
    }

    async fn get_content_list(
        &self,
        GetContentList {
            instance_id,
            format,
        }: GetContentList,
        call: RpcContext,
    ) -> Result<String, Failure<GetContentListError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        instance::get_content_list(&self.engine, &instance_id, format)
            .await
            .map_err(|error| other(&error))
    }

    async fn count_linked_modpack_content(
        &self,
        CountLinkedModpackContent { instance_id }: CountLinkedModpackContent,
        call: RpcContext,
    ) -> Result<
        <CountLinkedModpackContent as rsfx::rpc::Rpc>::Success,
        Failure<CountLinkedModpackContentError>,
    > {
        self.on_existing_instance(&call, &instance_id).await?;
        let counts = instance::get_linked_modpack_content_counts(
            &self.engine,
            &instance_id,
        )
        .await
        .map_err(|error| other(&error))?;
        wire(&counts)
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
    ) -> Result<String, Failure<AddProjectFromVersionError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        let reason =
            from_wire(&reason).map_err(|error| die(format!("{error:?}")))?;
        instance::add_project_from_version(
            &self.engine,
            &instance_id,
            &version_id,
            reason,
            dependent_on_version_id,
        )
        .await
        .map_err(|error| {
            let known = content_problem(&error);
            locked(known)
                .or_else(|| match known {
                    Some(ContentProblem::VersionMissing) => {
                        Some(fail(VersionNotFound {}))
                    }
                    _ => None,
                })
                .or_else(|| offline(&error))
                .unwrap_or_else(|| other(&error))
        })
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
    ) -> Result<ResolveContentPlan, Failure<InstallProjectWithDependenciesError>>
    {
        self.on_existing_instance(&call, &instance_id).await?;
        let request = instance::InstallProjectWithDependenciesRequest {
            project_id,
            version_id,
            content_type,
            selected: selected.unwrap_or_else(no_preferences),
        };
        instance::install_project_with_dependencies(
            &self.engine,
            &instance_id,
            request,
        )
        .await
        .map_err(|error| {
            locked(content_problem(&error))
                .or_else(|| resolve_failure(&error))
                .or_else(|| offline(&error))
                .unwrap_or_else(|| other(&error))
        })
    }

    async fn update_project(
        &self,
        UpdateProject {
            instance_id,
            project_path,
        }: UpdateProject,
        call: RpcContext,
    ) -> Result<String, Failure<UpdateProjectError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        let path = path_in(&project_path)?;
        instance::update_project(&self.engine, &instance_id, path, None)
            .await
            .map_err(|error| update_failure(&error, &project_path))
    }

    async fn switch_project_version(
        &self,
        SwitchProjectVersion {
            instance_id,
            project_path,
            version_id,
        }: SwitchProjectVersion,
        call: RpcContext,
    ) -> Result<String, Failure<SwitchProjectVersionError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        let path = path_in(&project_path)?;
        instance::switch_project_version_with_dependencies(
            &self.engine,
            &instance_id,
            path,
            &version_id,
        )
        .await
        .map_err(|error| switch_failure(&error, &project_path))
    }

    async fn toggle_project(
        &self,
        ToggleProject {
            instance_id,
            project_path,
            desired_enabled,
        }: ToggleProject,
        call: RpcContext,
    ) -> Result<String, Failure<ToggleProjectError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        let path = path_in(&project_path)?;
        instance::toggle_disable_project(
            &self.engine,
            &instance_id,
            path,
            desired_enabled,
        )
        .await
        .map_err(|error| toggle_failure(&error, &project_path))
    }

    async fn set_project_locked(
        &self,
        SetProjectLocked {
            instance_id,
            project_path,
            locked: freeze,
        }: SetProjectLocked,
        call: RpcContext,
    ) -> Result<(), Failure<SetProjectLockedError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        let path = path_in(&project_path)?;
        instance::set_project_locked(&self.engine, &instance_id, path, freeze)
            .await
            .map_err(|error| set_locked_failure(&error, &project_path))
    }

    async fn remove_project(
        &self,
        RemoveProject {
            instance_id,
            project_path,
        }: RemoveProject,
        call: RpcContext,
    ) -> Result<(), Failure<RemoveProjectError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        let path = path_in(&project_path)?;
        instance::remove_project(&self.engine, &instance_id, path)
            .await
            .map_err(|error| remove_failure(&error, &project_path))
    }

    async fn unlink_modpack(
        &self,
        UnlinkModpack { instance_id }: UnlinkModpack,
        call: RpcContext,
    ) -> Result<(), Failure<UnlinkModpackError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        let edit = ::instances::EditInstance {
            link: Some(InstanceLink::Unmanaged),
            ..Default::default()
        };
        self.engine
            .instances
            .edit(&instance_id, edit)
            .await
            .map(drop)
            .map_err(|error| other(&error.into()))
    }

    async fn list_pack_export_candidates(
        &self,
        ListPackExportCandidates {
            instance_id,
            parent,
        }: ListPackExportCandidates,
        call: RpcContext,
    ) -> Result<
        <ListPackExportCandidates as rsfx::rpc::Rpc>::Success,
        Failure<ListPackExportCandidatesError>,
    > {
        self.on_existing_instance(&call, &instance_id).await?;
        let parent = parent
            .map(|parent| {
                SafeRelativeUtf8UnixPathBuf::try_from(parent.clone())
                    .map_err(|_| fail(InvalidPath { path: parent }))
            })
            .transpose()?;
        let candidates = instance::get_pack_export_candidates_for_parent(
            &self.engine,
            &instance_id,
            parent,
        )
        .await
        .map_err(|error| other(&error))?;
        wire(&candidates)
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
    ) -> Result<(), Failure<SetSideError>> {
        self.on_served_instance(&call, &instance_id, "SetSide")
            .await?;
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
        .map_err(|error| addon_failure(&error, &instance_id, project_path))
    }

    async fn set_sides_unlocked(
        &self,
        SetSidesUnlocked {
            instance_id,
            project_path,
            unlocked,
        }: SetSidesUnlocked,
        call: RpcContext,
    ) -> Result<(), Failure<SetSidesUnlockedError>> {
        self.on_served_instance(&call, &instance_id, "SetSidesUnlocked")
            .await?;
        instance::set_content_sides_unlocked(
            &self.engine,
            &instance_id,
            &project_path,
            unlocked,
        )
        .await
        .map_err(|error| addon_failure(&error, &instance_id, project_path))
    }

    async fn repair_content(
        &self,
        RepairContent { instance_id }: RepairContent,
        call: RpcContext,
    ) -> Result<(), Failure<RepairContentError>> {
        self.on_served_instance(&call, &instance_id, "RepairContent")
            .await?;
        // To its end also when the caller leaves: its change of the files does, and a Core starts the
        // server once the repair is over.
        let (engine, id) = (Arc::clone(&self.engine), instance_id.clone());
        let repair = tokio::spawn(async move {
            instance::repair_content(&engine, &id).await
        });
        repair
            .await
            .map_err(|error| die(error.to_string()))?
            .map_err(|error| {
                let instance_id = instance_id.clone();
                for kind in error_kinds(&error) {
                    match kind {
                        ErrorKind::InstallPaused => {
                            return fail(EarlierInstallFailed { instance_id });
                        }
                        ErrorKind::InstanceRunning => {
                            return fail(instance_running(
                                &self.engine,
                                instance_id,
                            ));
                        }
                        _ => {}
                    }
                }
                match content_problem(&error) {
                    Some(ContentProblem::NoPack) => {
                        fail(FollowsNoPack { instance_id })
                    }
                    _ => offline(&error).unwrap_or_else(|| other(&error)),
                }
            })
    }

    fn watch_content_groups(
        &self,
        WatchContentGroups { instance_id }: WatchContentGroups,
        call: RpcContext,
    ) -> impl Stream<
        Item = Result<Vec<ContentGroup>, Failure<WatchContentGroupsError>>,
    > + Send
    + use<> {
        let rpc = self.clone();
        stream::once(async move {
            rpc.on_existing_instance(&call, &instance_id).await?;
            let groups = rpc.engine.content_groups.watch(&instance_id);
            Ok::<_, Failure<WatchContentGroupsError>>(groups.map(
                move |groups| match groups {
                    Ok(Some(groups)) => Ok(groups),
                    Ok(None) => Err(fail(InstanceNotFound {
                        instance_id: instance_id.clone(),
                    })),
                    Err(error) => Err(other(&error.into())),
                },
            ))
        })
        .try_flatten()
    }

    async fn create_content_group(
        &self,
        CreateContentGroup {
            instance_id,
            project_type,
            name,
            item_keys,
        }: CreateContentGroup,
        call: RpcContext,
    ) -> Result<ContentGroup, Failure<CreateContentGroupError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        self.engine
            .content_groups
            .create(
                &instance_id,
                to_engine_project_type(project_type),
                &name,
                item_keys,
            )
            .await
            .map_err(group_failure)
    }

    async fn rename_content_group(
        &self,
        RenameContentGroup {
            instance_id,
            group_id,
            name,
        }: RenameContentGroup,
        call: RpcContext,
    ) -> Result<(), Failure<RenameContentGroupError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        self.engine
            .content_groups
            .rename(&instance_id, &group_id, &name)
            .await
            .map_err(group_failure)
    }

    async fn delete_content_group(
        &self,
        DeleteContentGroup {
            instance_id,
            group_id,
        }: DeleteContentGroup,
        call: RpcContext,
    ) -> Result<(), Failure<DeleteContentGroupError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        self.engine
            .content_groups
            .delete(&instance_id, &group_id)
            .await
            .map_err(group_failure)
    }

    async fn order_content_groups(
        &self,
        OrderContentGroups {
            instance_id,
            project_type,
            group_ids,
        }: OrderContentGroups,
        call: RpcContext,
    ) -> Result<(), Failure<OrderContentGroupsError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        self.engine
            .content_groups
            .set_order(
                &instance_id,
                to_engine_project_type(project_type),
                &group_ids,
            )
            .await
            .map_err(group_failure)
    }

    async fn set_content_group(
        &self,
        SetContentGroup {
            instance_id,
            project_type,
            item_keys,
            group_id,
        }: SetContentGroup,
        call: RpcContext,
    ) -> Result<(), Failure<SetContentGroupError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        self.engine
            .content_groups
            .move_items(
                &instance_id,
                to_engine_project_type(project_type),
                item_keys,
                group_id.as_deref(),
            )
            .await
            .map_err(group_failure)
    }
}

fn update_failure(
    error: &crate::Error,
    path: &str,
) -> Failure<UpdateProjectError> {
    let known = content_problem(error);
    let path = path.to_owned();
    busy(error, &path)
        .or_else(|| locked(known))
        .or_else(|| match known? {
            ContentProblem::SharedManaged => {
                Some(fail(ManagedBySharedInstance { path }))
            }
            ContentProblem::Frozen => Some(fail(ProjectFrozen { path })),
            ContentProblem::NoUpdate => Some(fail(NoUpdate { path })),
            ContentProblem::VersionMissing => Some(fail(VersionNotFound {})),
            _ => None,
        })
        .or_else(|| offline(error))
        .unwrap_or_else(|| other(error))
}

fn switch_failure(
    error: &crate::Error,
    path: &str,
) -> Failure<SwitchProjectVersionError> {
    let known = content_problem(error);
    let path = path.to_owned();
    busy(error, &path)
        .or_else(|| locked(known))
        .or_else(|| match known? {
            ContentProblem::SharedManaged => {
                Some(fail(ManagedBySharedInstance { path }))
            }
            ContentProblem::Frozen => Some(fail(ProjectFrozen { path })),
            ContentProblem::VersionMissing => Some(fail(VersionNotFound {})),
            _ => None,
        })
        .or_else(|| offline(error))
        .unwrap_or_else(|| other(error))
}

fn toggle_failure(
    error: &crate::Error,
    path: &str,
) -> Failure<ToggleProjectError> {
    let known = content_problem(error);
    let path = path.to_owned();
    busy(error, &path)
        .or_else(|| locked(known))
        .or_else(|| match known? {
            ContentProblem::SharedManaged => {
                Some(fail(ManagedBySharedInstance { path }))
            }
            ContentProblem::NotFound => Some(fail(ContentNotFound { path })),
            ContentProblem::Damaged => Some(fail(ContentDamaged { path })),
            _ => None,
        })
        .unwrap_or_else(|| other(error))
}

fn set_locked_failure(
    error: &crate::Error,
    path: &str,
) -> Failure<SetProjectLockedError> {
    let known = content_problem(error);
    let path = path.to_owned();
    locked(known)
        .or_else(|| match known? {
            ContentProblem::SharedManaged => {
                Some(fail(ManagedBySharedInstance { path }))
            }
            ContentProblem::NotFound => Some(fail(ContentNotFound { path })),
            _ => None,
        })
        .unwrap_or_else(|| other(error))
}

fn remove_failure(
    error: &crate::Error,
    path: &str,
) -> Failure<RemoveProjectError> {
    let known = content_problem(error);
    let path = path.to_owned();
    busy(error, &path)
        .or_else(|| locked(known))
        .or_else(|| match known? {
            ContentProblem::SharedManaged => {
                Some(fail(ManagedBySharedInstance { path }))
            }
            ContentProblem::NotFound => Some(fail(ContentNotFound { path })),
            ContentProblem::Damaged => Some(fail(ContentDamaged { path })),
            _ => None,
        })
        .unwrap_or_else(|| other(error))
}

/// What a call on a server's addon at `path` fails with.
fn addon_failure<
    E: From<InvalidPath>
        + From<NotAnAddon>
        + From<ContentNotFound>
        + From<FollowsSharedInstance>,
>(
    error: &crate::Error,
    instance_id: &str,
    path: String,
) -> Failure<E> {
    match content_problem(error) {
        Some(ContentProblem::BadPath) => fail(InvalidPath { path }),
        Some(ContentProblem::NotAnAddon) => fail(NotAnAddon { path }),
        Some(ContentProblem::NotFound) => fail(ContentNotFound { path }),
        Some(ContentProblem::FollowsShare) => fail(FollowsSharedInstance {
            instance_id: instance_id.to_owned(),
        }),
        _ => other(error),
    }
}

/// Why the content resolver found no plan for the project.
fn resolve_failure<
    E: From<ProjectNotFound> + From<VersionNotFound> + From<NoCompatibleVersion>,
>(
    error: &crate::Error,
) -> Option<Failure<E>> {
    use shared::content::install::ResolveError as Resolve;
    Some(match error.downcast_ref::<Resolve>()? {
        Resolve::ProjectNotFound(_) => fail(ProjectNotFound {}),
        Resolve::VersionNotFound(_) => fail(VersionNotFound {}),
        Resolve::NoCompatibleVersion(project_id) => fail(NoCompatibleVersion {
            project_id: project_id.clone(),
        }),
        _ => return None,
    })
}

/// A Core's callers are remote: an embedded icon's cached copy is a path on its machine.
fn without_host_paths(
    engine: &Engine,
    mut items: Vec<ContentItem>,
) -> Vec<ContentItem> {
    if engine.host == crate::Host::Core {
        for metadata in items
            .iter_mut()
            .filter_map(|item| item.embedded_metadata.as_mut())
        {
            metadata.icon_path = None;
        }
    }
    items
}

#[cfg(test)]
mod tests {
    use super::*;
    use ::instances::{
        ContentProblem as P, content::ContentError, content_store::StoreError,
        io::IOError,
    };

    /// The tag of the typed error a call failed with; none for a defect.
    fn tagged<E: serde::Serialize>(failure: Failure<E>) -> Option<String> {
        match failure {
            Failure::Fail(error) => Some(
                serde_json::to_value(error).unwrap()["_tag"]
                    .as_str()
                    .unwrap()
                    .to_owned(),
            ),
            _ => None,
        }
    }

    fn tag<E: serde::Serialize>(failure: Failure<E>) -> String {
        tagged(failure).expect("a typed error")
    }

    fn problem(problem: P) -> crate::Error {
        problem.into()
    }

    #[test]
    fn a_locked_instance_says_why() {
        let lock = |problem| {
            locked::<AddProjectFromVersionError>(Some(problem)).map(|failure| {
                match failure {
                    Failure::Fail(
                        AddProjectFromVersionError::ContentLocked(error),
                    ) => serde_json::to_value(error).unwrap()["reason"]
                        .as_str()
                        .unwrap()
                        .to_owned(),
                    _ => panic!("expected ContentLocked"),
                }
            })
        };
        assert_eq!(lock(P::Quarantined).as_deref(), Some("quarantined"));
        assert_eq!(lock(P::Installing).as_deref(), Some("installing"));
        assert_eq!(lock(P::Frozen), None);
    }

    #[tokio::test]
    async fn a_failed_fetch_is_modrinth_unavailable() {
        let refused = reqwest::Client::new()
            .get("http://127.0.0.1:1")
            .send()
            .await
            .unwrap_err();
        let error = crate::Error::from(refused);
        assert_eq!(
            tag(offline::<RefreshContentUpdatesError>(&error).unwrap()),
            "ModrinthUnavailable"
        );
        assert!(
            offline::<RefreshContentUpdatesError>(&problem(P::Frozen))
                .is_none()
        );
    }

    /// Each problem, and what each call that can meet it answers: nothing for a call that
    /// cannot, which fails with a defect.
    #[test]
    fn a_change_to_a_file_fails_as_the_call_declares() {
        const SHARED: &str = "ManagedBySharedInstance";
        let path = "mods/a.jar";
        for (known, update, switch, toggle, set_locked, remove) in [
            (P::SharedManaged, SHARED, SHARED, SHARED, SHARED, SHARED),
            (P::Frozen, "ProjectFrozen", "ProjectFrozen", "", "", ""),
            (P::NoUpdate, "NoUpdate", "", "", "", ""),
            (
                P::VersionMissing,
                "VersionNotFound",
                "VersionNotFound",
                "",
                "",
                "",
            ),
            (
                P::NotFound,
                "",
                "",
                "ContentNotFound",
                "ContentNotFound",
                "ContentNotFound",
            ),
            (P::Damaged, "", "", "ContentDamaged", "", "ContentDamaged"),
            (
                P::Quarantined,
                "ContentLocked",
                "ContentLocked",
                "ContentLocked",
                "ContentLocked",
                "ContentLocked",
            ),
        ] {
            for error in [problem(known), ContentError::from(known).into()] {
                let answers = [
                    (update, tagged(update_failure(&error, path))),
                    (switch, tagged(switch_failure(&error, path))),
                    (toggle, tagged(toggle_failure(&error, path))),
                    (set_locked, tagged(set_locked_failure(&error, path))),
                    (remove, tagged(remove_failure(&error, path))),
                ];
                for (expected, answer) in answers {
                    let expected =
                        (!expected.is_empty()).then(|| expected.to_owned());
                    assert_eq!(expected, answer, "{known:?}");
                }
            }
        }
    }

    /// A running server's or game's jar, which Windows will not let anyone move.
    #[test]
    fn a_held_file_is_file_busy() {
        let path = "mods/a.jar";
        let held = || std::io::Error::from(std::io::ErrorKind::ResourceBusy);
        for error in [
            crate::Error::from(crate::ErrorKind::from(IOError::with_path(
                held(),
                path,
            ))),
            ContentError::from(held()).into(),
            ContentError::from(IOError::with_path(held(), path)).into(),
            ContentError::from(StoreError::from(held())).into(),
        ] {
            let error = error.context("toggling mods/a.jar");
            for answer in [
                tagged(update_failure(&error, path)),
                tagged(switch_failure(&error, path)),
                tagged(toggle_failure(&error, path)),
                tagged(remove_failure(&error, path)),
            ] {
                assert_eq!(answer.as_deref(), Some("FileBusy"), "{error:?}");
            }
        }
        let missing = crate::Error::from(std::io::Error::from(
            std::io::ErrorKind::NotFound,
        ));
        assert_eq!(tagged(toggle_failure(&missing, path)), None);
    }

    #[test]
    fn an_addon_fails_as_the_call_declares() {
        let addon = |known| {
            tag(addon_failure::<SetSideError>(
                &problem(known),
                "server",
                "mods/a.jar".into(),
            ))
        };
        assert_eq!(addon(P::BadPath), "InvalidPath");
        assert_eq!(addon(P::NotAnAddon), "NotAnAddon");
        assert_eq!(addon(P::NotFound), "ContentNotFound");
        assert_eq!(addon(P::FollowsShare), "FollowsSharedInstance");
    }

    #[test]
    fn the_resolver_names_what_it_did_not_find() {
        use shared::content::install::ResolveError as Resolve;
        let resolve = |error: Resolve| {
            let error = crate::Error::from(error);
            resolve_failure::<InstallProjectWithDependenciesError>(&error)
                .map(tag)
        };
        assert_eq!(
            resolve(Resolve::ProjectNotFound("p".into())).as_deref(),
            Some("ProjectNotFound")
        );
        assert_eq!(
            resolve(Resolve::VersionNotFound("v".into())).as_deref(),
            Some("VersionNotFound")
        );
        assert_eq!(
            resolve(Resolve::NoCompatibleVersion("p".into())).as_deref(),
            Some("NoCompatibleVersion")
        );
        assert_eq!(resolve(Resolve::Provider("down".into())), None);
    }
}
