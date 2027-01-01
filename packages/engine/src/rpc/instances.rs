use std::sync::Arc;

use futures::Stream;
use rsfx::import;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::{EngineRpcs, Handlers, defect, streams, unary};
use crate::{access::Caller, instance};
use ::instances::{InstanceMetadata, changes::keys};

import!({
    ContentSetSyncStatus, EnvironmentVariable, Hooks, Instance, InstanceInstallStage, InstanceLink, InstanceNotFound, InvalidId,
    InstanceTabVisibility, InstanceUpdate, MemorySettings, SandboxMode, SandboxOverrides,
    SharedInstanceAttachment, SharedInstanceRole, WindowSize,
} from "@amberite/contracts/engine");

use super::engine_rpcs::{
    EditInstance, EditInstanceError, GetInstance, GetInstanceError,
    GetInstances, GetInstancesError, GetRecommendedJavaVersion,
    GetRecommendedJavaVersionError, GetRecommendedJavaVersionSuccess,
    RemoveInstance, RemoveInstanceError, StopInstance, StopInstanceError,
    WatchInstances, WatchInstancesError,
};
use super::shared::{
    loader, release_channel, to_engine_loader, to_engine_release_channel,
};

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    let builder = streams!(builder, rpc, [watch_instances]);
    unary!(
        builder,
        rpc,
        [
            get_instances,
            get_instance,
            remove_instance,
            edit_instance,
            stop_instance,
            get_recommended_java_version,
        ]
    )
}

impl Handlers {
    fn watch_instances(
        &self,
        _: WatchInstances,
        call: RpcContext,
    ) -> impl Stream<Item = Result<Vec<Instance>, Failure<WatchInstancesError>>>
    + Send
    + use<> {
        self.visible_list(
            call,
            |engine| {
                let reader = Arc::clone(engine);
                engine.pool.reactive([keys::INSTANCES], move || {
                    let engine = Arc::clone(&reader);
                    async move {
                        let instances =
                            instance::list(&engine).await.map_err(defect)?;
                        Ok(instances
                            .into_iter()
                            .map(|metadata| to_instance(&engine, metadata))
                            .collect())
                    }
                })
            },
            |row: &Instance| &row.id,
        )
    }

    async fn get_instances(
        &self,
        GetInstances { ids }: GetInstances,
        call: RpcContext,
    ) -> Result<Vec<Instance>, Failure<GetInstancesError>> {
        let caller = self.on_caller(&call).await?;
        let ids: Vec<&str> = ids.iter().map(String::as_str).collect();
        let instances = instance::get_many(&self.engine, &ids)
            .await
            .map_err(defect)?;
        Ok(self.visible(&caller, instances).await)
    }

    async fn get_instance(
        &self,
        GetInstance { id }: GetInstance,
        call: RpcContext,
    ) -> Result<Instance, Failure<GetInstanceError>> {
        self.on_instance(&call, &id).await?;
        let found = instance::get(&self.engine, &id).await.map_err(defect)?;
        found
            .map(|found| to_instance(&self.engine, found))
            .ok_or_else(|| {
                Failure::Fail(InstanceNotFound { instance_id: id }.into())
            })
    }

    async fn remove_instance(
        &self,
        RemoveInstance { id }: RemoveInstance,
        call: RpcContext,
    ) -> Result<(), Failure<RemoveInstanceError>> {
        self.on_instance(&call, &id).await?;
        instance::remove(&self.engine, &id).await.map_err(defect)
    }

    async fn edit_instance(
        &self,
        EditInstance { id, update }: EditInstance,
        call: RpcContext,
    ) -> Result<(), Failure<EditInstanceError>> {
        self.on_instance(&call, &id).await?;
        let patch = to_engine_edit(update)
            .map_err(|error| Failure::Fail(error.into()))?;
        self.engine
            .instances
            .edit(&id, patch)
            .await
            .map(drop)
            .map_err(defect)
    }

    async fn stop_instance(
        &self,
        StopInstance { id, force }: StopInstance,
        call: RpcContext,
    ) -> Result<(), Failure<StopInstanceError>> {
        self.on_instance(&call, &id).await?;
        self.engine
            .process_manager
            .stop(&id, force)
            .await
            .map_err(defect)
    }

    async fn get_recommended_java_version(
        &self,
        GetRecommendedJavaVersion { id }: GetRecommendedJavaVersion,
        call: RpcContext,
    ) -> Result<
        GetRecommendedJavaVersionSuccess,
        Failure<GetRecommendedJavaVersionError>,
    > {
        self.on_instance(&call, &id).await?;
        instance::get_recommended_java_version(&self.engine, &id)
            .await
            .map(GetRecommendedJavaVersionSuccess)
            .map_err(defect)
    }

    /// The instances `caller` may view.
    async fn visible(
        &self,
        caller: &Caller,
        instances: Vec<InstanceMetadata>,
    ) -> Vec<Instance> {
        let mut visible = Vec::with_capacity(instances.len());
        for instance in instances {
            if self.may_view(caller, &instance.instance.id).await {
                visible.push(to_instance(&self.engine, instance));
            }
        }
        visible
    }
}

pub(super) fn to_instance(
    engine: &crate::Engine,
    metadata: InstanceMetadata,
) -> Instance {
    let overrides = metadata.launch_overrides;
    let content = metadata.applied_content_set;
    let instance = metadata.instance;
    // A Core's own paths mean nothing to the App that reads its instances.
    let local = engine.host == crate::Host::App;
    Instance {
        kind: (&instance.kind).into(),
        id: instance.id,
        path: instance.path,
        install_stage: install_stage(instance.install_stage),
        name: instance.name,
        icon_path: instance.icon_path.filter(|_| local),
        icon_config: metadata.icon_config,
        game_version: content.game_version,
        protocol_version: content.protocol_version,
        loader: loader(content.loader),
        loader_version: content.loader_version,
        link: to_link(metadata.link),
        shared_instance: metadata.shared_instance.map(shared_instance),
        quarantined: metadata.quarantined,
        launch_blocked: metadata.launch_blocked,
        content_locked: metadata.content_locked,
        update_channel: release_channel(instance.update_channel),
        created: instance.created.into(),
        modified: instance.modified.into(),
        last_played: instance.last_played.map(Into::into),
        submitted_time_played: instance.submitted_time_played,
        recent_time_played: instance.recent_time_played,
        java_path: overrides.java_path.filter(|_| local),
        extra_launch_args: overrides.extra_launch_args,
        custom_env_vars: overrides.custom_env_vars.map(|vars| {
            vars.into_iter()
                .map(|(name, value)| EnvironmentVariable { name, value })
                .collect()
        }),
        memory: overrides.memory.map(memory),
        force_fullscreen: overrides.force_fullscreen,
        game_resolution: overrides.game_resolution.map(window_size),
        hooks: hooks(overrides.hooks),
        sandbox: sandbox(overrides.sandbox, local),
        visible_tabs: visible_tabs(overrides.visible_tabs),
    }
}

pub(super) fn install_stage(
    stage: ::instances::InstanceInstallStage,
) -> InstanceInstallStage {
    use ::instances::InstanceInstallStage as Stage;
    match stage {
        Stage::Installed => InstanceInstallStage::Installed,
        Stage::MinecraftInstalling => InstanceInstallStage::MinecraftInstalling,
        Stage::PackInstalled => InstanceInstallStage::PackInstalled,
        Stage::PackInstalling => InstanceInstallStage::PackInstalling,
        Stage::NotInstalled => InstanceInstallStage::NotInstalled,
    }
}

pub(super) fn to_link(link: ::instances::InstanceLink) -> Option<InstanceLink> {
    use ::instances::InstanceLink as Link;
    Some(match link {
        Link::Unmanaged => return None,
        Link::ModrinthModpack {
            project_id,
            version_id,
        } => InstanceLink::ModrinthModpack {
            project_id,
            version_id,
        },
        Link::ServerProject { project_id } => {
            InstanceLink::ServerProject { project_id }
        }
        Link::ServerProjectModpack {
            server_project_id,
            content_project_id,
            content_version_id,
        } => InstanceLink::ServerProjectModpack {
            server_project_id,
            content_project_id,
            content_version_id,
        },
        Link::ModrinthHosting {
            server_id,
            instance_ids,
            active_instance_id,
        } => InstanceLink::ModrinthHosting {
            server_id: server_id.to_string(),
            instance_ids: instance_ids
                .iter()
                .map(ToString::to_string)
                .collect(),
            active_instance_id: active_instance_id.map(|id| id.to_string()),
        },
        Link::ImportedModpack {
            project_id,
            version_id,
            name,
            version_number,
            filename,
        } => InstanceLink::ImportedModpack {
            project_id,
            version_id,
            name,
            version_number,
            filename,
        },
        Link::SharedInstance {
            modpack_project_id,
            modpack_version_id,
        } => InstanceLink::SharedInstance {
            modpack_project_id,
            modpack_version_id,
        },
    })
}

pub(super) fn to_engine_link(
    link: Option<InstanceLink>,
) -> Result<::instances::InstanceLink, InvalidId> {
    use ::instances::InstanceLink as Link;
    let id = |id: String, what: &str| {
        id.parse().map_err(|_| InvalidId {
            value: id,
            what: what.to_owned(),
        })
    };
    Ok(match link {
        None => Link::Unmanaged,
        Some(InstanceLink::ModrinthModpack {
            project_id,
            version_id,
        }) => Link::ModrinthModpack {
            project_id,
            version_id,
        },
        Some(InstanceLink::ServerProject { project_id }) => {
            Link::ServerProject { project_id }
        }
        Some(InstanceLink::ServerProjectModpack {
            server_project_id,
            content_project_id,
            content_version_id,
        }) => Link::ServerProjectModpack {
            server_project_id,
            content_project_id,
            content_version_id,
        },
        Some(InstanceLink::ModrinthHosting {
            server_id,
            instance_ids,
            active_instance_id,
        }) => Link::ModrinthHosting {
            server_id: id(server_id, "server id")?,
            instance_ids: instance_ids
                .into_iter()
                .map(|instance| id(instance, "hosted instance id"))
                .collect::<Result<_, _>>()?,
            active_instance_id: active_instance_id
                .map(|instance| id(instance, "active instance id"))
                .transpose()?,
        },
        Some(InstanceLink::ImportedModpack {
            project_id,
            version_id,
            name,
            version_number,
            filename,
        }) => Link::ImportedModpack {
            project_id,
            version_id,
            name,
            version_number,
            filename,
        },
        Some(InstanceLink::SharedInstance {
            modpack_project_id,
            modpack_version_id,
        }) => Link::SharedInstance {
            modpack_project_id,
            modpack_version_id,
        },
    })
}

pub(super) fn shared_instance(
    attachment: ::instances::SharedInstanceAttachment,
) -> SharedInstanceAttachment {
    SharedInstanceAttachment {
        id: attachment.id,
        role: match attachment.role {
            ::instances::SharedInstanceRole::Owner => SharedInstanceRole::Owner,
            ::instances::SharedInstanceRole::Member => {
                SharedInstanceRole::Member
            }
        },
        manager_id: attachment.manager_id,
        server_manager_name: attachment.server_manager_name,
        server_manager_icon_url: attachment.server_manager_icon_url,
        linked_user_id: attachment.linked_user_id,
        status: sync_status(attachment.status),
        applied_version: attachment.applied_version,
        latest_version: attachment.latest_version,
        restored_from_remote: attachment.restored_from_remote,
    }
}

pub(super) fn sync_status(
    status: ::instances::ContentSetSyncStatus,
) -> ContentSetSyncStatus {
    use ::instances::ContentSetSyncStatus as Status;
    match status {
        Status::Unknown => ContentSetSyncStatus::Unknown,
        Status::UpToDate => ContentSetSyncStatus::UpToDate,
        Status::UpdateAvailable => ContentSetSyncStatus::UpdateAvailable,
        Status::Applying => ContentSetSyncStatus::Applying,
        Status::Stale => ContentSetSyncStatus::Stale,
        Status::NotReady => ContentSetSyncStatus::NotReady,
        Status::Error => ContentSetSyncStatus::Error,
    }
}

fn memory(memory: ::instances::MemorySettings) -> MemorySettings {
    MemorySettings {
        maximum: memory.maximum,
    }
}

fn window_size(
    ::instances::WindowSize(width, height): ::instances::WindowSize,
) -> WindowSize {
    WindowSize { width, height }
}

fn hooks(hooks: ::instances::Hooks) -> Hooks {
    Hooks {
        pre_launch: hooks.pre_launch,
        wrapper: hooks.wrapper,
        post_exit: hooks.post_exit,
    }
}

fn sandbox(
    sandbox: ::instances::SandboxOverrides,
    local: bool,
) -> SandboxOverrides {
    SandboxOverrides {
        mode: sandbox.mode.map(|mode| match mode {
            ::instances::SandboxMode::Never => SandboxMode::Never,
            ::instances::SandboxMode::Unrecognized => SandboxMode::Unrecognized,
            ::instances::SandboxMode::Always => SandboxMode::Always,
        }),
        allow_network: sandbox.allow_network,
        allow_downloads: sandbox.allow_downloads,
        allow_documents: sandbox.allow_documents,
        extra_paths: sandbox.extra_paths.filter(|_| local),
    }
}

fn visible_tabs(
    tabs: ::instances::InstanceTabVisibility,
) -> InstanceTabVisibility {
    InstanceTabVisibility {
        files: tabs.files,
        worlds: tabs.worlds,
        screenshots: tabs.screenshots,
    }
}

fn to_engine_edit(
    update: InstanceUpdate,
) -> Result<::instances::EditInstance, InvalidId> {
    Ok(::instances::EditInstance {
        install_stage: None,
        launcher_feature_version: None,
        name: update.name,
        icon_path: None,
        icon_config: None,
        update_channel: update.update_channel.map(to_engine_release_channel),
        link: update.link.map(to_engine_link).transpose()?,
        launch_overrides: Some(::instances::InstanceLaunchOverridesPatch {
            java_path: update.java_path,
            extra_launch_args: update.extra_launch_args,
            custom_env_vars: update.custom_env_vars.map(|vars| {
                vars.map(|vars| {
                    vars.into_iter().map(|var| (var.name, var.value)).collect()
                })
            }),
            memory: update.memory.map(|memory| {
                memory.map(|memory| ::instances::MemorySettings {
                    maximum: memory.maximum,
                })
            }),
            force_fullscreen: update.force_fullscreen,
            game_resolution: update.game_resolution.map(|size| {
                size.map(|size| {
                    ::instances::WindowSize(size.width, size.height)
                })
            }),
            hooks: update.hooks.map(|hooks| ::instances::Hooks {
                pre_launch: hooks.pre_launch,
                wrapper: hooks.wrapper,
                post_exit: hooks.post_exit,
            }),
            sandbox: update.sandbox.map(|sandbox| {
                ::instances::SandboxOverrides {
                    mode: sandbox.mode.map(|mode| match mode {
                        SandboxMode::Never => ::instances::SandboxMode::Never,
                        SandboxMode::Unrecognized => {
                            ::instances::SandboxMode::Unrecognized
                        }
                        SandboxMode::Always => ::instances::SandboxMode::Always,
                    }),
                    allow_network: sandbox.allow_network,
                    allow_downloads: sandbox.allow_downloads,
                    allow_documents: sandbox.allow_documents,
                    extra_paths: sandbox.extra_paths,
                }
            }),
            visible_tabs: update.visible_tabs.map(|tabs| {
                ::instances::InstanceTabVisibility {
                    files: tabs.files,
                    worlds: tabs.worlds,
                    screenshots: tabs.screenshots,
                }
            }),
        }),
        server: None,
        content_set_patch: Some(::instances::AppliedContentSetPatch {
            source_kind: None,
            game_version: update.game_version,
            protocol_version: Some(None),
            loader: update.loader.map(to_engine_loader),
            loader_version: update.loader_version,
        }),
        last_played: None,
        submitted_time_played: None,
        recent_time_played: None,
    })
}
