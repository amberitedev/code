use super::client::*;
use super::diff::*;
use super::install::*;
use super::report::{PublishReport, PublishReportFile};
use super::types::*;
use super::*;
use crate::self_hosted::pool;
use ::instances::{
    content_store::{ReadableContent, StoredFileHandle},
    io::open_instance_folder,
};
use copal_files::Folder;
use futures::{StreamExt, TryStreamExt};
use sha2::{Digest, Sha256};
use sharing::diff::modpack_external_files;
use sharing::push;
use sharing::rules::{FolderEntry, SCAN_HEAD_SIZE, ShareFolder};
use sharing::shares::{Age, ReadShare};
use std::io::Read;
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};

rsfx::import!({ MAX_SHARE_BYTES } from "@amberite/contracts/limits");
rsfx::import!({ Share, ShareIcon } from "@amberite/contracts/backend");

#[tracing::instrument(skip(state))]
pub async fn unpublish_shared_instance(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<()> {
    state
        .instance_locks
        .shared(instance_id, async {
            let metadata = ::instances::get_instance(instance_id, &state.pool)
                .await?
                .ok_or(crate::ErrorKind::InputError(
                    "unknown instance".to_string(),
                ))?;
            let Some(attachment) = metadata.shared_instance.clone() else {
                return Ok(());
            };
            ensure_owner(&attachment)?;

            delete_remote_instance(&attachment.id, state).await?;
            super::history::forget_share_history(&attachment.id, state).await?;
            detach_local_shared_instance(instance_id, metadata.link, state)
                .await?;
            ::instances::changes::instance(&state.pool, instance_id);
            crate::share_changes::share(state, instance_id);

            Ok(())
        })
        .await
}

#[tracing::instrument(skip(state))]
pub async fn unpublish_remote_shared_instance(
    state: &Engine,
    shared_instance_id: &str,
) -> crate::Result<()> {
    delete_remote_instance(shared_instance_id, state).await?;
    super::history::forget_share_history(shared_instance_id, state).await
}

#[tracing::instrument(skip(state))]
pub async fn leave_remote_shared_instance(
    state: &Engine,
    shared_instance_id: &str,
) -> crate::Result<()> {
    let Some(user_id) = linked_amberite_user_id(state).await? else {
        bail!(crate::ErrorKind::NotLoggedIn);
    };

    leave_remote_share(shared_instance_id, user_id, state).await
}

#[tracing::instrument(skip(state))]
pub async fn unlink_shared_instance(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<()> {
    state
        .instance_locks
        .shared(instance_id, async {
            let metadata = ::instances::get_instance(instance_id, &state.pool)
                .await?
                .ok_or(crate::ErrorKind::InputError(
                    "unknown instance".to_string(),
                ))?;
            let Some(attachment) = metadata.shared_instance.clone() else {
                return Ok(());
            };
            ensure_member(&attachment)?;

            detach_local_shared_instance(instance_id, metadata.link, state)
                .await?;
            ::instances::changes::instance(&state.pool, instance_id);
            crate::share_changes::share(state, instance_id);

            Ok(())
        })
        .await
}

pub(super) async fn detach_local_shared_instance(
    instance_id: &str,
    link: InstanceLink,
    state: &Engine,
) -> crate::Result<()> {
    let link_patch = match link {
        InstanceLink::SharedInstance {
            modpack_project_id: Some(project_id),
            modpack_version_id: Some(version_id),
        } => Some((
            InstanceLink::ModrinthModpack {
                project_id,
                version_id,
            },
            ContentSourceKind::ModrinthModpack,
        )),
        InstanceLink::SharedInstance { .. } => {
            Some((InstanceLink::Unmanaged, ContentSourceKind::Local))
        }
        _ => None,
    };

    if let Some((link, source_kind)) = link_patch {
        state
            .instances
            .apply_edit(
                instance_id,
                EditInstance {
                    link: Some(link),
                    content_set_patch: Some(AppliedContentSetPatch {
                        source_kind: Some(source_kind),
                        ..Default::default()
                    }),
                    ..Default::default()
                },
            )
            .await?;
    }

    ::instances::commands::clear_shared_instance(instance_id, &state.pool)
        .await?;

    Ok(())
}

/// `file_paths` are the files to send with this version; files the latest version
/// shares stay shared unless they are in `removed_paths` or gone from the instance.
/// `on_progress` receives the uploaded and total bytes of the files the
/// shared instances service asks for. `server_core` is a Core the owner owns
/// that runs a linked server of this instance; the backend keeps the share's
/// home copy there.
#[tracing::instrument(skip(state, on_progress))]
pub async fn publish_shared_instance(
    state: &Engine,
    instance_id: &str,
    file_paths: Vec<String>,
    removed_paths: Vec<String>,
    server_core: Option<String>,
    on_progress: &(dyn Fn(u64, u64) + Send + Sync),
) -> crate::Result<SharedInstanceAttachment> {
    // Held until the owner's applied version is recorded: the backend knows the new version
    // first, and the publish preview judges the owner only under this lock.
    state
        .instance_locks
        .shared(
            instance_id,
            publish_shared_instance_inner(
                instance_id,
                &file_paths,
                &removed_paths,
                server_core.as_deref(),
                on_progress,
                state,
            ),
        )
        .await?;
    ::instances::changes::instance(&state.pool, instance_id);
    crate::share_changes::share(state, instance_id);

    shared_attachment(instance_id, state).await?.ok_or(
        crate::ErrorKind::InputError(
            "shared instance attachment was not persisted".to_string(),
        )
        .into(),
    )
}

#[tracing::instrument(skip(state))]
pub async fn get_shared_instance_publish_preview(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<Option<SharedInstancePublishPreview>> {
    let metadata = ::instances::get_instance(instance_id, &state.pool)
        .await?
        .ok_or(crate::ErrorKind::InputError(
        "unknown instance".to_string(),
    ))?;
    let Some(attachment) = metadata.shared_instance.clone() else {
        return Ok(None);
    };
    ensure_owner(&attachment)?;

    let (read, snapshot) = tokio::try_join!(
        read_share(&attachment.id, Age::Current, state),
        collect_publish_snapshot(&metadata, state),
    )?;
    let read = match read {
        SharedInstanceRemoteResponse::Available(read) => read,
        SharedInstanceRemoteResponse::Unavailable(reason) => {
            handle_unavailable_shared_instance_if_current_user(
                instance_id,
                &attachment,
                reason,
                state,
            )
            .await?;
            return Err(shared_instance_unavailable_error(reason));
        }
    };
    let version = latest_version(&read)?;
    let diffs =
        shared_instance_publish_diffs(&metadata, version, &snapshot, state)
            .await?;
    let shared = sharing::versions::configs(version)
        .map(|file| file.file_name.as_str())
        .collect::<HashSet<_>>();
    let mut files = snapshot.shared_files;
    for file in &mut files {
        file.shared = shared.contains(file.path.as_str());
    }
    // The owner's state is read again under the lock a publish holds, after the backend answered:
    // a publish of this instance has then either not reached the backend or recorded its version.
    state
        .instance_locks
        .shared(instance_id, async {
            let Some(mut attachment) = shared_attachment(instance_id, state)
                .await?
                .filter(|current| current.id == attachment.id)
            else {
                return Ok(());
            };
            // A publish that ended after the backend answered recorded a newer version.
            if attachment
                .latest_version
                .is_some_and(|latest| latest > version.version)
            {
                return Ok(());
            }
            ensure_owner_up_to_date(
                instance_id,
                &mut attachment,
                version,
                state,
            )
            .await?;
            // Only a change is news: a Core's panel refetches on this event, and that refetch
            // reads this preview again, so emitting every time loops.
            if set_shared_instance_publish_status(
                instance_id,
                &attachment,
                version,
                !diffs.is_empty(),
                state,
            )
            .await?
            {
                ::instances::changes::instance(&state.pool, instance_id);
                crate::share_changes::share(state, instance_id);
            }
            Ok::<_, crate::Error>(())
        })
        .await?;

    Ok(Some(SharedInstancePublishPreview {
        shared_instance_id: attachment.id,
        latest_version: version.version,
        diffs,
        files,
    }))
}

pub(super) async fn shared_instance_install_modpack(
    content: &VersionContent,
    state: &Engine,
) -> crate::Result<Option<crate::install::SharedInstanceInstallModpack>> {
    let Some(modpack_id) = sharing::versions::modpack_id(content) else {
        return Ok(None);
    };
    let modpack_version = state.modrinth.version(modpack_id).await?.ok_or(
        crate::ErrorKind::InputError(
            "shared instance modpack version was not found".to_string(),
        ),
    )?;
    let project = state.modrinth.project(&modpack_version.project_id).await?;

    Ok(Some(crate::install::SharedInstanceInstallModpack {
        project_id: modpack_version.project_id,
        version_id: modpack_version.id,
        title: project
            .as_ref()
            .map(|project| project.title.clone())
            .unwrap_or(modpack_version.name),
        icon_url: project.and_then(|project| project.raw_icon_url.flatten()),
    }))
}

pub(super) fn shared_instance_loader_version(
    loader_version: String,
) -> Option<String> {
    (!loader_version.is_empty()).then_some(loader_version)
}

/// The shared content installed now: Modrinth version ids, and the external files with the
/// SHA-1 of each.
pub(super) async fn current_shared_content(
    metadata: &::instances::InstanceMetadata,
    include_local_content: bool,
    state: &Engine,
) -> crate::Result<(Vec<String>, BTreeMap<ExternalFileKey, Option<String>>)> {
    let entries =
        ::instances::adapters::sqlite::content_rows::get_content_entries(
            &metadata.applied_content_set.id,
            &state.pool,
        )
        .await?;
    let files =
        ::instances::adapters::sqlite::content_rows::get_instance_files(
            &metadata.instance.id,
            &state.pool,
        )
        .await?
        .into_iter()
        .map(|file| (file.id.clone(), file))
        .collect::<HashMap<_, _>>();
    let unresolved_hashes = entries
        .iter()
        .filter(|entry| {
            entry.source_kind == ContentSourceKind::ModrinthModpack
                && entry.version_id.is_none()
        })
        .filter_map(|entry| entry.file_id.as_ref().and_then(|id| files.get(id)))
        .filter(|file| file.enabled && !file.missing)
        .map(|file| file.sha1.as_str())
        .collect::<Vec<_>>();
    let resolved_files = state
        .modrinth
        .files(&unresolved_hashes, Freshness::Fresh)
        .await?;
    let mut version_ids = Vec::new();
    let mut external_files = BTreeMap::new();
    for entry in entries {
        let include_entry = entry.source_kind.is_shared_instance_managed()
            || (include_local_content
                && entry.source_kind == ContentSourceKind::Local);
        if !include_entry
            || !entry.enabled
            || !sharing::rules::shares_content(entry.project_type.into())
            || (metadata.instance.kind.is_server()
                && entry.client_requirement
                    == ::instances::ContentRequirement::Unsupported)
        {
            continue;
        }
        let Some(file) = entry.file_id.as_ref().and_then(|id| files.get(id))
        else {
            continue;
        };
        if !file.enabled || file.missing {
            continue;
        }
        let version_id = entry.version_id.or_else(|| {
            (entry.source_kind == ContentSourceKind::ModrinthModpack)
                .then(|| {
                    resolved_files
                        .get(&file.sha1)
                        .map(|file| file.version_id.clone())
                })
                .flatten()
        });
        if let Some(version_id) = version_id {
            version_ids.push(version_id);
        } else {
            external_files.insert(
                ExternalFileKey {
                    content_type: entry.project_type.into(),
                    path: enabled_file_name(&file.file_name),
                },
                Some(file.sha1.clone()),
            );
        }
    }
    dedupe_strings(&mut version_ids);
    Ok((version_ids, external_files))
}

pub(super) struct CurrentPublishSnapshot {
    pub(super) version_ids: Vec<String>,
    pub(super) external_files: Vec<ExternalFileCandidate>,
    pub(super) disabled_project_ids: HashSet<String>,
    pub(super) disabled_version_ids: Vec<String>,
    pub(super) disabled_external_files: BTreeSet<ExternalFileKey>,
    pub(super) shared_files: Vec<SharedInstancePublishFile>,
    pub(super) removed_files: Vec<RemovedFile>,
    /// The files members get from the modpack itself, which Modrinth does not know.
    pub(super) modpack_external_files:
        BTreeMap<ExternalFileKey, Option<String>>,
    pub(super) effective_version_ids: Vec<String>,
}

/// Cached metadata can outlive a deleted or hidden version. Only publish version
/// IDs that other members can resolve; retain installed files as uploads.
pub(super) async fn collect_publish_snapshot(
    metadata: &::instances::InstanceMetadata,
    state: &Engine,
) -> crate::Result<CurrentPublishSnapshot> {
    let instance_path = state
        .directories
        .instances_dir()
        .join(&metadata.instance.path);
    state
        .modrinth_content
        .read_linked_modpack(&metadata.instance.id)
        .await?;
    let (items, shared_files) = if CONFIG_SYNC_ENABLED {
        tokio::try_join!(
            state.modrinth_content.list_content(
                &metadata.instance.id,
                None,
                Freshness::Any
            ),
            collect_shareable_files(
                &instance_path,
                metadata.instance.kind.side(),
            ),
        )?
    } else {
        (
            state
                .modrinth_content
                .list_content(&metadata.instance.id, None, Freshness::Any)
                .await?,
            Vec::new(),
        )
    };
    let mut items = items;
    let modpack_id = shared_modpack_id(&metadata.link);
    // `list_content` leaves out what a modpack or someone else's share placed.
    if modpack_id.is_some()
        || matches!(metadata.link, InstanceLink::SharedInstance { .. })
    {
        let managed = state.modrinth_content.list_linked_modpack_content(
            &metadata.instance.id,
            None,
            Freshness::Any,
        );
        items.extend(managed.await?);
    }
    let modpack_files = match modpack_id.as_deref() {
        Some(modpack_id) => shared_modpack_files(modpack_id, state).await?,
        None => Vec::new(),
    };
    let mut seen_paths = HashSet::new();
    items.retain(|item| seen_paths.insert(item.file_path.clone()));
    let enabled_versions = items
        .iter()
        .filter(|item| item.enabled)
        .filter_map(|item| {
            item.version.as_ref().map(|version| version.id.as_str())
        })
        .collect::<HashSet<_>>();
    let enabled_paths = items
        .iter()
        .filter(|item| item.enabled)
        .map(|item| item.file_path.trim_end_matches(".disabled"))
        .collect::<HashSet<_>>();
    // `dropped`: the modpack's files the owner removed or turned off.
    let (kept, dropped): (Vec<_>, Vec<_>) =
        modpack_files
            .iter()
            .partition(|file| match &file.version_id {
                Some(version_id) => {
                    enabled_versions.contains(version_id.as_str())
                }
                None => enabled_paths.contains(file.path.as_str()),
            });
    let removed_files = push::removed_files(dropped);
    let modpack_external_files = modpack_external_files(kept).collect();
    let mut effective_version_ids = Vec::new();
    let installed_version_ids = items
        .iter()
        .filter(|item| item.enabled)
        .filter_map(|item| {
            item.version.as_ref().map(|version| version.id.as_str())
        })
        .collect::<Vec<_>>();
    let available_version_ids = state
        .modrinth
        .fresh()
        .versions(&installed_version_ids)
        .await?
        .into_iter()
        .map(|version| version.id)
        .collect::<HashSet<_>>();
    let mut seen_version_ids = HashSet::new();
    let mut rows = Vec::new();
    let mut disabled_project_ids = HashSet::new();
    let mut disabled_version_ids = Vec::new();
    let mut seen_disabled_version_ids = HashSet::new();
    let mut disabled_external_files = BTreeSet::new();

    for item in items {
        if item.enabled {
            let version_id = item
                .version
                .as_ref()
                .map(|version| version.id.clone())
                .filter(|id| available_version_ids.contains(id));
            if let Some(version_id) = &version_id
                && seen_version_ids.insert(version_id.clone())
            {
                effective_version_ids.push(version_id.clone());
            }
            if version_id.is_none() && item.file_path.is_empty() {
                continue;
            }
            rows.push(push::ContentRow {
                from_modpack: modpack_id.is_some()
                    && matches!(
                        item.source_kind,
                        Some(
                            ContentSourceKind::ModrinthModpack
                                | ContentSourceKind::ServerProject
                        )
                    ),
                path: item.file_path,
                file_name: item.file_name,
                file_type: file_type(item.project_type),
                version_id,
            });
            continue;
        }

        let is_modpack = item.version.as_ref().is_some_and(|version| {
            modpack_id.as_deref() == Some(version.id.as_str())
        });
        if is_modpack {
            continue;
        }

        if item.version.is_none()
            && let Some(project) = item.project.as_ref()
        {
            disabled_project_ids.insert(project.id.clone());
        }

        if let Some(version) = item.version {
            if seen_disabled_version_ids.insert(version.id.clone()) {
                disabled_version_ids.push(version.id);
            }
            continue;
        }

        if item.file_path.is_empty() {
            continue;
        }

        disabled_external_files.insert(ExternalFileKey {
            content_type: item.project_type.into(),
            path: enabled_file_name(&item.file_name),
        });
    }

    let read = push::read_content(rows, &modpack_files);
    let mut seen_external_files = HashSet::new();
    let external_files = read
        .carried
        .into_iter()
        .filter(|row| {
            seen_external_files
                .insert((row.path.clone(), row.file_type.clone()))
        })
        .map(|row| ExternalFileCandidate {
            file_name: row.file_name,
            file_type: row.file_type,
            source: ExternalFileSource::InstanceFile(row.path),
        })
        .collect();
    let mut version_ids = read.modrinth_ids;
    dedupe_strings(&mut version_ids);

    Ok(CurrentPublishSnapshot {
        version_ids,
        external_files,
        disabled_project_ids,
        disabled_version_ids,
        disabled_external_files,
        shared_files,
        removed_files,
        modpack_external_files,
        effective_version_ids,
    })
}

pub(super) async fn shared_project_names(
    project_ids: &HashSet<String>,
    state: &Engine,
) -> crate::Result<HashMap<String, String>> {
    let project_id_refs =
        project_ids.iter().map(String::as_str).collect::<Vec<_>>();
    let projects = state.modrinth.fresh().projects(&project_id_refs).await?;

    Ok(projects
        .into_iter()
        .map(|project| (project.id, project.title))
        .collect())
}

pub(super) fn dedupe_strings(values: &mut Vec<String>) {
    let mut seen = HashSet::new();
    values.retain(|value| seen.insert(value.clone()));
}

pub(super) fn enabled_file_name(file_name: &str) -> String {
    file_name
        .strip_suffix(".disabled")
        .unwrap_or(file_name)
        .to_string()
}

pub(super) fn shared_instance_name(name: String) -> String {
    match name.trim() {
        "" => "Shared instance".to_string(),
        name => name.to_string(),
    }
}

/// Keeps the files of `version`, which the owner's instance has, for an update to one their other
/// computer makes.
async fn keep_applied(
    instance_id: &str,
    version: &SharedVersion,
    state: &Engine,
) -> crate::Result<()> {
    let files = &version.manifest.external_files;
    set_applied_files(instance_id, version.version, files, &state.pool).await?;
    let removed = &version.manifest.content.removed_files;
    set_removed_files(instance_id, removed, &state.pool).await
}

/// Records whether the owner's copy is ahead of the latest version. False when that is already
/// what is recorded, so nothing was written.
pub(super) async fn set_shared_instance_publish_status(
    instance_id: &str,
    attachment: &SharedInstanceAttachment,
    latest: &SharedVersion,
    has_changes: bool,
    state: &Engine,
) -> crate::Result<bool> {
    let latest_version = latest.version;
    let (status, applied_version) = if has_changes {
        (ContentSetSyncStatus::Stale, attachment.applied_version)
    } else {
        (ContentSetSyncStatus::UpToDate, Some(latest_version))
    };
    if attachment.status == status
        && attachment.applied_version == applied_version
        && attachment.latest_version == Some(latest_version)
    {
        return Ok(false);
    }
    if !has_changes {
        keep_applied(instance_id, latest, state).await?;
    }
    ::instances::commands::set_shared_instance_sync_status(
        instance_id,
        status,
        applied_version,
        Some(latest_version),
        &state.pool,
    )
    .await?;
    Ok(true)
}

pub(super) async fn publish_shared_instance_inner(
    instance_id: &str,
    file_paths: &[String],
    removed_paths: &[String],
    server_core: Option<&str>,
    on_progress: &(dyn Fn(u64, u64) + Send + Sync),
    state: &Engine,
) -> crate::Result<()> {
    let mut report = PublishReport::new(instance_id, file_paths);
    let result = publish_shared_instance_reported(
        instance_id,
        file_paths,
        removed_paths,
        server_core,
        on_progress,
        &mut report,
        state,
    )
    .await;
    report.finish(&result, &state.publish_reports);
    result
}

async fn publish_shared_instance_reported(
    instance_id: &str,
    file_paths: &[String],
    removed_paths: &[String],
    server_core: Option<&str>,
    on_progress: &(dyn Fn(u64, u64) + Send + Sync),
    report: &mut PublishReport,
    state: &Engine,
) -> crate::Result<()> {
    let publishing_account = linked_amberite_user_id(state).await?;
    let mut attachment = shared_attachment(instance_id, state).await?.ok_or(
        crate::ErrorKind::InputError(
            "instance is not attached to a shared instance".to_string(),
        ),
    )?;
    report.shared_instance_id = Some(attachment.id.clone());
    report.applied_version = attachment.applied_version;
    report.latest_version = attachment.latest_version;
    ensure_owner(&attachment)?;
    let mut latest =
        latest_to_change(instance_id, &mut attachment, Age::Any, state).await?;
    tracing::info!(
        instance_id,
        shared_instance_id = %attachment.id,
        applied_version = attachment.applied_version,
        latest_version = attachment.latest_version,
        "Publishing shared instance content"
    );

    ::instances::commands::set_shared_instance_sync_status(
        instance_id,
        ContentSetSyncStatus::Applying,
        attachment.applied_version,
        attachment.latest_version,
        &state.pool,
    )
    .await?;

    let mut result = publish_current_content(
        instance_id,
        &attachment.id,
        latest,
        file_paths,
        removed_paths,
        server_core,
        on_progress,
        report,
        state,
    )
    .await;
    // The share has a newer version than was known here. When this computer made that one too, the
    // push changes it instead.
    if has_kind(&result, |kind| {
        matches!(kind, crate::ErrorKind::SharedInstanceOwnerBehind)
    }) {
        report.step("The share has a newer version");
        state.shares.forget(&attachment.id);
        latest =
            latest_to_change(instance_id, &mut attachment, Age::Current, state)
                .await?;
        let made = latest.clone();
        result = publish_current_content(
            instance_id,
            &attachment.id,
            latest,
            file_paths,
            removed_paths,
            server_core,
            on_progress,
            report,
            state,
        )
        .await;
        // An earlier push made exactly this, and its answer was lost.
        if let Some(made) = made
            && has_kind(&result, |kind| {
                matches!(kind, crate::ErrorKind::PoolPushUnchanged)
            })
        {
            keep_applied(instance_id, &made, state).await?;
            result = Ok(made.version);
        }
    }

    if crate::self_hosted::accounts::enabled(&state.sessions)
        && (linked_amberite_user_id(state).await? != publishing_account
            || shared_attachment(instance_id, state)
                .await?
                .is_none_or(|current| current.id != attachment.id))
    {
        return Err(crate::ErrorKind::InputError(
            "The account or shared instance changed while publishing.".into(),
        )
        .into());
    }

    match result {
        Ok(version) => {
            tracing::info!(
                instance_id,
                shared_instance_id = %attachment.id,
                version,
                "Published shared instance content"
            );
            ::instances::commands::set_shared_instance_sync_status(
                instance_id,
                ContentSetSyncStatus::UpToDate,
                Some(version),
                Some(version),
                &state.pool,
            )
            .await?;
            ::instances::commands::set_shared_instance_pushed_version(
                instance_id,
                None,
                &state.pool,
            )
            .await?;
            if attachment.restored_from_remote {
                ::instances::commands::set_shared_instance_restored_from_remote(
                    instance_id,
                    false,
                    &state.pool,
                )
                .await?;
            }
            Ok(())
        }
        Err(error) => {
            tracing::warn!(
                instance_id,
                shared_instance_id = %attachment.id,
                error = %error,
                "Failed to publish shared instance content"
            );
            if report.created_version.is_some() {
                state.shares.forget(&attachment.id);
            }
            ::instances::commands::set_shared_instance_sync_status(
                instance_id,
                ContentSetSyncStatus::Error,
                attachment.applied_version,
                attachment.latest_version,
                &state.pool,
            )
            .await?;
            Err(error)
        }
    }
}

/// Whether the share of this attachment was never pushed, so the backend may not know it yet: the
/// account's first push makes it.
pub(super) fn is_unpublished(attachment: &SharedInstanceAttachment) -> bool {
    attachment.role == SharedInstanceRole::Owner
        && attachment.applied_version.is_none()
        && attachment.latest_version.is_none()
}

fn has_kind<T>(
    result: &crate::Result<T>,
    is: impl Fn(&crate::ErrorKind) -> bool,
) -> bool {
    matches!(result, Err(error) if crate::error_kinds(error).any(is))
}

/// The version a push of the instance changes, `None` for its first. It fails when the instance is
/// behind that one, as far as `age` lets it know: the backend refuses a push that changes any but
/// the latest.
async fn latest_to_change(
    instance_id: &str,
    attachment: &mut SharedInstanceAttachment,
    age: Age,
    state: &Engine,
) -> crate::Result<Option<SharedVersion>> {
    if age == Age::Any && is_unpublished(attachment) {
        return Ok(None);
    }
    match read_share(&attachment.id, age, state).await? {
        SharedInstanceRemoteResponse::Available(read) => {
            if let Some(version) = &read.version {
                ensure_owner_up_to_date(
                    instance_id,
                    attachment,
                    version,
                    state,
                )
                .await?;
            }
            Ok(read.ready().cloned())
        }
        SharedInstanceRemoteResponse::Unavailable(reason) => {
            handle_unavailable_shared_instance_if_current_user(
                instance_id,
                attachment,
                reason,
                state,
            )
            .await?;
            Err(shared_instance_unavailable_error(reason))
        }
    }
}

pub(super) async fn publish_current_content(
    instance_id: &str,
    shared_instance_id: &str,
    latest: Option<SharedVersion>,
    file_paths: &[String],
    removed_paths: &[String],
    server_core: Option<&str>,
    on_progress: &(dyn Fn(u64, u64) + Send + Sync),
    report: &mut PublishReport,
    state: &Engine,
) -> crate::Result<i32> {
    let _store_lease = state.content_store.lease().await;
    let metadata = ::instances::get_instance(instance_id, &state.pool)
        .await?
        .ok_or(crate::ErrorKind::InputError(
        "unknown instance".to_string(),
    ))?;
    report.instance_name = Some(metadata.instance.name.clone());
    report.game_version =
        Some(metadata.applied_content_set.game_version.clone());
    report.loader =
        Some(metadata.applied_content_set.loader.as_str().to_string());
    report.loader_version = metadata.applied_content_set.loader_version.clone();
    ensure_shareable_link(&metadata.link)?;
    let name = shared_instance_name(metadata.instance.name.clone());
    // Later changes to the icon go up as they are made.
    let icon = match latest {
        Some(_) => None,
        None => {
            share_icon(
                metadata.instance.icon_path.as_deref(),
                metadata.icon_config.as_ref(),
            )
            .await?
        }
    };
    let modpack_id = shared_modpack_id(&metadata.link);
    report.modpack_id = modpack_id.clone();
    let snapshot = collect_publish_snapshot(&metadata, state).await?;
    report.step("Collected instance content");
    let shared_files = if CONFIG_SYNC_ENABLED {
        shared_file_candidates(&snapshot.shared_files, file_paths)?
    } else {
        Vec::new()
    };
    let mut external_files = snapshot.external_files;
    external_files.extend(shared_files);
    tracing::debug!(
        instance_id,
        shared_instance_id,
        modpack_id = modpack_id.as_deref().unwrap_or("none"),
        modrinth_id_count = snapshot.version_ids.len(),
        external_file_count = external_files.len(),
        "Creating shared instance version"
    );
    report.modrinth_ids = snapshot.version_ids.clone();
    // Both held until the push ends, so each path keeps pointing at the file's bytes.
    let scratch = state.directories.caches_dir().join("pool");
    let copies = Arc::new(Copies::new(&scratch).await?);
    let sources = external_file_sources(
        &metadata.instance.path,
        &external_files,
        &copies,
        state,
    )
    .await?;
    let files = external_files
        .into_iter()
        .zip(&sources)
        .map(|(candidate, source)| push::PushFile {
            file_name: candidate.file_name,
            file_type: candidate.file_type,
            path: source.path().to_path_buf(),
        })
        .collect::<Vec<_>>();
    let (content, files) = push::build_version(
        share_scope(metadata.instance.kind.side()),
        push::VersionInput {
            modrinth_ids: snapshot.version_ids,
            modpack_id,
            removed_files: snapshot.removed_files,
            game_version: metadata.applied_content_set.game_version.clone(),
            loader: metadata.applied_content_set.loader.as_str().to_owned(),
            loader_version: metadata.applied_content_set.loader_version.clone(),
            files,
        },
    )
    .map_err(|error| crate::ErrorKind::InputError(error.to_string()))?;

    let locate = locate_config(
        state
            .directories
            .instances_dir()
            .join(&metadata.instance.path),
        &copies,
    );
    let backend = push_backend(&state.sessions)?;
    let result = push::push(
        &backend,
        &pool::STORE,
        push::Target {
            share_id: shared_instance_id,
            name: &name,
            icon: icon.as_ref(),
            latest: latest.as_ref(),
            server_core,
        },
        &content,
        files,
        push::KeptConfigs {
            scope: share_scope(metadata.instance.kind.side()),
            removed: removed_paths,
            locate: &locate,
        },
        &scratch,
        &remember_pushed_version(instance_id, &content, state),
        &mut |event| {
            if let push::PushEvent::Created(version) = event {
                state.shares.pushed(shared_instance_id, version);
            }
            report_push_event(report, on_progress, event);
        },
    )
    .await;
    match result {
        Ok(pushed) => {
            super::history::record_push(shared_instance_id, &pushed, state)
                .await;
            let version = pushed.version;
            let files = &pushed.manifest.external_files;
            set_applied_files(instance_id, version, files, &state.pool).await?;
            let removed = &pushed.manifest.content.removed_files;
            set_removed_files(instance_id, removed, &state.pool).await?;
            hold_pushed(
                shared_instance_id,
                &name,
                icon.as_ref(),
                pushed,
                state,
            )
            .await;
            Ok(version)
        }
        Err(push::PushError::Unavailable(reason)) => {
            let reason = unavailable_reason(reason);
            if reason == SharedInstanceUnavailableReason::AccessRevoked
                && !active_amberite_session_is_configured(state).await?
            {
                bail!(crate::ErrorKind::NotLoggedIn);
            }
            if let Some(attachment) = metadata.shared_instance.as_ref() {
                handle_unavailable_shared_instance_if_current_user(
                    instance_id,
                    attachment,
                    reason,
                    state,
                )
                .await?;
            }
            Err(shared_instance_unavailable_error(reason))
        }
        Err(error) => Err(push_error(error)),
    }
}

/// Takes the share as the push left it, so nothing after it asks the backend.
async fn hold_pushed(
    shared_instance_id: &str,
    name: &str,
    icon: Option<&ShareIcon>,
    pushed: push::Pushed,
    state: &Engine,
) {
    let version = SharedVersion {
        manifest: pushed.manifest,
        version: pushed.version,
        ready: true,
        download: None,
        reports: None,
    };
    if pushed.previous.is_some() {
        keep(shared_instance_id, state, |read| {
            if let Some(share) = &mut read.share {
                set_details(share, Some(name), icon);
            }
            read.version = Some(version);
        })
        .await;
        return;
    }
    // A share just made. Who its owner is, as its list of people shows them, only the backend
    // says, so `users` waits for the first call that answers them.
    let share =
        linked_amberite_user_id(state)
            .await
            .ok()
            .flatten()
            .map(|owner_id| {
                let mut share = Share {
                    owner_id,
                    name: name.to_owned(),
                    icon: None,
                    icon_config: None,
                    quarantine: false,
                    installed_once: false,
                    joined: true,
                    linked_server: None,
                    users: None,
                    latest: None,
                };
                set_details(&mut share, None, icon);
                share
            });
    let version = Some(version);
    hold(shared_instance_id, ReadShare { share, version }, state).await;
}

/// Where the push finds a config the latest version shares: the instance's copy, while it has
/// one.
fn locate_config(
    root: std::path::PathBuf,
    copies: &Arc<Copies>,
) -> impl Fn(
    String,
) -> futures::future::BoxFuture<
    'static,
    std::io::Result<Option<std::path::PathBuf>>,
> + Send
+ Sync
+ use<> {
    let copies = Arc::clone(copies);
    move |path: String| {
        let content = ReadableContent::Local {
            root: root.clone(),
            path,
        };
        let copies = Arc::clone(&copies);
        Box::pin(async move {
            let opened =
                tokio::task::spawn_blocking(move || content.open()).await?;
            match opened {
                Ok(file) => copies.copy(file).await.map(Some),
                // Gone, or a link or folder in its place.
                Err(error)
                    if matches!(
                        error.kind(),
                        std::io::ErrorKind::NotFound
                            | std::io::ErrorKind::InvalidInput
                    ) =>
                {
                    Ok(None)
                }
                Err(error) => Err(error),
            }
        })
    }
}

/// Copies of the instance's own files for one push, which reads each file more than once. The game
/// or server can change them meanwhile, or put a link to someone's private file in their place.
struct Copies {
    folder: tempfile::TempDir,
    /// How many bytes they are. Held during a copy, so two at once stay within the limit too.
    bytes: Mutex<u64>,
}

impl Copies {
    async fn new(scratch: &Path) -> std::io::Result<Self> {
        tokio::fs::create_dir_all(scratch).await?;
        Ok(Self {
            folder: tempfile::tempdir_in(scratch)?,
            bytes: Mutex::new(0),
        })
    }

    /// Where the copy of `file` is. Once the copies are more than a share can hold it fails, so a
    /// huge file does not fill the disk before the push refuses it.
    async fn copy(
        self: Arc<Self>,
        file: std::fs::File,
    ) -> std::io::Result<std::path::PathBuf> {
        tokio::task::spawn_blocking(move || {
            let mut bytes =
                self.bytes.lock().unwrap_or_else(PoisonError::into_inner);
            let left = (MAX_SHARE_BYTES as u64 + 1).saturating_sub(*bytes);
            let mut copy = tempfile::NamedTempFile::new_in(&self.folder)?;
            *bytes += std::io::copy(&mut file.take(left), copy.as_file_mut())?;
            if *bytes > MAX_SHARE_BYTES as u64 {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::FileTooLarge,
                    push::PushError::TooLarge,
                ));
            }
            let (_, path) = copy.keep()?;
            Ok(path)
        })
        .await?
    }
}

/// An instance's folder as [`sharing::rules::list_shareable`] reads it.
struct OpenFolder(Folder);

impl ShareFolder for OpenFolder {
    fn entries(&self, path: &str) -> std::io::Result<Vec<FolderEntry>> {
        let found = self.0.list((!path.is_empty()).then_some(path))?;
        Ok(found
            .into_iter()
            .filter_map(|(name, metadata)| {
                if metadata.is_dir() {
                    Some(FolderEntry::Dir(name))
                } else if metadata.is_file() {
                    let size = metadata.len();
                    Some(FolderEntry::File { name, size })
                } else {
                    None
                }
            })
            .collect())
    }

    fn head(&self, path: &str) -> Vec<u8> {
        let mut head = Vec::with_capacity(SCAN_HEAD_SIZE);
        if let Ok(Some(file)) = self.0.open_file(path) {
            let _ = file.take(SCAN_HEAD_SIZE as u64).read_to_end(&mut head);
        }
        head
    }
}

/// What a version holds. Its number would not name it: only the backend's answer has it, and the
/// backend gives an unfinished version's number to another push of the same bytes, whose content
/// and file names then replace the first's.
fn pushed_version(content: &VersionContent, files: &[ExternalFile]) -> String {
    let mut files = files
        .iter()
        .map(|file| (&file.file_type, &file.file_name, &file.sha256.0))
        .collect::<Vec<_>>();
    files.sort_unstable();
    let holds =
        serde_json::to_vec(&(content, files)).expect("a version is plain data");
    hex::encode(Sha256::digest(holds))
}

/// Records a version as this computer's before the backend gets it.
fn remember_pushed_version(
    instance_id: &str,
    content: &VersionContent,
    state: &Engine,
) -> impl Fn(&[ExternalFile]) -> futures::future::BoxFuture<'static, ()>
+ Send
+ Sync
+ use<> {
    let (instance_id, content, pool) =
        (instance_id.to_owned(), content.clone(), state.pool.clone());
    move |files| {
        let (instance_id, pool) = (instance_id.clone(), pool.clone());
        let pushed = pushed_version(&content, files);
        Box::pin(async move {
            let remember = async {
                let before =
                    ::instances::commands::shared_instance_pushed_version(
                        &instance_id,
                        &pool,
                    )
                    .await?
                    .unwrap_or_default();
                if before.contains(&pushed) {
                    return Ok(());
                }
                ::instances::commands::set_shared_instance_pushed_version(
                    &instance_id,
                    Some(format!("{before} {pushed}").trim()),
                    &pool,
                )
                .await
            };
            if let Err(error) = remember.await {
                tracing::warn!(
                    instance_id,
                    error = %error,
                    "Could not record a pushed version"
                );
            }
        })
    }
}

fn report_push_event(
    report: &mut PublishReport,
    on_progress: &(dyn Fn(u64, u64) + Send + Sync),
    event: push::PushEvent<'_>,
) {
    use push::PushEvent;

    match event {
        PushEvent::Dropped(names) => {
            report.step(format!(
                "Stopped sharing {} config files: {}",
                names.len(),
                names.join(", ")
            ));
        }
        PushEvent::Hashed(files) => {
            report.files = files
                .iter()
                .map(|file| PublishReportFile {
                    file_name: file.file_name.clone(),
                    file_type: file.file_type.clone(),
                    size: file.size,
                    sha256: hex::encode(file.sha256),
                    executable: file.executable,
                })
                .collect();
            report.step(format!("Hashed {} files", files.len()));
        }
        PushEvent::Encrypted(count) => {
            report.step(format!("Encrypted {count} files"));
        }
        PushEvent::Created(version) => {
            report.created_version = Some(version);
            report.step(format!("Created version {version}"));
        }
        PushEvent::Stored { objects, files } => {
            report.requested_files = Some(files);
            report.step(format!("Stored {objects} files on the Core"));
        }
        PushEvent::Progress(uploaded, total) => on_progress(uploaded, total),
        PushEvent::Confirmed => report.step("The Core confirmed the files"),
    }
}

/// The App's error for each way a push fails, worded for the push UI.
fn push_error(error: push::PushError) -> crate::Error {
    use push::PushError;
    use sharing_storage::client::StoreError;

    match error {
        PushError::Executable(file_name) => {
            crate::ErrorKind::SharedInstanceFileNotAllowed(file_name).into()
        }
        PushError::TooLarge => crate::ErrorKind::PoolTooLarge(format!(
            "A shared instance can hold at most {} of files.",
            ::instances::io::format_bytes(MAX_SHARE_BYTES as u64)
        ))
        .into(),
        PushError::FileChanged(file_name) => {
            crate::ErrorKind::InputError(format!(
                "{file_name} changed while it was being pushed. Push again."
            ))
            .into()
        }
        PushError::NoStorage => crate::ErrorKind::PoolNoStorage.into(),
        PushError::PushInFlight => crate::ErrorKind::PoolPushInFlight.into(),
        PushError::Behind => crate::ErrorKind::SharedInstanceOwnerBehind.into(),
        PushError::Unchanged => crate::ErrorKind::PoolPushUnchanged.into(),
        PushError::Refused(description) => {
            crate::ErrorKind::PoolTooLarge(description).into()
        }
        PushError::Unconfirmed => crate::ErrorKind::PoolPushUnconfirmed.into(),
        PushError::Store(StoreError::DiskFull) => {
            crate::ErrorKind::PoolDiskFull.into()
        }
        PushError::Store(StoreError::EgressSpent) => {
            crate::ErrorKind::PoolEgressSpent.into()
        }
        PushError::Io(error)
            if error.kind() == std::io::ErrorKind::FileTooLarge =>
        {
            push_error(PushError::TooLarge)
        }
        PushError::Io(error) => error.into(),
        PushError::Backend(error) => backend_error(error),
        error => anyhow::Error::new(error),
    }
}

const MAX_SERVER_LISTED: usize = 2000;

/// The files the owner can pick for a push (`rules::list_shareable`), none marked shared yet.
pub(super) async fn collect_shareable_files(
    instance_path: &std::path::Path,
    side: shared::Side,
) -> crate::Result<Vec<SharedInstancePublishFile>> {
    let instance_path = instance_path.to_path_buf();
    let limit = match side {
        shared::Side::Client => usize::MAX,
        shared::Side::Server => MAX_SERVER_LISTED,
    };
    let listed = tokio::task::spawn_blocking(move || {
        sharing::rules::list_shareable(
            share_scope(side),
            &OpenFolder(open_instance_folder(&instance_path)?),
            &BTreeSet::default(),
            limit,
        )
    })
    .await
    .context("failed to read instance directory")??;
    Ok(listed
        .files
        .into_iter()
        .map(|file| SharedInstancePublishFile {
            path: file.path,
            size: file.size,
            blocked: file.blocked,
            shared: file.shared,
        })
        .collect())
}

/// Each selected file is uploaded on its own under its instance-relative
/// path, matching how linked servers publish files.
fn shared_file_candidates(
    local_files: &[SharedInstancePublishFile],
    selected_paths: &[String],
) -> crate::Result<Vec<ExternalFileCandidate>> {
    let local_files = local_files
        .iter()
        .map(|file| (file.path.as_str(), file))
        .collect::<HashMap<_, _>>();
    let selected_paths = selected_paths
        .iter()
        .map(String::as_str)
        .collect::<BTreeSet<_>>();
    for path in &selected_paths {
        match local_files.get(path) {
            None => bail!(crate::ErrorKind::InputError(format!(
                "file {path} is unavailable for sharing"
            ))),
            Some(file) if file.blocked => {
                bail!(crate::ErrorKind::SharedInstanceFileNotAllowed(
                    path.to_string()
                ))
            }
            Some(_) => {}
        }
    }

    Ok(selected_paths
        .into_iter()
        .map(|path| ExternalFileCandidate {
            file_name: path.to_string(),
            file_type: CONFIG_FILE_TYPE.to_string(),
            source: ExternalFileSource::SharedFile(path.to_string()),
        })
        .collect())
}

pub(super) fn shared_modpack_id(link: &InstanceLink) -> Option<String> {
    match link {
        InstanceLink::ModrinthModpack { version_id, .. } => {
            Some(version_id.clone())
        }
        InstanceLink::ServerProjectModpack {
            content_version_id, ..
        } => Some(content_version_id.clone()),
        InstanceLink::SharedInstance {
            modpack_version_id: Some(version_id),
            ..
        } => Some(version_id.clone()),
        _ => None,
    }
}

pub(super) fn ensure_shareable_link(link: &InstanceLink) -> crate::Result<()> {
    if matches!(link, InstanceLink::ImportedModpack { .. }) {
        bail!(crate::state::SharingProblem::ImportedModpack);
    }

    Ok(())
}

/// Where a push reads a file.
enum PushSource {
    Stored(StoredFileHandle),
    Copy(std::path::PathBuf),
}

impl PushSource {
    fn path(&self) -> &Path {
        match self {
            Self::Stored(file) => file.path(),
            Self::Copy(path) => path,
        }
    }
}

/// Where each candidate's bytes are, held for as long as the caller reads them.
async fn external_file_sources(
    instance_path: &str,
    candidates: &[ExternalFileCandidate],
    copies: &Arc<Copies>,
    state: &Engine,
) -> crate::Result<Vec<PushSource>> {
    let sources = candidates
        .iter()
        .map(|candidate| {
            external_file_source(instance_path, candidate, copies, state)
        })
        .collect::<Vec<_>>();
    futures::stream::iter(sources)
        .buffered(4)
        .try_collect()
        .await
}

async fn external_file_source(
    instance_path: &str,
    candidate: &ExternalFileCandidate,
    copies: &Arc<Copies>,
    state: &Engine,
) -> crate::Result<PushSource> {
    let content = match &candidate.source {
        ExternalFileSource::InstanceFile(file_path) => {
            let instance = ::instances::adapters::sqlite::instance_rows::get_instance_by_path(instance_path, &state.pool).await?
				.ok_or(crate::ErrorKind::InputError("unknown instance".to_string()))?;
            let file = ::instances::adapters::sqlite::content_rows::get_instance_file_by_relative_path(&instance.id, file_path, &state.pool).await?
				.ok_or(crate::ErrorKind::InputError("shared content file is not registered".to_string()))?;
            state.content_store.read_path(&file, instance_path).await?
        }
        ExternalFileSource::SharedFile(path) => ReadableContent::Local {
            root: state.directories.instances_dir().join(instance_path),
            path: path.clone(),
        },
    };
    Ok(match content {
        ReadableContent::Stored(file) => PushSource::Stored(file),
        local => {
            let file =
                tokio::task::spawn_blocking(move || local.open()).await??;
            let copy = Arc::clone(copies).copy(file).await;
            PushSource::Copy(
                copy.map_err(|error| push_error(push::PushError::Io(error)))?,
            )
        }
    })
}

pub(super) async fn shared_attachment(
    instance_id: &str,
    state: &Engine,
) -> crate::Result<Option<SharedInstanceAttachment>> {
    Ok(::instances::get_instance(instance_id, &state.pool)
        .await?
        .and_then(|metadata| metadata.shared_instance))
}

pub(crate) async fn sync_shared_instance_icon(
    instance_id: &str,
    icon_path: Option<&str>,
    icon_config: Option<&IconConfig>,
    state: &Engine,
) -> crate::Result<()> {
    let Some(attachment) = shared_attachment(instance_id, state).await? else {
        return Ok(());
    };
    if attachment.role != SharedInstanceRole::Owner
        || is_unpublished(&attachment)
    {
        return Ok(());
    }

    let icon = share_icon(icon_path, icon_config).await?;
    update_remote_instance(&attachment.id, None, icon, state).await
}

/// The instance's share for an invite to it: it has a version to install, and is named and
/// pictured as the instance is.
pub(super) async fn shared_instance_for_invites(
    instance_id: &str,
    state: &Engine,
) -> crate::Result<SharedInstanceAttachment> {
    let (metadata, attachment) =
        owned_shared_instance(instance_id, state).await?;
    ensure_owner(&attachment)?;
    let read = match read_share(&attachment.id, Age::Current, state).await? {
        SharedInstanceRemoteResponse::Available(read)
            if read.ready().is_some() && !is_unpublished(&attachment) =>
        {
            read
        }
        // Publishing again resumes the upload of a version that is not ready, and records one that
        // is but whose answer was lost.
        SharedInstanceRemoteResponse::Available(_)
        | SharedInstanceRemoteResponse::Unavailable(
            SharedInstanceUnavailableReason::Deleted,
        ) => {
            tracing::info!(
                instance_id,
                shared_instance_id = %attachment.id,
                "Shared instance has no ready version before invite; publishing current content"
            );
            publish_shared_instance_inner(
                instance_id,
                &[],
                &[],
                None,
                &|_, _| {},
                state,
            )
            .await?;
            return Ok(attachment);
        }
        SharedInstanceRemoteResponse::Unavailable(reason) => {
            handle_unavailable_shared_instance_if_current_user(
                instance_id,
                &attachment,
                reason,
                state,
            )
            .await?;
            return Err(shared_instance_unavailable_error(reason));
        }
    };
    if let Some(share) = &read.share {
        let name = shared_instance_name(metadata.instance.name.clone());
        let name = (name != share.name).then_some(name);
        let icon_path = metadata.instance.icon_path.as_deref();
        let icon_config = metadata.icon_config.as_ref();
        // An image's bytes are not compared: a change to one went up when it was made.
        let same_icon = match icon_config {
            Some(config) => share.icon_config.as_ref() == Some(config),
            None => {
                share.icon_config.is_none()
                    && share.icon.is_some() == icon_path.is_some()
            }
        };
        let icon = if same_icon {
            None
        } else {
            share_icon(icon_path, icon_config).await?
        };
        update_remote_instance(&attachment.id, name, icon, state).await?;
    }
    Ok(attachment)
}

/// The instance's share, created and published as its owner's when it has none: before the
/// first invite, or before the instance's first server.
pub(super) async fn owned_shared_instance(
    instance_id: &str,
    state: &Engine,
) -> crate::Result<(::instances::InstanceMetadata, SharedInstanceAttachment)> {
    let metadata = ::instances::get_instance(instance_id, &state.pool)
        .await?
        .ok_or(crate::ErrorKind::InputError(
        "unknown instance".to_string(),
    ))?;
    let attachment = match metadata.shared_instance.clone() {
        Some(attachment) => {
            tracing::debug!(
                instance_id,
                shared_instance_id = %attachment.id,
                role = attachment.role.as_str(),
                "Using existing shared instance attachment"
            );
            attachment
        }
        None => {
            attach_new_shared_instance(&metadata, state).await?;
            publish_shared_instance_inner(
                instance_id,
                &[],
                &[],
                None,
                &|_, _| {},
                state,
            )
            .await?;
            shared_attachment(instance_id, state).await?.ok_or(
                crate::ErrorKind::InputError(
                    "shared instance attachment was not persisted".to_string(),
                ),
            )?
        }
    };

    Ok((metadata, attachment))
}

/// A new share for the instance, attached with it as the owner and no version yet. An account's is
/// only made by the first push.
pub(super) async fn attach_new_shared_instance(
    metadata: &::instances::InstanceMetadata,
    state: &Engine,
) -> crate::Result<()> {
    let instance_id = metadata.instance.id.as_str();
    ensure_shareable_link(&metadata.link)?;
    tracing::info!(instance_id, "Creating shared instance");
    let remote_id = new_share_id(
        shared_instance_name(metadata.instance.name.clone()),
        instance_id,
        state,
    )
    .await?;
    let linked_user_id = linked_amberite_user_id(state).await?;
    tracing::info!(
        instance_id,
        shared_instance_id = %remote_id,
        "Named the new shared instance"
    );
    ::instances::commands::attach_shared_instance(
        instance_id,
        ::instances::SharedInstanceAttachmentInput {
            id: remote_id.clone(),
            role: SharedInstanceRole::Owner,
            restored_from_remote: false,
            manager_id: None,
            server_manager_name: None,
            server_manager_icon_url: None,
            linked_user_id,
            status: ContentSetSyncStatus::Unknown,
            applied_version: None,
            applied_backtrack_version: None,
            latest_version: None,
        },
        &state.pool,
    )
    .await?;
    tracing::debug!(
        instance_id,
        shared_instance_id = %remote_id,
        "Attached local instance as shared instance owner"
    );
    Ok(())
}

/// Whether this computer pushed `version`.
pub(super) async fn made_here(
    instance_id: &str,
    version: &SharedVersion,
    state: &Engine,
) -> crate::Result<bool> {
    let made = pushed_version(
        &version.manifest.content,
        &version.manifest.external_files,
    );
    Ok(::instances::commands::shared_instance_pushed_version(
        instance_id,
        &state.pool,
    )
    .await?
    .is_some_and(|pushed| pushed.contains(&made)))
}

/// Fails when the instance is behind `latest`. A version this computer made counts as applied, even
/// when its push stopped waiting before the Core confirmed it.
async fn ensure_owner_up_to_date(
    instance_id: &str,
    attachment: &mut SharedInstanceAttachment,
    latest: &SharedVersion,
    state: &Engine,
) -> crate::Result<()> {
    let latest_version = latest.version;
    if attachment
        .applied_version
        .is_none_or(|applied| applied >= latest_version)
    {
        return Ok(());
    }
    if made_here(instance_id, latest, state).await? {
        attachment.applied_version = Some(latest_version);
        attachment.latest_version = Some(latest_version);
        keep_applied(instance_id, latest, state).await?;
        ::instances::commands::set_shared_instance_sync_status(
            instance_id,
            attachment.status,
            attachment.applied_version,
            attachment.latest_version,
            &state.pool,
        )
        .await?;
        ::instances::commands::set_shared_instance_pushed_version(
            instance_id,
            None,
            &state.pool,
        )
        .await?;
        ::instances::changes::instance(&state.pool, instance_id);
        crate::share_changes::share(state, instance_id);
        return Ok(());
    }

    let status = match attachment.status {
        ContentSetSyncStatus::Stale => ContentSetSyncStatus::Stale,
        _ => ContentSetSyncStatus::UpdateAvailable,
    };
    ::instances::commands::set_shared_instance_sync_status(
        instance_id,
        status,
        attachment.applied_version,
        Some(latest_version),
        &state.pool,
    )
    .await?;
    ::instances::changes::instance(&state.pool, instance_id);
    crate::share_changes::share(state, instance_id);
    bail!(crate::ErrorKind::SharedInstanceOwnerBehind)
}

pub(super) fn ensure_owner(
    attachment: &SharedInstanceAttachment,
) -> crate::Result<()> {
    if attachment.role == SharedInstanceRole::Owner {
        return Ok(());
    }

    bail!(crate::state::SharingProblem::NotOwner)
}

pub(super) fn ensure_member(
    attachment: &SharedInstanceAttachment,
) -> crate::Result<()> {
    if attachment.role.is_member() {
        return Ok(());
    }

    bail!(crate::state::SharingProblem::NotMember)
}

pub(super) fn file_type(project_type: ProjectType) -> String {
    project_type.get_name().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use shared::Side;

    fn version_with(file_name: &str) -> push::VersionInput {
        push::VersionInput {
            modrinth_ids: Vec::new(),
            modpack_id: None,
            removed_files: Vec::new(),
            game_version: "1.21.1".into(),
            loader: "fabric".into(),
            loader_version: None,
            files: vec![push::PushFile {
                file_name: file_name.into(),
                file_type: CONFIG_FILE_TYPE.into(),
                path: file_name.into(),
            }],
        }
    }

    #[tokio::test]
    async fn a_server_shares_only_its_configs_and_an_instance_its_export() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        std::fs::create_dir_all(root.join("config")).unwrap();
        std::fs::create_dir_all(root.join("world/region")).unwrap();
        for path in [
            "config/a.toml",
            "server.properties",
            "ops.json",
            "options.txt",
            "world/level.dat",
            "world/region/r.0.0.mca",
        ] {
            std::fs::write(root.join(path), "x").unwrap();
        }
        crate::state::tests::link_dir(
            &root.join("world"),
            &root.join("config").join("linked"),
        );
        let listed = async |side| {
            collect_shareable_files(root, side)
                .await
                .unwrap()
                .into_iter()
                .map(|file| file.path)
                .collect::<Vec<_>>()
        };

        assert_eq!(listed(Side::Server).await, ["config/a.toml"]);
        assert_eq!(
            listed(Side::Client).await,
            [
                "config/a.toml",
                "options.txt",
                "world/level.dat",
                "world/region/r.0.0.mca",
            ]
        );
        for (path, from_instance) in [
            ("server.properties", false),
            ("ops.json", false),
            ("world/level.dat", true),
        ] {
            let builds = |side| {
                push::build_version(share_scope(side), version_with(path))
                    .is_ok()
            };
            assert!(!builds(Side::Server), "{path}");
            assert_eq!(builds(Side::Client), from_instance, "{path}");
        }
    }
}
