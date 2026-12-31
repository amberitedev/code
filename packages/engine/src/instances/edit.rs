use super::{InstanceError, Instances};
use crate::changes;
use crate::state::instances::{
    ContentSourceKind, Instance, InstanceKind, InstanceLaunchOverrides,
    InstanceLink, InstanceTabVisibility, RecordError,
    adapters::sqlite::{content_rows, instance_rows},
};
use crate::state::{
    ContentProblem, Hooks, InstanceInstallStage, InstanceMetadata,
    LauncherFeatureVersion, MemorySettings, ModLoader, ReleaseChannel,
    SandboxOverrides, ServerConfig, WindowSize,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

rsfx::import!({ IconConfig } from "@amberite/contracts/icons");

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct EditInstance {
    pub install_stage: Option<InstanceInstallStage>,
    pub launcher_feature_version: Option<LauncherFeatureVersion>,
    pub name: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "serde_with::rust::double_option"
    )]
    pub icon_path: Option<Option<String>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "serde_with::rust::double_option"
    )]
    pub icon_config: Option<Option<IconConfig>>,
    pub update_channel: Option<ReleaseChannel>,
    pub link: Option<InstanceLink>,
    /// How a player's game starts. A server has [`Self::server`] instead.
    pub launch_overrides: Option<InstanceLaunchOverridesPatch>,
    pub server: Option<ServerConfigPatch>,
    pub content_set_patch: Option<AppliedContentSetPatch>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "serde_with::rust::double_option"
    )]
    pub last_played: Option<Option<DateTime<Utc>>>,
    pub submitted_time_played: Option<u64>,
    pub recent_time_played: Option<u64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct InstanceLaunchOverridesPatch {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "serde_with::rust::double_option"
    )]
    pub java_path: Option<Option<String>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "serde_with::rust::double_option"
    )]
    pub extra_launch_args: Option<Option<Vec<String>>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "serde_with::rust::double_option"
    )]
    pub custom_env_vars: Option<Option<Vec<(String, String)>>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "serde_with::rust::double_option"
    )]
    pub memory: Option<Option<MemorySettings>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "serde_with::rust::double_option"
    )]
    pub force_fullscreen: Option<Option<bool>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "serde_with::rust::double_option"
    )]
    pub game_resolution: Option<Option<WindowSize>>,
    pub hooks: Option<Hooks>,
    pub sandbox: Option<SandboxOverrides>,
    pub visible_tabs: Option<InstanceTabVisibility>,
}

/// Changes to a server's [`ServerConfig`].
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ServerConfigPatch {
    pub memory_mb: Option<u32>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "serde_with::rust::double_option"
    )]
    pub java_args: Option<Option<Vec<String>>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "serde_with::rust::double_option"
    )]
    pub java_path: Option<Option<String>>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct AppliedContentSetPatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_kind: Option<ContentSourceKind>,
    pub game_version: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "serde_with::rust::double_option"
    )]
    pub protocol_version: Option<Option<u32>>,
    pub loader: Option<ModLoader>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "serde_with::rust::double_option"
    )]
    pub loader_version: Option<Option<String>>,
}

impl Instances {
    pub async fn edit(
        &self,
        instance_id: &str,
        patch: EditInstance,
    ) -> Result<InstanceMetadata, InstanceError> {
        if patch.content_set_patch.is_some()
            || patch.link.is_some()
            || patch.update_channel.is_some()
            || patch.install_stage.is_some()
        {
            let instance =
                instance_rows::get_instance_by_id(instance_id, &self.pool)
                    .await?
                    .ok_or(RecordError::NoInstance)?;
            if instance.install_stage.is_installing() && !self.host.is_install()
            {
                return Err(ContentProblem::Installing.into());
            }
        }
        self.apply_edit(instance_id, patch).await?;
        let instance = crate::state::get_instance(instance_id, &self.pool)
            .await?
            .ok_or(RecordError::NoInstance)?;
        changes::instance(&self.pool, instance_id);
        Ok(instance)
    }

    /// [`Self::edit`] even while the instance installs, and without telling who watches.
    pub(crate) async fn apply_edit(
        &self,
        instance_id: &str,
        patch: EditInstance,
    ) -> Result<Instance, InstanceError> {
        let pool = &self.pool;
        let _runtime_lease = if patch.launch_overrides.is_some()
            || patch.content_set_patch.is_some()
        {
            Some(self.store.runtime_cache_lock.read().await)
        } else {
            None
        };
        let modifies_content =
            patch.link.is_some() || patch.content_set_patch.is_some();
        let should_mark_shared_instance_stale = patch.link.is_some()
            || patch.content_set_patch.as_ref().is_some_and(|patch| {
                patch.source_kind.is_some()
                    || patch.game_version.is_some()
                    || patch.loader.is_some()
                    || patch.loader_version.is_some()
            });
        if modifies_content
            && crate::state::get_instance(instance_id, pool)
                .await?
                .is_some_and(|metadata| metadata.content_locked)
        {
            return Err(ContentProblem::Quarantined.into());
        }
        let now = Utc::now();

        // Reads what it changes in the same transaction: two edits at once must both stay.
        let instance = pool
            .with_transaction(async |tx| {
                let mut instance =
                    instance_rows::get_instance_by_id(instance_id, &mut *tx)
                        .await?
                        .ok_or(RecordError::NoInstance)?;
                apply_instance_patch(&mut instance, &patch, now);
                instance_rows::update_instance(&instance, &mut *tx).await?;

                match (patch.server, &mut instance.kind) {
                    (None, _) => {}
                    (Some(server), InstanceKind::Server(config)) => {
                        apply_server_patch(config, server);
                        instance_rows::update_server(
                            instance_id,
                            config,
                            &mut *tx,
                        )
                        .await?;
                    }
                    (Some(_), InstanceKind::Client(_)) => {
                        return Err(InstanceError::NotAServer);
                    }
                }

                if let Some(content_set_patch) = patch.content_set_patch {
                    let current = content_rows::get_applied_content_set(
                        instance_id,
                        &mut *tx,
                    )
                    .await?
                    .ok_or_else(|| {
                        RecordError::Stored(format!(
                            "instance {instance_id} has no applied content set"
                        ))
                    })?;
                    let changed = apply_content_set_patch(
                        current,
                        content_set_patch,
                        now,
                    );
                    content_rows::update_content_set(&changed, &mut *tx)
                        .await?;
                }

                if let Some(link) = &patch.link {
                    instance_rows::upsert_instance_link(
                        instance_id,
                        link,
                        &mut *tx,
                    )
                    .await?;
                }

                if let Some(launch_patch) = patch.launch_overrides {
                    let current = instance_rows::get_instance_launch_overrides(
                        instance_id,
                        &mut *tx,
                    )
                    .await?
                    .unwrap_or_else(|| {
                        InstanceLaunchOverrides::empty(instance_id.to_owned())
                    });
                    instance_rows::upsert_instance_launch_overrides(
                        &apply_launch_overrides_patch(current, launch_patch),
                        &mut *tx,
                    )
                    .await?;
                }

                if let Some(icon_config) = &patch.icon_config {
                    instance_rows::update_instance_icon_config(
                        instance_id,
                        icon_config.as_ref(),
                        &mut *tx,
                    )
                    .await?;
                } else if patch.icon_path.is_some() {
                    instance_rows::update_instance_icon_config(
                        instance_id,
                        None,
                        &mut *tx,
                    )
                    .await?;
                }

                Ok(instance)
            })
            .await?;

        if should_mark_shared_instance_stale {
            crate::state::mark_shared_instance_stale(instance_id, pool).await?;
        }

        Ok(instance)
    }
}

fn apply_instance_patch(
    instance: &mut Instance,
    patch: &EditInstance,
    now: DateTime<Utc>,
) {
    if let Some(install_stage) = patch.install_stage {
        instance.install_stage = install_stage;
    }
    if let Some(launcher_feature_version) = patch.launcher_feature_version {
        instance.launcher_feature_version = launcher_feature_version;
    }
    if let Some(name) = &patch.name {
        instance.name = name.clone();
    }
    if let Some(icon_path) = &patch.icon_path {
        instance.icon_path = icon_path.clone();
    }
    if let Some(update_channel) = patch.update_channel {
        instance.update_channel = update_channel;
    }
    if let Some(last_played) = &patch.last_played {
        instance.last_played = *last_played;
    }
    if let Some(submitted_time_played) = patch.submitted_time_played {
        instance.submitted_time_played = submitted_time_played;
    }
    if let Some(recent_time_played) = patch.recent_time_played {
        instance.recent_time_played = recent_time_played;
    }

    instance.modified = now;
}

fn apply_server_patch(config: &mut ServerConfig, patch: ServerConfigPatch) {
    if let Some(memory_mb) = patch.memory_mb {
        config.memory_mb = memory_mb;
    }
    if let Some(java_args) = patch.java_args {
        config.java_args = java_args;
    }
    if let Some(java_path) = patch.java_path {
        config.java_path = java_path;
    }
}

fn apply_content_set_patch(
    mut content_set: crate::state::instances::ContentSet,
    patch: AppliedContentSetPatch,
    now: DateTime<Utc>,
) -> crate::state::instances::ContentSet {
    if let Some(game_version) = patch.game_version {
        content_set.game_version = game_version;
    }
    if let Some(source_kind) = patch.source_kind {
        content_set.source_kind = source_kind;
    }
    if let Some(protocol_version) = patch.protocol_version {
        content_set.protocol_version = protocol_version;
    }
    if let Some(loader) = patch.loader {
        content_set.loader = loader;
    }
    if let Some(loader_version) = patch.loader_version {
        content_set.loader_version = loader_version;
    }

    content_set.modified = now;
    content_set
}

fn apply_launch_overrides_patch(
    mut overrides: InstanceLaunchOverrides,
    patch: InstanceLaunchOverridesPatch,
) -> InstanceLaunchOverrides {
    if let Some(java_path) = patch.java_path {
        overrides.java_path = java_path;
    }
    if let Some(extra_launch_args) = patch.extra_launch_args {
        overrides.extra_launch_args = extra_launch_args;
    }
    if let Some(custom_env_vars) = patch.custom_env_vars {
        overrides.custom_env_vars = custom_env_vars;
    }
    if let Some(memory) = patch.memory {
        overrides.memory = memory;
    }
    if let Some(force_fullscreen) = patch.force_fullscreen {
        overrides.force_fullscreen = force_fullscreen;
    }
    if let Some(game_resolution) = patch.game_resolution {
        overrides.game_resolution = game_resolution;
    }
    if let Some(hooks) = patch.hooks {
        overrides.hooks = hooks;
    }
    if let Some(sandbox) = patch.sandbox {
        overrides.sandbox = sandbox;
    }
    if let Some(visible_tabs) = patch.visible_tabs {
        overrides.visible_tabs = visible_tabs;
    }

    overrides
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::tests::{add_server, engine};

    #[tokio::test]
    async fn two_edits_at_once_both_stay() {
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path().to_path_buf()).await;
        add_server(&engine, "server", "server", 25565).await;
        let flags = vec!["-XX:+UseZGC".to_owned()];
        let memory = EditInstance {
            name: Some("Renamed".to_owned()),
            server: Some(ServerConfigPatch {
                memory_mb: Some(3072),
                ..Default::default()
            }),
            ..Default::default()
        };
        let java = EditInstance {
            server: Some(ServerConfigPatch {
                java_args: Some(Some(flags.clone())),
                ..Default::default()
            }),
            ..Default::default()
        };

        let (first, second) = tokio::join!(
            engine.instances.edit("server", memory),
            engine.instances.edit("server", java),
        );
        first.unwrap();
        second.unwrap();

        let server = instance_rows::get_instance_by_id("server", &engine.pool)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(server.name, "Renamed");
        let InstanceKind::Server(config) = server.kind else {
            panic!("a server stays a server");
        };
        assert_eq!(config.memory_mb, 3072);
        assert_eq!(config.java_args, Some(flags));
    }
}
