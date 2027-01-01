use super::diagnostics::install_step;
use super::events::InstallProgressReporter;
use super::model::{
    InstallPhaseDetails, InstallPhaseId, InstallProgressSecondary,
    SharedInstanceExternalFileData, SharedInstanceInstallData,
    SharedInstanceInstallModpack,
};
use super::new_worlds::{Goes, NewWorlds};
use super::runner::{install_pack, modpack_details};
use crate::ErrorKind;
use crate::api::instance::{
    CONFIG_FILE_TYPE, CONFIG_SYNC_ENABLED, is_shareable_file_path,
    shared_modpack_files,
};
use crate::api::pack::install_from::CreatePackLocation;
use crate::api::pack::install_mrpack::remove_file;
use crate::api::pack::sandboxed_install::{
    remove_server_pack, server_pack_files,
};
use crate::instances::files::InstanceFileWriter;
use crate::state::instances::adapters::sqlite::{content_rows, modpack_rows};
use crate::state::{
    ContentSetSyncStatus, ContentSourceKind, Engine, InstanceLink, ProjectType,
    SharedInstanceAttachmentInput, SharedInstanceRole,
};
use crate::util::fetch::{DownloadReason, REQWEST_CLIENT};
use crate::util::server_files;
use crate::workflows::RunProgress;
use anyhow::{Context, bail};
use futures::StreamExt;
use rsfx::sql_sqlite::SqliteClient;
use shared::safe_path::SafeRelativeUtf8UnixPathBuf;
use sharing::history::restore::{Carried, Origin, replaced};
use sharing::install::{
    ContentChanges, ContentProject, CurrentFile, DesiredFile, content_changes,
};
use sharing::versions::RemovedFileRules;
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

rsfx::import!({ Version } from "@amberite/contracts/modrinth");

/// Icon used for linked-server instances whose server has no icon of its own. A copy inside this
/// crate: Cargo records a file outside it by the absolute path of the checkout that compiled it,
/// and recompiles the engine everywhere once that checkout is gone.
const DEFAULT_SERVER_ICON: &[u8] =
    include_bytes!("../../assets/minecraft_server_icon.png");
const MAX_SHARED_INSTANCE_INITIAL_BUFFER_SIZE: u64 = 8 * 1024 * 1024;
const SHARED_INSTANCE_CONTENT_DOWNLOAD_CONCURRENCY: usize = 4;
const SHARED_INSTANCE_FILE_DOWNLOAD_CONCURRENCY: usize = 64;
const SHARED_INSTANCE_PROGRESS_INTERVAL: Duration = Duration::from_millis(500);

pub(crate) async fn attach_pending_shared_instance(
    instance_id: &str,
    data: &SharedInstanceInstallData,
    pool: &SqliteClient,
) -> crate::Result<()> {
    crate::state::attach_shared_instance(
        instance_id,
        SharedInstanceAttachmentInput {
            id: data.shared_instance_id.clone(),
            role: data.role,
            restored_from_remote: data.restored_from_remote,
            manager_id: data.manager_id.clone(),
            server_manager_name: data.server_manager_name.clone(),
            server_manager_icon_url: data.server_manager_icon_url.clone(),
            linked_user_id: data.linked_user_id.clone(),
            status: ContentSetSyncStatus::NotReady,
            applied_version: None,
            applied_backtrack_version: None,
            latest_version: Some(data.version),
        },
        pool,
    )
    .await?;
    Ok(())
}

/// The icon a linked-server instance should use: the server's own icon, or the
/// default server icon when it has none.
pub(super) async fn linked_server_icon(
    data: &SharedInstanceInstallData,
    state: &Engine,
) -> crate::Result<String> {
    match &data.server_manager_icon_url {
        Some(icon) => Ok(icon.clone()),
        None => Ok(state
            .icons
            .cache(bytes::Bytes::from_static(DEFAULT_SERVER_ICON))
            .await?
            .to_string_lossy()
            .to_string()),
    }
}

pub(crate) async fn finalize_shared_instance_attachment(
    instance_id: &str,
    data: &SharedInstanceInstallData,
    state: &Engine,
) -> crate::Result<()> {
    // An owner who restored a kept version stays its owner, with changes to push unless the
    // version is the latest.
    if let Some(owner) = crate::state::get_instance(instance_id, &state.pool)
        .await?
        .and_then(|metadata| metadata.shared_instance)
        .filter(|attachment| attachment.role == SharedInstanceRole::Owner)
    {
        // An update brings the latest, also when it is newer than the one known here.
        let latest = data.restore.is_none()
            || owner.latest_version == Some(data.version);
        if latest {
            keep_applied_files(instance_id, data, state).await?;
            crate::state::set_shared_instance_pushed_version(
                instance_id,
                None,
                &state.pool,
            )
            .await?;
        }
        return Ok(crate::state::set_shared_instance_sync_status(
            instance_id,
            if latest {
                ContentSetSyncStatus::UpToDate
            } else {
                ContentSetSyncStatus::Stale
            },
            if latest {
                Some(data.version)
            } else {
                owner.applied_version
            },
            if latest {
                Some(data.version)
            } else {
                owner.latest_version
            },
            &state.pool,
        )
        .await?);
    }
    if let Some(server) = &data.linked_server {
        let icon = linked_server_icon(data, state).await?;
        let icon_path =
            crate::api::instance::resolve_icon_path(Some(&icon), false, state)
                .await?;
        crate::api::instance::edit_icon(
            state,
            instance_id,
            icon_path.as_deref().map(std::path::Path::new),
        )
        .await?;
        state
            .worlds
            .ensure_managed_server(
                instance_id,
                data.server_manager_name
                    .clone()
                    .unwrap_or_else(|| data.name.clone()),
                server.domain.clone(),
            )
            .await?;
    }
    crate::state::attach_shared_instance(
        instance_id,
        SharedInstanceAttachmentInput {
            id: data.shared_instance_id.clone(),
            role: data.role,
            restored_from_remote: data.restored_from_remote,
            manager_id: data.manager_id.clone(),
            server_manager_name: data.server_manager_name.clone(),
            server_manager_icon_url: data.server_manager_icon_url.clone(),
            linked_user_id: data.linked_user_id.clone(),
            status: ContentSetSyncStatus::UpToDate,
            applied_version: Some(data.version),
            applied_backtrack_version: None,
            latest_version: Some(data.version),
        },
        &state.pool,
    )
    .await?;
    keep_applied_files(instance_id, data, state).await
}

async fn keep_applied_files(
    instance_id: &str,
    data: &SharedInstanceInstallData,
    state: &Engine,
) -> crate::Result<()> {
    crate::api::instance::set_applied_files(
        instance_id,
        data.version,
        &data.applied_files,
        &state.pool,
    )
    .await
}

/// A Modrinth version an update may replace, at its path in the instance.
type CurrentSharedInstanceProject = ContentProject<String>;

/// A carried file an update may replace, by its path in the instance.
type CurrentSharedInstanceExternalFile = CurrentFile<String>;

type SharedInstanceExternalFileKey = (ProjectType, String);

#[derive(Default)]
struct CurrentSharedInstanceContent {
    projects: HashMap<String, CurrentSharedInstanceProject>,
    external_files: HashMap<
        SharedInstanceExternalFileKey,
        CurrentSharedInstanceExternalFile,
    >,
}

#[derive(Default)]
struct DesiredSharedInstanceContent {
    projects: HashMap<String, ContentProject>,
    external_files: HashMap<
        SharedInstanceExternalFileKey,
        DesiredFile<SharedInstanceExternalFileData>,
    >,
    config_files: Vec<SharedInstanceExternalFileData>,
}

#[derive(Default)]
struct SharedInstanceApplyPlan {
    configuration_changed: bool,
    changes: ContentChanges<String, String, SharedInstanceExternalFileData>,
    config_files: Vec<SharedInstanceExternalFileData>,
    modpack_toggles: Vec<(String, bool)>,
    modpack_removals: Vec<String>,
}

impl SharedInstanceApplyPlan {
    async fn build(
        metadata: &crate::state::InstanceMetadata,
        data: &SharedInstanceInstallData,
        state: &Engine,
    ) -> crate::Result<Self> {
        if shared_instance_update_requires_full_apply(metadata, data) {
            return Ok(Self {
                configuration_changed: true,
                ..Default::default()
            });
        }

        let owner = owner_shared_content(data, state).await?;
        let current =
            current_shared_instance_content(metadata, owner.as_ref(), state)
                .await?;
        let desired = desired_shared_instance_content(data, state).await?;
        let modpack_changes =
            shared_modpack_toggles(metadata, data, state).await?;
        if modpack_changes.missing {
            return Ok(Self {
                configuration_changed: true,
                ..Default::default()
            });
        }
        // Versions that are still requested but whose metadata is
        // unavailable are missing from `desired`; keep them installed.
        let mut current_projects = current.projects;
        current_projects.retain(|version_id, _| {
            desired.projects.contains_key(version_id)
                || !data.modrinth_ids.contains(version_id)
        });
        // Which versions and files go, change and come is `crate::sharing`'s, as on a Core.
        Ok(Self {
            changes: content_changes(
                current_projects,
                current.external_files,
                desired.projects,
                desired.external_files,
            ),
            config_files: desired.config_files,
            modpack_toggles: modpack_changes.toggles,
            modpack_removals: modpack_changes.removals,
            ..Default::default()
        })
    }

    fn content_change_count(&self) -> u64 {
        (self.changes.project_updates.len()
            + self.changes.project_additions.len()
            + self.changes.file_updates.len()
            + self.changes.file_additions.len()
            + self.config_files.len()) as u64
    }
}

/// Boxes the stage before its caller polls it.
#[inline(never)]
pub(crate) fn apply_shared_instance_update(
    report: &RunProgress,
    state: &Engine,
    instance_id: &str,
    data: &SharedInstanceInstallData,
) -> impl std::future::Future<Output = crate::Result<()>> + Send {
    install_step(
        report.execution_id(),
        "plan_shared_instance_update",
        move || {
            apply_shared_instance_update_inner(report, state, instance_id, data)
        },
    )
}

async fn apply_shared_instance_update_inner(
    report: &RunProgress,
    state: &Engine,
    instance_id: &str,
    data: &SharedInstanceInstallData,
) -> crate::Result<()> {
    let metadata = crate::state::instances::commands::get_instance_metadata(
        instance_id,
        &state.pool,
    )
    .await?
    .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    remove_left_configs(instance_id, data, state).await?;
    let plan = SharedInstanceApplyPlan::build(&metadata, data, state).await?;

    if !plan.configuration_changed && data.linked_server.is_some() {
        state
            .worlds
            .lists()
            .discard_modpack_servers(instance_id)
            .await?;
    }

    tracing::info!(job = %report.execution_id(), instance_id, full_apply = plan.configuration_changed, "Applying shared instance update");
    if plan.configuration_changed {
        install_step(report.execution_id(), "reinstall_shared_instance", || {
            reinstall_shared_instance(report, state, instance_id, data)
        })
        .await
    } else {
        install_step(
            report.execution_id(),
            "apply_shared_instance_changes",
            || {
                apply_shared_instance_changes(
                    report,
                    state,
                    instance_id,
                    data,
                    plan,
                )
            },
        )
        .await
    }
}

async fn reinstall_shared_instance(
    report: &RunProgress,
    state: &Engine,
    instance_id: &str,
    data: &SharedInstanceInstallData,
) -> crate::Result<()> {
    state.before_pack_update(instance_id).await?;
    remove_existing_shared_instance_content(instance_id, data, state).await?;
    apply_shared_instance_content(report, state, instance_id, data).await?;
    if data.modpack.is_none() {
        let overrides = crate::state::PackOverrides {
            servers: crate::state::PackServers::Untouched,
            game_options: None,
        };
        state.after_pack_update(instance_id, overrides).await?;
    }
    Ok(())
}

async fn apply_shared_instance_changes(
    report: &RunProgress,
    state: &Engine,
    instance_id: &str,
    data: &SharedInstanceInstallData,
    plan: SharedInstanceApplyPlan,
) -> crate::Result<()> {
    report.update(
        InstallPhaseId::PreparingInstance,
        None,
        InstallPhaseDetails::Instance {
            name: data.name.clone(),
        },
    );

    let content_change_count = plan.content_change_count();
    if content_change_count > 0 {
        report.downloading(0, content_change_count, None);
    }

    for project in plan.changes.project_removals {
        state
            .content_files
            .remove_project(instance_id, &project.item)
            .await?;
    }

    for path in plan.changes.file_removals {
        state
            .content_files
            .remove_project(instance_id, &path)
            .await?;
    }

    for path in plan.modpack_removals {
        state
            .content_files
            .remove_project(instance_id, &path)
            .await?;
    }

    for (path, enabled) in plan.modpack_toggles {
        state
            .content_files
            .toggle_disable_project(instance_id, &path, Some(enabled))
            .await?;
    }

    let worlds = NewWorlds::of(state, instance_id).await?;
    let partial = partial_worlds(&worlds, data, false, state).await?;
    install_shared_instance_downloads(
        report,
        state,
        instance_id,
        plan.changes
            .project_updates
            .iter()
            .map(|(current, desired)| SharedInstanceModInstall {
                version_id: &desired.version_id,
                reason: DownloadReason::Update,
                replaces: Some(current),
            })
            .chain(plan.changes.project_additions.iter().map(|project| {
                SharedInstanceModInstall {
                    version_id: &project.version_id,
                    reason: DownloadReason::Standalone,
                    replaces: None,
                }
            }))
            .collect(),
        plan.changes
            .file_updates
            .iter()
            .chain(&plan.changes.file_additions)
            .chain(&plan.config_files)
            .collect(),
        content_change_count,
        &worlds,
        &partial,
    )
    .await?;
    ensure_shared_instance_additions_enabled(instance_id, data, state).await?;

    state
        .instances
        .edit(
            instance_id,
            crate::state::EditInstance {
                name: Some(data.name.clone()),
                link: Some(shared_instance_link(data.modpack.as_ref())),
                ..Default::default()
            },
        )
        .await?;

    Ok(())
}

/// Delete the config files that left the share where the member's copy is still what the share
/// sent. One the member edited stays theirs, and so do every world and what a server is run by.
async fn remove_left_configs(
    instance_id: &str,
    data: &SharedInstanceInstallData,
    state: &Engine,
) -> crate::Result<()> {
    if data.removed_config_files.is_empty() {
        return Ok(());
    }
    let writer = state.files.writer(instance_id).await?;
    let worlds = NewWorlds::of(state, instance_id).await?;
    for file in &data.removed_config_files {
        if worlds.world_of(&file.file_name).is_some()
            || server_files::is_never_shared(&file.file_name)
        {
            continue;
        }
        let unedited = instance_has_shared_file(
            &writer,
            &file.file_name,
            file.file_size,
            Some(&file.sha1),
        )
        .await
        .unwrap_or(false);
        if unedited {
            let path = writer.destination(&file.file_name).await?;
            remove_file(&path)?;
        }
    }
    Ok(())
}

/// Whether the update would install the whole share again, with the instance as it is now.
pub(super) async fn shared_instance_update_reinstalls(
    metadata: &crate::state::InstanceMetadata,
    data: &SharedInstanceInstallData,
    state: &Engine,
) -> crate::Result<bool> {
    Ok(shared_instance_update_requires_full_apply(metadata, data)
        || shared_modpack_toggles(metadata, data, state).await?.missing)
}

fn shared_instance_update_requires_full_apply(
    metadata: &crate::state::InstanceMetadata,
    data: &SharedInstanceInstallData,
) -> bool {
    let (current_modpack_project_id, current_modpack_version_id) =
        match &metadata.link {
            InstanceLink::SharedInstance {
                modpack_project_id,
                modpack_version_id,
            } => (modpack_project_id.as_deref(), modpack_version_id.as_deref()),
            _ => return true,
        };
    let next_modpack_project_id = data
        .modpack
        .as_ref()
        .map(|modpack| modpack.project_id.as_str());
    let next_modpack_version_id = data
        .modpack
        .as_ref()
        .map(|modpack| modpack.version_id.as_str());

    current_modpack_project_id != next_modpack_project_id
        || current_modpack_version_id != next_modpack_version_id
        || metadata.applied_content_set.game_version != data.game_version
        || metadata.applied_content_set.loader != data.loader
        || metadata.applied_content_set.loader_version != data.loader_version
}

async fn current_shared_instance_content(
    metadata: &crate::state::InstanceMetadata,
    owner: Option<&OwnerSharedContent>,
    state: &Engine,
) -> crate::Result<CurrentSharedInstanceContent> {
    let entries = content_rows::get_content_entries(
        &metadata.applied_content_set.id,
        &state.pool,
    )
    .await?;
    let files =
        content_rows::get_instance_files(&metadata.instance.id, &state.pool)
            .await?
            .into_iter()
            .map(|file| (file.id.clone(), file))
            .collect::<HashMap<_, _>>();
    let version_ids_without_project = entries
        .iter()
        .filter(|entry| entry.source_kind == ContentSourceKind::SharedInstance)
        .filter(|entry| entry.project_id.is_none())
        .filter_map(|entry| entry.version_id.clone())
        .collect::<Vec<_>>();
    let versions_by_id =
        shared_instance_versions_by_id(&version_ids_without_project, state)
            .await?;
    let mut content = CurrentSharedInstanceContent::default();

    for entry in entries {
        let Some(file_id) = entry.file_id.as_ref() else {
            continue;
        };
        let Some(file) = files.get(file_id) else {
            continue;
        };
        if !replaced_by_shared_update(&entry, &file.file_name, owner) {
            continue;
        }

        if let Some(version_id) = entry.version_id.clone() {
            let Some(project_id) = entry.project_id.clone().or_else(|| {
                versions_by_id
                    .get(&version_id)
                    .map(|version| version.project_id.clone())
            }) else {
                continue;
            };

            content.projects.insert(
                version_id.clone(),
                CurrentSharedInstanceProject {
                    project_id,
                    version_id,
                    item: file.relative_path.clone(),
                },
            );
        } else {
            content.external_files.insert(
                (entry.project_type, file.file_name.clone()),
                CurrentSharedInstanceExternalFile {
                    sha1: (!file.missing).then(|| file.sha1.clone()),
                    item: file.relative_path.clone(),
                },
            );
        }
    }

    Ok(content)
}

async fn shared_modpack_toggles(
    metadata: &crate::state::InstanceMetadata,
    data: &SharedInstanceInstallData,
    state: &Engine,
) -> crate::Result<SharedModpackChanges> {
    for removed in &data.removed_files {
        removed.validate()?;
    }
    let Some(modpack) = &data.modpack else {
        if !data.removed_files.is_empty() {
            bail!(ErrorKind::InputError(
                "removed modpack files require a modpack id".to_string(),
            ));
        }
        return Ok(SharedModpackChanges::default());
    };
    let inherited = shared_modpack_files(&modpack.version_id, state).await?;
    if metadata.instance.kind.is_server() {
        return server_modpack_changes(metadata, data, inherited, state).await;
    }
    let entries = content_rows::get_content_entries(
        &metadata.applied_content_set.id,
        &state.pool,
    )
    .await?;
    let files =
        content_rows::get_instance_files(&metadata.instance.id, &state.pool)
            .await?
            .into_iter()
            .map(|file| (file.id.clone(), file))
            .collect::<HashMap<_, _>>();
    let mut changes = SharedModpackChanges::default();
    for inherited in inherited {
        let removed = inherited.is_removed(&data.removed_files);
        let enabled = !removed && !replaces(data, &inherited.path);
        let current = entries
            .iter()
            .filter(|entry| {
                entry.source_kind == ContentSourceKind::ModrinthModpack
            })
            .find_map(|entry| {
                let file =
                    entry.file_id.as_ref().and_then(|id| files.get(id))?;
                (file.relative_path.trim_end_matches(".disabled")
                    == inherited.path
                    && inherited.sha1.as_deref().map_or_else(
                        || {
                            inherited.version_id.is_none()
                                || entry.version_id == inherited.version_id
                        },
                        |hash| file.sha1 == hash,
                    ))
                .then_some((entry, file))
            });
        if let Some((entry, file)) = current {
            if removed {
                changes.removals.push(file.relative_path.clone());
            } else if file.enabled != enabled
                || entry.enabled != enabled
                || (enabled && file.missing)
            {
                changes.toggles.push((file.relative_path.clone(), enabled));
            }
        } else if enabled {
            // An explicit file can replace the pack's entry at the same path. Reinstall the pack to restore its bytes.
            changes.missing = true;
        }
    }
    Ok(changes)
}

/// Whether the share has its own file in place of the modpack's at `path`.
fn replaces(data: &SharedInstanceInstallData, path: &str) -> bool {
    data.external_files.iter().any(|file| {
        sharing::install::content_path(&file.file_type, &file.file_name)
            .is_some_and(|own| own == path)
    })
}

/// [`shared_modpack_toggles`] of a server, which leaves out what only players need and may have its
/// own version of a file.
async fn server_modpack_changes(
    metadata: &crate::state::InstanceMetadata,
    data: &SharedInstanceInstallData,
    inherited: Vec<sharing::install::ModpackFile>,
    state: &Engine,
) -> crate::Result<SharedModpackChanges> {
    let mut changes = SharedModpackChanges::default();
    let Some(wanted) = server_pack_files(state, metadata).await? else {
        changes.missing = true;
        return Ok(changes);
    };
    let placed =
        content_rows::tracked_files(&state.pool, &metadata.instance.id)
            .await?
            .into_iter()
            .filter(|(row, _)| row.by_pack())
            .map(|(row, sides)| (row.relative_path, (row.sha1, sides.enabled)))
            .collect::<HashMap<_, _>>();
    for file in inherited {
        let Some(sha1) = wanted.get(&file.path) else {
            continue;
        };
        let removed = file.is_removed(&data.removed_files);
        let enabled = !removed && !replaces(data, &file.path);
        match placed.get(&file.path).filter(|(placed, _)| placed == sha1) {
            Some(_) if removed => changes.removals.push(file.path),
            Some((_, on)) if *on != enabled => {
                changes.toggles.push((file.path, enabled));
            }
            None if enabled => changes.missing = true,
            _ => {}
        }
    }
    Ok(changes)
}

/// Inherited modpack file changes needed to match what the server shares.
///
/// Files the server does not share with players are removed rather than disabled.
#[derive(Default)]
struct SharedModpackChanges {
    toggles: Vec<(String, bool)>,
    removals: Vec<String>,
    missing: bool,
}

async fn ensure_shared_instance_additions_enabled(
    instance_id: &str,
    data: &SharedInstanceInstallData,
    state: &Engine,
) -> crate::Result<()> {
    let metadata = crate::state::instances::commands::get_instance_metadata(
        instance_id,
        &state.pool,
    )
    .await?
    .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    let entries = content_rows::get_content_entries(
        &metadata.applied_content_set.id,
        &state.pool,
    )
    .await?;
    let files = content_rows::get_instance_files(instance_id, &state.pool)
        .await?
        .into_iter()
        .map(|file| (file.id.clone(), file))
        .collect::<HashMap<_, _>>();
    for entry in entries {
        if entry.source_kind != ContentSourceKind::SharedInstance {
            continue;
        }
        let Some(file) = entry.file_id.as_ref().and_then(|id| files.get(id))
        else {
            continue;
        };
        let desired = entry
            .version_id
            .as_ref()
            .is_some_and(|id| data.modrinth_ids.contains(id))
            || data.external_files.iter().any(|external| {
                ProjectType::from_name(&external.file_type)
                    == Some(entry.project_type)
                    && external.file_name
                        == file.file_name.trim_end_matches(".disabled")
            });
        if desired && (!entry.enabled || !file.enabled || file.missing) {
            state
                .content_files
                .toggle_disable_project(
                    instance_id,
                    &file.relative_path,
                    Some(true),
                )
                .await?;
        }
    }
    Ok(())
}

/// The owner's own content a restore may replace (`sharing::history::restore`): what the
/// share carried at its last push (the newest entry of the owner's history) or carries in the
/// restored version.
type OwnerSharedContent = Carried<SharedInstanceExternalFileKey>;

/// The owner's [`OwnerSharedContent`] for a restore, with the projects of its versions, or `None`
/// for a member's update.
async fn owner_shared_content(
    data: &SharedInstanceInstallData,
    state: &Engine,
) -> crate::Result<Option<OwnerSharedContent>> {
    let Some(mut content) = data.restore.clone() else {
        return Ok(None);
    };
    let ids = content
        .version_ids
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>();
    content.project_ids = state
        .modrinth
        .versions(&ids)
        .await?
        .into_iter()
        .map(|version| version.project_id)
        .collect();
    Ok(Some(content))
}

/// Whether a shared update replaces `entry`, whose file is `file_name`, by the rule in
/// `sharing::history::restore`: a member keeps what they added themselves, and an owner
/// restoring a version keeps what they added since their last push (`owner`).
fn replaced_by_shared_update(
    entry: &crate::state::ContentEntry,
    file_name: &str,
    owner: Option<&OwnerSharedContent>,
) -> bool {
    let origin = match entry.source_kind {
        ContentSourceKind::SharedInstance => Origin::Share,
        ContentSourceKind::Local => Origin::Own,
        _ => Origin::Pack,
    };
    let enabled_name = file_name.strip_suffix(".disabled").unwrap_or(file_name);
    replaced(
        origin,
        owner,
        entry.version_id.as_deref(),
        entry.project_id.as_deref(),
        &(entry.project_type, enabled_name.to_owned()),
    )
}

async fn desired_shared_instance_content(
    data: &SharedInstanceInstallData,
    state: &Engine,
) -> crate::Result<DesiredSharedInstanceContent> {
    let versions_by_id =
        shared_instance_versions_by_id(&data.modrinth_ids, state).await?;
    let mut content = DesiredSharedInstanceContent::default();

    for version_id in &data.modrinth_ids {
        let Some(version) = versions_by_id.get(version_id) else {
            continue;
        };
        content.projects.insert(
            version.id.clone(),
            ContentProject {
                project_id: version.project_id.clone(),
                version_id: version.id.clone(),
                item: (),
            },
        );
    }

    for file in &data.external_files {
        if file.file_type == CONFIG_FILE_TYPE {
            if CONFIG_SYNC_ENABLED {
                content.config_files.push(file.clone());
            }
            continue;
        }
        let file_type = ProjectType::from_name(&file.file_type).ok_or(
            ErrorKind::InputError(format!(
                "unknown shared instance file type {}",
                file.file_type
            )),
        )?;
        content.external_files.insert(
            (file_type, file.file_name.clone()),
            DesiredFile {
                sha1: file.sha1.clone(),
                file: file.clone(),
            },
        );
    }

    Ok(content)
}

async fn shared_instance_versions_by_id(
    version_ids: &[String],
    state: &Engine,
) -> crate::Result<HashMap<String, Version>> {
    if version_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let mut ids = version_ids.iter().map(String::as_str).collect::<Vec<_>>();
    ids.sort_unstable();
    ids.dedup();
    // Fetch failures must fail the job rather than being silently treated as
    // unavailable versions; successful responses may still omit versions.
    let versions = state.modrinth.versions(&ids).await?;
    let versions_by_id = versions
        .into_iter()
        .map(|version| (version.id.clone(), version))
        .collect::<HashMap<_, _>>();

    for id in ids {
        if !versions_by_id.contains_key(id) {
            tracing::warn!(
                version_id = id,
                "Skipping shared instance version that is unavailable to this user"
            );
        }
    }

    Ok(versions_by_id)
}

/// Boxes the stage before its caller polls it.
#[inline(never)]
pub(crate) fn apply_shared_instance_content(
    report: &RunProgress,
    state: &Engine,
    instance_id: &str,
    data: &SharedInstanceInstallData,
) -> impl std::future::Future<Output = crate::Result<()>> + Send {
    install_step(
        report.execution_id(),
        "apply_shared_instance_content",
        move || {
            apply_shared_instance_content_inner(
                report,
                state,
                instance_id,
                data,
            )
        },
    )
}

async fn apply_shared_instance_content_inner(
    report: &RunProgress,
    state: &Engine,
    instance_id: &str,
    data: &SharedInstanceInstallData,
) -> crate::Result<()> {
    report.update(
        InstallPhaseId::PreparingInstance,
        None,
        InstallPhaseDetails::Instance {
            name: data.name.clone(),
        },
    );

    let worlds = NewWorlds::of(state, instance_id).await?;
    install_step(
        report.execution_id(),
        "install_shared_instance_base",
        || {
            install_shared_instance_base(
                report,
                state,
                instance_id,
                data,
                &worlds,
            )
        },
    )
    .await?;
    install_step(
        report.execution_id(),
        "install_shared_instance_additions",
        || {
            install_shared_instance_additions(
                report,
                state,
                instance_id,
                data,
                &worlds,
            )
        },
    )
    .await
}

/// Leaves the configs the share has its own of and the update does not write: nothing would put the
/// person's back over the pack's, or after the pack took its own away.
fn keep_shared_configs(worlds: &NewWorlds, data: &SharedInstanceInstallData) {
    let written: HashSet<_> = data
        .external_files
        .iter()
        .map(|file| &file.file_name)
        .collect();
    let shared = data.applied_files.iter();
    worlds.keep(
        shared
            .filter(|file| file.file_type == CONFIG_FILE_TYPE)
            .map(|file| &file.file_name)
            .filter(|path| !written.contains(path))
            .map(String::as_str),
    );
}

async fn install_shared_instance_base(
    report: &RunProgress,
    state: &Engine,
    instance_id: &str,
    data: &SharedInstanceInstallData,
    worlds: &NewWorlds,
) -> crate::Result<()> {
    if let Some(modpack) = data.modpack.clone() {
        keep_shared_configs(worlds, data);
        state
            .instances
            .edit(
                instance_id,
                crate::state::EditInstance {
                    link: Some(shared_instance_link(Some(&modpack))),
                    ..Default::default()
                },
            )
            .await?;
        let location = shared_instance_pack_location(modpack);
        report.update(
            InstallPhaseId::ResolvingPack,
            None,
            modpack_details(&location),
        );
        install_pack(
            report,
            location,
            instance_id.to_string(),
            DownloadReason::Modpack,
            true,
            state,
            data.linked_server.is_some(),
            data.linked_server.is_some(),
            worlds,
        )
        .await?;
    } else {
        state
            .instances
            .edit(
                instance_id,
                crate::state::EditInstance {
                    content_set_patch: Some(
                        crate::state::AppliedContentSetPatch {
                            source_kind: Some(
                                ContentSourceKind::SharedInstance,
                            ),
                            game_version: Some(data.game_version.clone()),
                            protocol_version: Some(None),
                            loader: Some(data.loader),
                            loader_version: Some(data.loader_version.clone()),
                        },
                    ),
                    ..Default::default()
                },
            )
            .await?;
        report.update(
            InstallPhaseId::DownloadingMinecraft,
            None,
            InstallPhaseDetails::Minecraft {
                game_version: data.game_version.clone(),
                loader: data.loader,
            },
        );
        let context =
            crate::state::instances::commands::get_instance_launch_context(
                instance_id,
                &state.pool,
            )
            .await?
            .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
        state
            .games
            .install(
                &context,
                false,
                &InstallProgressReporter::run(report.clone()),
            )
            .await?;
        if data.linked_server.is_some() {
            state
                .worlds
                .lists()
                .discard_modpack_servers(instance_id)
                .await?;
        }
    }

    Ok(())
}

async fn install_shared_instance_additions(
    report: &RunProgress,
    state: &Engine,
    instance_id: &str,
    data: &SharedInstanceInstallData,
    worlds: &NewWorlds,
) -> crate::Result<()> {
    let metadata = crate::state::instances::commands::get_instance_metadata(
        instance_id,
        &state.pool,
    )
    .await?
    .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    let changes = shared_modpack_toggles(&metadata, data, state).await?;
    if changes.missing {
        bail!(ErrorKind::InputError(
            "shared modpack content is missing after installation".to_string(),
        ));
    }
    for path in changes.removals {
        state
            .content_files
            .remove_project(instance_id, &path)
            .await?;
    }
    for (path, enabled) in changes.toggles {
        state
            .content_files
            .toggle_disable_project(instance_id, &path, Some(enabled))
            .await?;
    }

    if !data.modrinth_ids.is_empty() || !data.external_files.is_empty() {
        let content_change_count =
            data.modrinth_ids.len() as u64 + data.external_files.len() as u64;
        let partial = partial_worlds(worlds, data, true, state).await?;
        install_shared_instance_downloads(
            report,
            state,
            instance_id,
            data.modrinth_ids
                .iter()
                .map(|version_id| SharedInstanceModInstall {
                    version_id,
                    reason: DownloadReason::Standalone,
                    replaces: None,
                })
                .collect(),
            data.external_files.iter().collect(),
            content_change_count,
            worlds,
            &partial,
        )
        .await?;
    } else {
        worlds.move_in(state).await?;
    }
    ensure_shared_instance_additions_enabled(instance_id, data, state).await?;

    state
        .instances
        .edit(
            instance_id,
            crate::state::EditInstance {
                name: Some(data.name.clone()),
                link: Some(shared_instance_link(data.modpack.as_ref())),
                ..Default::default()
            },
        )
        .await?;

    Ok(())
}

async fn remove_existing_shared_instance_content(
    instance_id: &str,
    data: &SharedInstanceInstallData,
    state: &Engine,
) -> crate::Result<()> {
    let metadata = crate::state::instances::commands::get_instance_metadata(
        instance_id,
        &state.pool,
    )
    .await?
    .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    let entries = content_rows::get_content_entries(
        &metadata.applied_content_set.id,
        &state.pool,
    )
    .await?;
    let owner = owner_shared_content(data, state).await?;
    let files = content_rows::get_instance_files(instance_id, &state.pool)
        .await?
        .into_iter()
        .map(|file| (file.id.clone(), file))
        .collect::<HashMap<_, _>>();
    // What replaces a server's pack goes by the files it tracks, so those stay until then.
    let is_server = metadata.instance.kind.is_server();
    let managed_ids = entries
        .iter()
        .filter(|entry| {
            (entry.source_kind.is_shared_instance_managed() && !is_server)
                || entry
                    .file_id
                    .as_ref()
                    .and_then(|id| files.get(id))
                    .is_some_and(|file| {
                        replaced_by_shared_update(
                            entry,
                            &file.file_name,
                            owner.as_ref(),
                        )
                    })
        })
        .filter_map(|entry| entry.file_id.clone())
        .collect::<HashSet<_>>();
    for file in files.into_values() {
        if managed_ids.contains(&file.id) {
            state
                .content_files
                .remove_project(instance_id, &file.relative_path)
                .await?;
        }
    }
    if is_server && data.modpack.is_none() {
        let worlds = NewWorlds::of(state, instance_id).await?;
        keep_shared_configs(&worlds, data);
        remove_server_pack(state, &metadata, &worlds).await?;
    }
    Ok(())
}

pub(super) fn shared_instance_pack_location(
    modpack: SharedInstanceInstallModpack,
) -> CreatePackLocation {
    CreatePackLocation::FromVersionId {
        project_id: modpack.project_id,
        version_id: modpack.version_id,
        title: modpack.title,
        icon_url: modpack.icon_url,
    }
}

pub(super) fn shared_instance_link(
    modpack: Option<&SharedInstanceInstallModpack>,
) -> InstanceLink {
    InstanceLink::SharedInstance {
        modpack_project_id: modpack.map(|modpack| modpack.project_id.clone()),
        modpack_version_id: modpack.map(|modpack| modpack.version_id.clone()),
    }
}

/// Bytes downloaded across every external file of an install, reported as the
/// secondary progress so the download manager can show size, speed and ETA.
struct DownloadedBytes {
    current: AtomicU64,
    total: u64,
}

impl DownloadedBytes {
    fn add(&self, bytes: u64) {
        self.current.fetch_add(bytes, Ordering::Relaxed);
    }

    fn progress(&self) -> InstallProgressSecondary {
        InstallProgressSecondary {
            current: self.current.load(Ordering::Relaxed).min(self.total),
            total: self.total,
        }
    }
}

struct SharedInstanceModInstall<'a> {
    version_id: &'a str,
    reason: DownloadReason,
    replaces: Option<&'a CurrentSharedInstanceProject>,
}

/// The worlds this install has only some files of: the share's that stayed the same are not in
/// `data`, nor the modpack's unless it is installed `with_modpack`. A member who deleted such a world
/// does not get half of it back.
async fn partial_worlds(
    worlds: &NewWorlds,
    data: &SharedInstanceInstallData,
    with_modpack: bool,
    state: &Engine,
) -> crate::Result<HashSet<String>> {
    let shared = data
        .applied_files
        .iter()
        .filter(|file| file.file_type == CONFIG_FILE_TYPE)
        .map(|file| file.file_name.as_str())
        .collect::<Vec<_>>();
    worlds.brings(shared.iter().copied());
    let brought = data
        .external_files
        .iter()
        .map(|file| file.file_name.as_str())
        .collect::<HashSet<_>>();
    let mut absent = shared
        .into_iter()
        .filter(|path| !brought.contains(path))
        .map(str::to_owned)
        .collect::<Vec<_>>();
    if let Some(modpack) = data.modpack.as_ref().filter(|_| !with_modpack) {
        let files =
            modpack_rows::get_modpack_files(&modpack.version_id, &state.pool)
                .await?;
        let side = worlds.side();
        absent.extend(files.into_iter().flat_map(|files| files.paths_on(side)));
    }
    worlds.brings(absent.iter().map(String::as_str));
    Ok(absent
        .iter()
        .filter_map(|path| worlds.world_of(path))
        .map(str::to_owned)
        .collect())
}

/// Mods and content files are installed before individual shared files, so
/// those files are checked against the content just installed. Data packs come
/// last: a server has them in its world, and one in there first would keep the
/// new world out. Larger downloads start first so a big download is not left
/// running alone at the end.
async fn install_shared_instance_downloads(
    report: &RunProgress,
    state: &Engine,
    instance_id: &str,
    mods: Vec<SharedInstanceModInstall<'_>>,
    files: Vec<&SharedInstanceExternalFileData>,
    total: u64,
    worlds: &NewWorlds,
    partial: &HashSet<String>,
) -> crate::Result<()> {
    let version_ids = mods
        .iter()
        .map(|install| install.version_id.to_string())
        .collect::<Vec<_>>();
    let versions = shared_instance_versions_by_id(&version_ids, state).await?;
    let mut mods = mods
        .into_iter()
        .filter_map(|install| {
            let version = versions.get(install.version_id)?;
            let file = version
                .files
                .iter()
                .find(|file| file.primary)
                .or_else(|| version.files.first());
            let size = file
                .and_then(|file| u64::try_from(file.size).ok())
                .unwrap_or(0);
            let project_type = file.and_then(|file| {
                ProjectType::get_from_version_file(
                    version.loaders.clone(),
                    &file.filename,
                )
            });
            Some((install, size, project_type))
        })
        .collect::<Vec<_>>();
    mods.sort_by_key(|(_, size, _)| Reverse(*size));
    let (mut shared_files, mut content_files): (Vec<_>, Vec<_>) = files
        .into_iter()
        .partition(|file| file.file_type == CONFIG_FILE_TYPE);
    let listed = shared_files.len();
    shared_files.retain(|file| !server_files::is_never_shared(&file.file_name));
    shared_files.retain(|file| match worlds.goes(&file.file_name) {
        Goes::Nowhere => false,
        Goes::IntoNew(world) => !partial.contains(world),
        Goes::ToItsPath | Goes::IntoWorld => true,
    });
    content_files.sort_by_key(|file| Reverse(file.file_size));
    shared_files.sort_by_key(|file| Reverse(file.file_size));
    let bytes = DownloadedBytes {
        current: AtomicU64::new(0),
        total: mods.iter().map(|(_, size, _)| size).sum::<u64>()
            + content_files
                .iter()
                .chain(&shared_files)
                .map(|file| file.file_size)
                .sum::<u64>(),
    };
    let mut completed = (listed - shared_files.len()) as u64;

    let (mod_packs, mods): (Vec<_>, Vec<_>) = mods
        .into_iter()
        .partition(|(_, _, kind)| *kind == Some(ProjectType::DataPack));
    let (file_packs, content_files): (Vec<_>, Vec<_>) =
        content_files.into_iter().partition(|file| {
            ProjectType::from_name(&file.file_type)
                == Some(ProjectType::DataPack)
        });
    for (mods, content_files, shared_files) in [
        (mods, content_files, shared_files),
        (mod_packs, file_packs, Vec::new()),
    ] {
        report_shared_instance_installs(
            futures::stream::iter(
                mods.into_iter()
                    .map(|(install, size, _)| {
                        install_shared_instance_mod(
                            instance_id,
                            install,
                            size,
                            state,
                            &bytes,
                        )
                    })
                    .collect::<Vec<_>>(),
            )
            .buffer_unordered(SHARED_INSTANCE_CONTENT_DOWNLOAD_CONCURRENCY),
            report,
            &mut completed,
            total,
            &bytes,
        )
        .await?;

        report_shared_instance_installs(
            futures::stream::iter(
                content_files
                    .into_iter()
                    .map(|file| {
                        install_shared_instance_external_file(
                            instance_id,
                            file,
                            state,
                            &bytes,
                        )
                    })
                    .collect::<Vec<_>>(),
            )
            .buffer_unordered(SHARED_INSTANCE_CONTENT_DOWNLOAD_CONCURRENCY),
            report,
            &mut completed,
            total,
            &bytes,
        )
        .await?;

        let writer = state.files.writer(instance_id).await?;
        report_shared_instance_installs(
            futures::stream::iter(
                shared_files
                    .into_iter()
                    .map(|file| {
                        install_shared_instance_file(
                            &writer, file, state, &bytes, worlds,
                        )
                    })
                    .collect::<Vec<_>>(),
            )
            .buffer_unordered(SHARED_INSTANCE_FILE_DOWNLOAD_CONCURRENCY),
            report,
            &mut completed,
            total,
            &bytes,
        )
        .await?;
        // A server's data packs go in its world. A player's worlds wait until nothing else is left.
        if worlds.side() == shared::Side::Server {
            worlds.move_in(state).await?;
        }
    }
    worlds.move_in(state).await
}

async fn install_shared_instance_mod(
    instance_id: &str,
    install: SharedInstanceModInstall<'_>,
    size: u64,
    state: &Engine,
    downloaded: &DownloadedBytes,
) -> crate::Result<()> {
    let counted = AtomicU64::new(0);
    let mut on_progress = |current: u64,
                           _total: u64|
     -> std::pin::Pin<
        Box<dyn Future<Output = crate::Result<()>> + Send>,
    > {
        let previous = counted.fetch_max(current, Ordering::Relaxed);
        downloaded.add(current.saturating_sub(previous));
        Box::pin(std::future::ready(Ok(())))
    };
    let project = state
        .modrinth_content
        .download_project_version_with_progress(
            instance_id,
            install.version_id,
            install.reason,
            install.replaces.map(|current| current.version_id.clone()),
            Some(&mut on_progress),
        )
        .await?;
    downloaded.add(size.saturating_sub(counted.load(Ordering::Relaxed)));

    let new_path = state
        .modrinth_content
        .add_downloaded_project_version(
            instance_id,
            project,
            ContentSourceKind::SharedInstance,
        )
        .await?;
    if let Some(current) = install.replaces
        && current.item != new_path
    {
        state
            .content_files
            .remove_project(instance_id, &current.item)
            .await?;
    }
    Ok(())
}

/// Drives concurrent content installs while reporting their progress.
///
/// The installs run on this task, so they only advance while `installs` is
/// polled. Awaiting anything in the loop body pauses all of them, possibly
/// between `BEGIN IMMEDIATE` and `COMMIT`. A database write awaited there
/// deadlocks on that held write lock until SQLite's busy timeout fails the run
/// with "database is locked". The phase is therefore stored before any install
/// is polled, and ticks only update live progress. Do not add database work to
/// the loop.
async fn report_shared_instance_installs(
    installs: impl futures::Stream<Item = crate::Result<()>>,
    report: &RunProgress,
    completed: &mut u64,
    total: u64,
    bytes: &DownloadedBytes,
) -> crate::Result<()> {
    report.downloading(*completed, total, Some(bytes.progress()));
    let mut installs = std::pin::pin!(installs);
    let mut ticker = tokio::time::interval_at(
        tokio::time::Instant::now() + SHARED_INSTANCE_PROGRESS_INTERVAL,
        SHARED_INSTANCE_PROGRESS_INTERVAL,
    );
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            result = installs.next() => match result {
                Some(result) => {
                    result?;
                    *completed += 1;
                }
                None => break,
            },
            _ = ticker.tick() => {
                report.downloading(*completed, total, Some(bytes.progress()));
            }
        }
    }
    report.downloading(*completed, total, Some(bytes.progress()));
    Ok(())
}

async fn install_shared_instance_external_file(
    instance_id: &str,
    file: &SharedInstanceExternalFileData,
    state: &Engine,
    downloaded: &DownloadedBytes,
) -> crate::Result<()> {
    validate_shared_instance_external_file_name(&file.file_name)?;

    let bytes = match (&file.local, &file.pool) {
        (Some(path), _) => {
            let bytes = crate::util::io::read(path).await?;
            downloaded.add(bytes.len() as u64);
            bytes
        }
        (None, Some(pool)) => {
            fetch_pooled_shared_instance_external_file(
                file,
                pool,
                &state.sessions,
                downloaded,
            )
            .await?
        }
        (None, None) => {
            download_shared_instance_external_file(file, downloaded).await?
        }
    };
    if bytes.len() as u64 != file.file_size {
        bail!(
            "shared instance external file {} has an unexpected size",
            file.file_name
        );
    }
    let bytes = bytes::Bytes::from(bytes);

    let project_type = ProjectType::from_name(&file.file_type).ok_or(
        ErrorKind::InputError(format!(
            "unknown shared instance file type {}",
            file.file_type
        )),
    )?;

    state
        .content_files
        .add_project_bytes(
            instance_id,
            &file.file_name,
            bytes,
            None,
            Some(project_type),
            ContentSourceKind::SharedInstance,
            None,
            None,
        )
        .await?;

    Ok(())
}

fn shared_instance_initial_buffer_size(
    file: &SharedInstanceExternalFileData,
) -> crate::Result<usize> {
    usize::try_from(file.file_size.min(MAX_SHARED_INSTANCE_INITIAL_BUFFER_SIZE))
        .context(ErrorKind::InputError(format!(
            "shared instance external file {} is too large",
            file.file_name
        )))
}

async fn fetch_pooled_shared_instance_external_file(
    file: &SharedInstanceExternalFileData,
    pool: &crate::self_hosted::pool::PoolFile,
    sessions: &crate::state::Sessions,
    downloaded: &DownloadedBytes,
) -> crate::Result<Vec<u8>> {
    use tokio::io::AsyncReadExt;

    let capacity = shared_instance_initial_buffer_size(file)?;
    let limit = file.file_size.saturating_add(1);
    crate::self_hosted::pool::fetch_file(
        sessions,
        pool,
        &|bytes| downloaded.add(bytes),
        |reader| async move {
            let mut bytes = Vec::with_capacity(capacity);
            reader.take(limit).read_to_end(&mut bytes).await?;
            Ok(bytes)
        },
    )
    .await
}

async fn download_shared_instance_external_file(
    file: &SharedInstanceExternalFileData,
    downloaded: &DownloadedBytes,
) -> crate::Result<Vec<u8>> {
    let response = REQWEST_CLIENT.get(&file.url).send().await?;

    if !response.status().is_success() {
        bail!(
            "shared instance external file download failed with status {}",
            response.status()
        );
    }

    if response
        .content_length()
        .is_some_and(|content_length| content_length != file.file_size)
    {
        bail!(
            "shared instance external file {} has an unexpected size",
            file.file_name
        );
    }

    let mut stream = response.bytes_stream();
    let mut bytes =
        Vec::with_capacity(shared_instance_initial_buffer_size(file)?);
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        let downloaded_size = (bytes.len() as u64)
            .checked_add(chunk.len() as u64)
            .ok_or(ErrorKind::InputError(format!(
                "shared instance external file {} is too large",
                file.file_name
            )))?;
        if downloaded_size > file.file_size {
            bail!(
                "shared instance external file {} has an unexpected size",
                file.file_name
            );
        }
        downloaded.add(chunk.len() as u64);
        bytes.extend_from_slice(&chunk);
    }

    Ok(bytes)
}

/// Shared files can be large, so they are streamed to
/// disk rather than held in memory.
async fn install_shared_instance_file(
    writer: &InstanceFileWriter,
    file: &SharedInstanceExternalFileData,
    state: &Engine,
    downloaded: &DownloadedBytes,
    worlds: &NewWorlds,
) -> crate::Result<()> {
    if !CONFIG_SYNC_ENABLED {
        downloaded.add(file.file_size);
        return Ok(());
    }
    if !is_shareable_file_path(&file.file_name) {
        bail!(ErrorKind::InputError(format!(
            "shared instance file {} is unsupported",
            file.file_name
        )));
    }
    let Some(target) = worlds.target(&file.file_name)? else {
        downloaded.add(file.file_size);
        return Ok(());
    };
    if instance_has_shared_file(
        writer,
        &target,
        file.file_size,
        file.sha1.as_deref(),
    )
    .await?
    {
        downloaded.add(file.file_size);
        return Ok(());
    }
    if let Some(path) = &file.local {
        let reader = tokio::fs::File::open(path).await?;
        downloaded.add(file.file_size);
        writer
            .write_from_reader(&target, reader, file.file_size)
            .await?;
        return Ok(());
    }
    if let Some(pool) = &file.pool {
        return crate::self_hosted::pool::fetch_file(
            &state.sessions,
            pool,
            &|bytes| downloaded.add(bytes),
            |reader| {
                let target = &target;
                async move {
                    writer
                        .write_from_reader(target, reader, file.file_size)
                        .await?;
                    Ok(())
                }
            },
        )
        .await;
    }

    let response = REQWEST_CLIENT.get(&file.url).send().await?;
    if !response.status().is_success() {
        bail!(
            "shared instance file download failed with status {}",
            response.status()
        );
    }
    if response
        .content_length()
        .is_some_and(|content_length| content_length != file.file_size)
    {
        bail!(
            "shared instance file {} has an unexpected size",
            file.file_name
        );
    }

    let reader = tokio_util::io::StreamReader::new(
        response.bytes_stream().map(|chunk| {
            let chunk = chunk
                .map_err(|error| std::io::Error::other(error.to_string()))?;
            downloaded.add(chunk.len() as u64);
            Ok::<_, std::io::Error>(chunk)
        }),
    );
    writer
        .write_from_reader(&target, reader, file.file_size)
        .await?;
    Ok(())
}

/// Whether the instance already has this exact shared file, so the download
/// can be skipped. Without a hash from the server it is treated as changed.
pub(crate) async fn instance_has_shared_file(
    writer: &InstanceFileWriter,
    file_name: &str,
    file_size: u64,
    sha1: Option<&str>,
) -> crate::Result<bool> {
    let Some(expected_sha1) = sha1 else {
        return Ok(false);
    };
    let path = writer.destination(file_name).await?;
    let is_same_size =
        tokio::fs::symlink_metadata(&path)
            .await
            .is_ok_and(|metadata| {
                metadata.is_file() && metadata.len() == file_size
            });
    if !is_same_size {
        return Ok(false);
    }

    let (_, sha1) = crate::util::content_hash::sha1_file_async(&path).await?;
    Ok(sha1.eq_ignore_ascii_case(expected_sha1))
}

fn validate_shared_instance_external_file_name(
    file_name: &str,
) -> crate::Result<()> {
    let path = SafeRelativeUtf8UnixPathBuf::try_from(file_name.to_string())
        .context(ErrorKind::InputError(format!(
            "shared instance external file {file_name} has an invalid file name"
        )))?;
    if file_name == "."
        || file_name.contains('/')
        || file_name.contains('\\')
        || path.components().count() != 1
    {
        bail!(ErrorKind::InputError(format!(
            "shared instance external file {file_name} has an invalid file name"
        )));
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::tests::{add_instance, add_server, engine};

    fn sha1(text: &str) -> String {
        sha1_smol::Sha1::from(text).digest().to_string()
    }

    /// An instance that follows a share.
    struct Member {
        dir: tempfile::TempDir,
        engine: std::sync::Arc<Engine>,
        instance: std::path::PathBuf,
    }

    const MEMBER: &str = "local:member";

    impl Member {
        async fn new(is_server: bool) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let engine = engine(dir.path().join("app")).await;
            if is_server {
                add_server(&engine, MEMBER, "member", 25565).await;
            } else {
                add_instance(&engine, MEMBER, "member").await;
            }
            let link = crate::state::EditInstance {
                link: Some(shared_instance_link(None)),
                ..Default::default()
            };
            engine.instances.apply_edit(MEMBER, link).await.unwrap();
            let instance = engine.directories.instances_dir().join("member");
            std::fs::create_dir_all(&instance).unwrap();
            Self {
                dir,
                engine,
                instance,
            }
        }

        fn read(&self, path: &str) -> Option<String> {
            std::fs::read_to_string(self.instance.join(path)).ok()
        }

        fn write(&self, path: &str, text: &str) {
            let path = self.instance.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }

        /// Applies a version: the files it sends with their type, the configs that `stayed` the
        /// same and the ones that `left` it.
        async fn apply(
            &self,
            sent: &[(&str, &str, &str)],
            stayed: &[&str],
            left: &[(&str, &str)],
        ) {
            let metadata =
                crate::state::get_instance(MEMBER, &self.engine.pool)
                    .await
                    .unwrap();
            let set = metadata.unwrap().applied_content_set;
            let files = sent.iter().map(|(file_type, path, text)| {
                let local = self.dir.path().join(sha1(text));
                std::fs::write(&local, text).unwrap();
                serde_json::json!({
                    "file_name": path, "file_type": file_type, "url": "",
                    "file_size": text.len(), "sha1": sha1(text), "local": local,
                })
            });
            let left = left.iter().map(|(path, text)| {
                serde_json::json!({
                    "file_name": path, "file_size": text.len(), "sha1": sha1(text),
                })
            });
            let stayed = stayed.iter().map(|path| {
                serde_json::json!({
                    "fileName": path, "fileType": CONFIG_FILE_TYPE, "fileSize": 1,
                    "sha1": "0".repeat(40), "sha256": "0".repeat(64),
                    "object": "0".repeat(64), "objectSize": 1,
                })
            });
            let data = serde_json::from_value(serde_json::json!({
                "shared_instance_id": "share", "manager_id": null,
                "name": "Friends", "version": 2, "modrinth_ids": [],
                "external_files": files.collect::<Vec<_>>(),
                "removed_config_files": left.collect::<Vec<_>>(),
                "applied_files": stayed.collect::<Vec<_>>(),
                "modpack": null, "game_version": set.game_version,
                "loader": set.loader, "loader_version": set.loader_version,
            }))
            .unwrap();
            let progress = self.engine.workflows.runs.progress("run");
            apply_shared_instance_update(
                &progress,
                &self.engine,
                MEMBER,
                &data,
            )
            .await
            .unwrap();
        }
    }

    /// Members of an adventure map's share get the map once. Then it is theirs.
    #[tokio::test]
    async fn a_share_places_a_whole_world_and_leaves_one_played_in_alone() {
        const LEVEL: &str = "saves/Map/level.dat";
        const REGION: &str = "saves/Map/region/a.mca";
        const PLAYER: &str = "saves/Map/playerdata/me.dat";
        const CONFIG: &str = CONFIG_FILE_TYPE;
        let member = Member::new(false).await;
        let made = [
            (CONFIG, LEVEL, "made"),
            (CONFIG, REGION, "made"),
            (CONFIG, "a.txt", "one"),
        ];
        member.apply(&made, &[], &[]).await;
        assert_eq!(member.read(LEVEL).as_deref(), Some("made"));
        assert_eq!(member.read(REGION).as_deref(), Some("made"));

        member.write(LEVEL, "played");
        member.write(PLAYER, "played");
        let remade = [(CONFIG, LEVEL, "remade"), (CONFIG, "a.txt", "two")];
        member.apply(&remade, &[], &[(REGION, "made")]).await;
        assert_eq!(member.read("a.txt").as_deref(), Some("two"));
        assert_eq!(member.read(LEVEL).as_deref(), Some("played"));
        assert_eq!(member.read(REGION).as_deref(), Some("made"));
        assert_eq!(member.read(PLAYER).as_deref(), Some("played"));

        // Without the region that stayed the same, it would be half a world.
        std::fs::remove_dir_all(member.instance.join("saves/Map")).unwrap();
        let again = [(CONFIG, LEVEL, "again"), (CONFIG, "a.txt", "three")];
        member.apply(&again, &[REGION], &[]).await;
        assert_eq!(member.read("a.txt").as_deref(), Some("three"));
        assert!(!member.instance.join("saves/Map").exists());
    }

    /// They say who may join and run commands, so a friend's share must not have a say in them.
    #[tokio::test]
    async fn a_share_never_writes_or_removes_the_files_a_server_is_run_by() {
        const CONFIG: &str = CONFIG_FILE_TYPE;
        let sent = [
            (CONFIG, "ops.json", "sent"),
            (CONFIG, "Whitelist.json", "sent"),
            (CONFIG, "banned-players.json", "sent"),
            (CONFIG, "banned-ips.json", "sent"),
            (CONFIG, "server.properties", "sent"),
            (CONFIG, "eula.txt", "sent"),
            (CONFIG, "permissions.yml", "sent"),
            // What Windows also calls `banned-players.json`.
            (CONFIG, "BANNED~1.JSO", "sent"),
            (CONFIG, "config/ops.json", "sent"),
        ];
        let server = Member::new(true).await;
        server.apply(&sent, &[], &[]).await;
        for (_, path, _) in &sent[..8] {
            assert_eq!(server.read(path), None, "a new server got {path}");
        }

        let own = [
            "ops.json",
            "whitelist.json",
            "banned-players.json",
            "server.properties",
        ];
        for path in own {
            server.write(path, "own");
        }
        server.apply(&sent, &[], &[]).await;
        let left = own.map(|path| (path, "own"));
        server.apply(&[], &[], &left).await;
        for path in own {
            assert_eq!(server.read(path).as_deref(), Some("own"), "{path}");
        }
        assert_eq!(server.read("config/ops.json").as_deref(), Some("sent"));
    }

    /// Or it is offered again, and writes over the configs they edited on this computer.
    #[tokio::test]
    async fn an_owners_update_is_recorded_with_its_files() {
        let owner = Member::new(false).await;
        let pool = &owner.engine.pool;
        crate::state::attach_shared_instance(
            MEMBER,
            SharedInstanceAttachmentInput {
                id: "share".into(),
                role: SharedInstanceRole::Owner,
                restored_from_remote: false,
                manager_id: None,
                server_manager_name: None,
                server_manager_icon_url: None,
                linked_user_id: None,
                status: ContentSetSyncStatus::UpToDate,
                applied_version: Some(1),
                applied_backtrack_version: None,
                latest_version: Some(1),
            },
            pool,
        )
        .await
        .unwrap();
        let data = serde_json::from_value(serde_json::json!({
            "shared_instance_id": "share", "manager_id": null,
            "name": "Friends", "version": 2, "modrinth_ids": [],
            "modpack": null, "game_version": "1.21.1", "loader": "vanilla",
            "loader_version": null,
        }));
        finalize_shared_instance_attachment(
            MEMBER,
            &data.unwrap(),
            &owner.engine,
        )
        .await
        .unwrap();
        let metadata = crate::state::get_instance(MEMBER, pool).await.unwrap();
        let attachment = metadata.unwrap().shared_instance.unwrap();
        assert_eq!(attachment.applied_version, Some(2));
        assert_eq!(attachment.latest_version, Some(2));
        assert_eq!(attachment.status, ContentSetSyncStatus::UpToDate);
        let files = || crate::api::instance::all_applied_files(MEMBER, pool);
        assert_eq!(files().await.unwrap().map(|(version, _)| version), Some(2));

        crate::state::clear_shared_instance(MEMBER, pool)
            .await
            .unwrap();
        assert!(files().await.unwrap().is_none(), "for its next share");
    }

    /// A data pack goes in the server's world, and the first one makes the folder. A server gets a
    /// share's as Modrinth versions, which are placed at the same moment as this file.
    #[tokio::test]
    async fn a_servers_new_world_is_not_kept_out_by_the_shares_data_pack() {
        let server = Member::new(true).await;
        let sent = [
            ("datapack", "a.zip", "pack"),
            (CONFIG_FILE_TYPE, "world/level.dat", "made"),
        ];
        server.apply(&sent, &[], &[]).await;
        assert_eq!(server.read("world/level.dat").as_deref(), Some("made"));
        let pack = server.read("world/datapacks/a.zip");
        assert_eq!(pack.as_deref(), Some("pack"));
    }
}
