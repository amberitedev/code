use super::client::*;
use super::content::{remote_config_update, remote_shared_content};
use super::diff::*;
use super::publish::*;
use super::types::*;
use super::*;
use crate::self_hosted::pool::{PoolAccess, PoolFile};
use crate::state::BackendSessionKind;
use sharing_client::install::ConfigUpdate;
use std::sync::Arc;

#[tracing::instrument(skip(state))]
pub async fn install_shared_instance(
    state: &Arc<Engine>,
    shared_instance_id: &str,
    name: String,
    manager_id: Option<String>,
    server_manager_name: Option<String>,
    server_manager_icon_url: Option<String>,
    instance_icon_url: Option<String>,
    instance_icon_config: Option<IconConfig>,
) -> crate::Result<InstallJobSnapshot> {
    crate::util::fetch::wait_for_local_api_rate_limit(Box::pin(
        install_shared_instance_inner(
            state,
            shared_instance_id,
            name,
            manager_id,
            server_manager_name,
            server_manager_icon_url,
            instance_icon_url,
            instance_icon_config,
        ),
    ))
    .await
}

async fn install_shared_instance_inner(
    state: &Arc<Engine>,
    shared_instance_id: &str,
    name: String,
    manager_id: Option<String>,
    server_manager_name: Option<String>,
    server_manager_icon_url: Option<String>,
    instance_icon_url: Option<String>,
    instance_icon_config: Option<IconConfig>,
) -> crate::Result<InstallJobSnapshot> {
    let data = shared_install_data(
        state,
        shared_instance_id,
        name,
        manager_id,
        server_manager_name,
        server_manager_icon_url,
        instance_icon_url,
        instance_icon_config,
    )
    .await?;
    crate::install::create_shared_instance(data, state).await
}

/// What installing the share's latest version needs, as the caller who installs it.
pub(crate) async fn shared_install_data(
    state: &Engine,
    shared_instance_id: &str,
    name: String,
    manager_id: Option<String>,
    server_manager_name: Option<String>,
    server_manager_icon_url: Option<String>,
    instance_icon_url: Option<String>,
    instance_icon_config: Option<IconConfig>,
) -> crate::Result<SharedInstanceInstallData> {
    let version = get_latest_remote_version(shared_instance_id, state).await?;
    let configs = remote_config_update(None, None, &version, state).await?;
    let mut data = shared_instance_install_data(
        shared_instance_id,
        manager_id,
        server_manager_name,
        server_manager_icon_url,
        instance_icon_url,
        instance_icon_config,
        name,
        version,
        configs,
        None,
        state,
    )
    .await?;

    if data.manager_id.is_none()
        && data.server_manager_name.is_none()
        && is_remote_shared_instance_owner(
            shared_instance_id,
            data.linked_user_id.as_deref(),
            state,
        )
        .await
    {
        data.role = SharedInstanceRole::Owner;
        data.restored_from_remote = true;
        data.server_manager_icon_url = None;
    }
    Ok(data)
}

async fn is_remote_shared_instance_owner(
    shared_instance_id: &str,
    linked_user_id: Option<&str>,
    state: &Engine,
) -> bool {
    let Some(linked_user_id) = linked_user_id else {
        return false;
    };

    match get_remote_users(shared_instance_id, state).await {
        Ok(users) => users.users.iter().any(|user| {
            user.id == linked_user_id
                && user.join_type == SharedInstanceJoinType::Owner
        }),
        Err(error) => {
            tracing::warn!(
                shared_instance_id,
                %error,
                "Could not check shared instance ownership, installing as a member"
            );
            false
        }
    }
}

#[tracing::instrument(skip(state))]
pub async fn dismiss_shared_instance_restored_notice(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<()> {
    crate::state::set_shared_instance_restored_from_remote(
        instance_id,
        false,
        &state.pool,
    )
    .await?;
    emit_instance(&state.events, instance_id, InstancePayloadType::Edited)
        .await?;

    Ok(())
}

pub(super) fn shared_instance_invite_install_name(
    shared_instance_id: &str,
    name: String,
) -> String {
    let name = name.trim();
    if name.is_empty() || name == "Shared instance" {
        return format!("Shared instance {shared_instance_id}");
    }

    name.to_string()
}

#[tracing::instrument(skip(state))]
pub async fn get_shared_instance_install_preview(
    state: &crate::Engine,
    shared_instance_id: &str,
    name: String,
) -> crate::Result<SharedInstanceInstallPreview> {
    crate::util::fetch::wait_for_local_api_rate_limit(
        get_shared_instance_install_preview_inner(
            state,
            shared_instance_id,
            name,
        ),
    )
    .await
}

async fn get_shared_instance_install_preview_inner(
    state: &Engine,
    shared_instance_id: &str,
    name: String,
) -> crate::Result<SharedInstanceInstallPreview> {
    let version = get_latest_remote_version(shared_instance_id, state).await?;
    shared_instance_install_preview_from_version(
        shared_instance_id.to_string(),
        name,
        version,
        state,
    )
    .await
}

#[tracing::instrument(skip(state, invite_id))]
pub async fn get_shared_instance_invite_install_preview(
    state: &Engine,
    invite_id: &str,
) -> crate::Result<SharedInstanceInviteInstallPreview> {
    let invite = get_shared_instance_invite_info(invite_id, state).await?;
    let shared_instance_id = invite.instance_id;
    let instance_icon_url = invite.instance_icon;
    let inviter = invite.inviter.map(|inviter| SharedInstanceInviteCreator {
        id: inviter.id,
        name: inviter.name,
        avatar: inviter.avatar,
    });
    let instance_icon_config = invite.instance_icon_config;
    let (manager_id, server_manager_name, server_manager_icon_url) =
        shared_instance_invite_manager(invite.managers);
    let name = shared_instance_invite_install_name(
        &shared_instance_id,
        invite.instance_name,
    );
    let version = invite.version.ok_or(crate::ErrorKind::InputError(
        "invite preview has no ready version".to_string(),
    ))?;
    // rsfx names the invite's optional `InstanceVersion` apart, as `InviteVersion`.
    let version = InstanceVersion {
        manifest: version.manifest,
        version: version.version,
        ready: version.ready,
        download: version.download,
        upload: version.upload,
        reports: version.reports,
    };
    let mut preview = shared_instance_install_preview_from_version(
        shared_instance_id.clone(),
        name,
        version,
        state,
    )
    .await?;
    if instance_icon_url.is_some() {
        preview.icon_url.clone_from(&instance_icon_url);
    }

    Ok(SharedInstanceInviteInstallPreview {
        shared_instance_id,
        inviter,
        manager_id,
        server_manager_name,
        server_manager_icon_url,
        instance_icon_url,
        instance_icon_config,
        preview,
    })
}

#[tracing::instrument(skip(state, invite_id))]
pub async fn accept_shared_instance_invite_for_install(
    state: &Engine,
    shared_instance_id: &str,
    invite_id: &str,
) -> crate::Result<()> {
    match get_remote_instance_access(shared_instance_id, state).await? {
        SharedInstanceRemoteResponse::Available(_) => Ok(()),
        SharedInstanceRemoteResponse::Unavailable(
            SharedInstanceUnavailableReason::AccessRevoked,
        ) => {
            accept_shared_instance_invite(shared_instance_id, invite_id, state)
                .await
        }
        SharedInstanceRemoteResponse::Unavailable(reason) => {
            Err(shared_instance_unavailable_error(reason))
        }
    }
}

pub(super) fn shared_instance_invite_manager(
    managers: Vec<InviteManager>,
) -> (Option<String>, Option<String>, Option<String>) {
    match managers.into_iter().next() {
        Some(InviteManager::User { id, .. }) => (Some(id), None, None),
        Some(InviteManager::Server { name, icon }) => (None, Some(name), icon),
        None => (None, None, None),
    }
}

pub(super) async fn shared_instance_install_preview_from_version(
    shared_instance_id: String,
    name: String,
    version: InstanceVersion,
    state: &Engine,
) -> crate::Result<SharedInstanceInstallPreview> {
    let (loader, _) = instance_loader(&version);
    let name = match name.trim() {
        "" => "Shared instance".to_string(),
        name => name.to_string(),
    };
    let modpack = shared_instance_install_modpack(&version, state).await?;
    let content = remote_shared_content(&version, state).await?;
    let content_version_ids = content.version_ids;
    let modpack_version_id =
        modpack.as_ref().map(|modpack| modpack.version_id.clone());
    let icon_url = modpack
        .as_ref()
        .and_then(|modpack| modpack.icon_url.clone());
    let external_files = content
        .external_files
        .into_keys()
        .map(|file| SharedInstanceExternalFilePreview {
            file_name: file.path,
            file_type: file.content_type.as_str().to_string(),
        })
        .collect::<Vec<_>>();
    let external_file_count = external_files.len();

    Ok(SharedInstanceInstallPreview {
        shared_instance_id,
        version: version.version,
        name,
        icon_url,
        game_version: version.manifest.content.game_version,
        loader,
        mod_count: content_version_ids.len() + external_file_count,
        external_file_count,
        modpack_version_id,
        content_version_ids,
        external_files,
        removed_files: version
            .manifest
            .content
            .removed_files
            .into_iter()
            .map(|file| match file {
                RemovedFile::Version { version_id } => {
                    contracts::rest::RemovedFile::Version { version_id }
                }
                RemovedFile::Path { parent, filename } => {
                    contracts::rest::RemovedFile::Path { parent, filename }
                }
            })
            .collect(),
    })
}

#[tracing::instrument(skip(state))]
pub async fn get_shared_instance_update_preview(
    state: &crate::Engine,
    instance_id: &str,
) -> crate::Result<Option<SharedInstanceUpdatePreview>> {
    crate::util::fetch::wait_for_local_api_rate_limit(
        get_shared_instance_update_preview_inner(state, instance_id),
    )
    .await
}

async fn get_shared_instance_update_preview_inner(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<Option<SharedInstanceUpdatePreview>> {
    let metadata = crate::state::get_instance(instance_id, &state.pool)
        .await?
        .ok_or(crate::ErrorKind::InputError("unknown instance".to_string()))?;
    let Some(attachment) = metadata.shared_instance.clone() else {
        return Ok(None);
    };
    if !attachment.role.is_member() && attachment.applied_version.is_none() {
        if let SharedInstanceRemoteResponse::Unavailable(reason) =
            get_remote_instance_access(&attachment.id, state).await?
        {
            handle_unavailable_shared_instance_if_current_user(
                instance_id,
                &attachment,
                reason,
                state,
            )
            .await?;
            return Err(shared_instance_unavailable_error(reason));
        }

        return Ok(None);
    }

    let version =
        get_latest_attached_remote_version(instance_id, &attachment, state)
            .await?;
    if !version.ready {
        return Ok(Some(SharedInstanceUpdatePreview {
            shared_instance_id: attachment.id,
            current_version: attachment.applied_version,
            latest_version: version.version,
            update_available: false,
            diffs: Vec::new(),
        }));
    }
    check_removed_files(&version)?;

    let newer = attachment
        .applied_version
        .is_none_or(|current| current < version.version);
    let diffs = if newer {
        let configs = remote_config_update(
            Some(&metadata.instance.id),
            attachment.applied_version,
            &version,
            state,
        )
        .await?;
        let removed =
            unedited_configs(&metadata.instance.id, &configs.left, state)
                .await?;
        shared_instance_update_diffs(
            &metadata,
            &version,
            &configs.write,
            &removed,
            state,
        )
        .await?
    } else {
        Vec::new()
    };

    // A newer version with nothing a player runs, such as one that only changed server-only
    // mods, is not offered. The member takes it with the next update that matters to them.
    Ok(Some(SharedInstanceUpdatePreview {
        shared_instance_id: attachment.id,
        current_version: attachment.applied_version,
        latest_version: version.version,
        update_available: !diffs.is_empty(),
        diffs,
    }))
}

pub(crate) async fn check_shared_instance_availability_before_launch(
    instance_id: &str,
    state: &Engine,
) -> crate::Result<()> {
    let metadata = crate::state::get_instance(instance_id, &state.pool)
        .await?
        .ok_or(crate::ErrorKind::InputError("unknown instance".to_string()))?;
    let Some(attachment) = metadata.shared_instance else {
        return Ok(());
    };

    let availability =
        match get_remote_instance_access(&attachment.id, state).await {
            Ok(availability) => availability,
            Err(error) => {
                tracing::warn!(
                    instance_id,
                    shared_instance_id = %attachment.id,
                    error = %error,
                    "Could not check shared instance availability before launch"
                );
                return Ok(());
            }
        };

    let remote = match availability {
        SharedInstanceRemoteResponse::Available(remote) => remote,
        SharedInstanceRemoteResponse::Unavailable(reason) => {
            handle_unavailable_shared_instance_if_current_user(
                instance_id,
                &attachment,
                reason,
                state,
            )
            .await?;
            if reason == SharedInstanceUnavailableReason::Quarantined
                && !attachment.role.is_member()
            {
                return Ok(());
            }
            return Err(shared_instance_unavailable_error(reason));
        }
    };

    if metadata.quarantined {
        crate::state::set_shared_instance_quarantined(
            instance_id,
            false,
            &state.pool,
        )
        .await?;
        emit_instance(&state.events, instance_id, InstancePayloadType::Edited)
            .await?;
    }

    if let Some(server) = remote.linked_server
        && let Err(error) =
            crate::api::worlds::ensure_managed_server_in_instance(
                state,
                instance_id,
                remote.name,
                server.domain,
            )
            .await
    {
        tracing::warn!(
            instance_id,
            shared_instance_id = %attachment.id,
            error = %error,
            "Could not update the linked server address before launch"
        );
    }

    Ok(())
}

#[tracing::instrument(skip(state))]
pub async fn update_shared_instance(
    state: &Arc<Engine>,
    instance_id: &str,
) -> crate::Result<InstallJobSnapshot> {
    let metadata = crate::state::get_instance(instance_id, &state.pool)
        .await?
        .ok_or(crate::ErrorKind::InputError("unknown instance".to_string()))?;
    member_attachment(&metadata)?;
    crate::install::update_shared_instance(instance_id.to_string(), None, state)
        .await
}

fn member_attachment(
    metadata: &crate::state::InstanceMetadata,
) -> crate::Result<SharedInstanceAttachment> {
    let attachment = metadata.shared_instance.clone().ok_or(
        crate::ErrorKind::InputError(
            "instance is not attached to a shared instance".to_string(),
        ),
    )?;
    if !attachment.role.is_member() && attachment.applied_version.is_none() {
        bail!(crate::ErrorKind::InputError(
            "unpublished shared instances have no updates to download"
                .to_string(),
        ));
    }
    Ok(attachment)
}

/// Resolves the latest shared version into install data. Runs inside the update job,
/// as it fetches every config delta and reads the pack archive.
pub(crate) async fn shared_instance_update_data(
    instance_id: &str,
    state: &Engine,
) -> crate::Result<SharedInstanceInstallData> {
    let metadata = crate::state::get_instance(instance_id, &state.pool)
        .await?
        .ok_or(crate::ErrorKind::InputError("unknown instance".to_string()))?;
    let attachment = member_attachment(&metadata)?;

    let version =
        get_latest_attached_remote_version(instance_id, &attachment, state)
            .await?;
    let configs = remote_config_update(
        Some(&metadata.instance.id),
        attachment.applied_version,
        &version,
        state,
    )
    .await?;
    let mut data = shared_instance_install_data(
        &attachment.id,
        attachment.manager_id.clone(),
        attachment.server_manager_name.clone(),
        attachment.server_manager_icon_url.clone(),
        None,
        None,
        metadata.instance.name,
        version,
        configs,
        None,
        state,
    )
    .await?;
    data.role = attachment.role;
    data.restored_from_remote = attachment.restored_from_remote;
    Ok(data)
}

pub(super) async fn ensure_ready_remote_version_for_invite(
    instance_id: &str,
    attachment: &SharedInstanceAttachment,
    state: &Engine,
) -> crate::Result<()> {
    match get_latest_remote_version_optional_unavailable(&attachment.id, state)
        .await?
    {
        SharedInstanceRemoteResponse::Available(_) => Ok(()),
        SharedInstanceRemoteResponse::Unavailable(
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
            .await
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

pub(super) async fn get_latest_attached_remote_version(
    instance_id: &str,
    attachment: &SharedInstanceAttachment,
    state: &Engine,
) -> crate::Result<InstanceVersion> {
    if let SharedInstanceRemoteResponse::Unavailable(reason) =
        get_remote_instance_access(&attachment.id, state).await?
    {
        if shared_attachment_matches_current_user(attachment, state).await? {
            handle_unavailable_shared_instance_if_current_user(
                instance_id,
                attachment,
                reason,
                state,
            )
            .await?;
            return Err(shared_instance_unavailable_error(reason));
        }

        bail!(
            "{} ({})",
            shared_instance_unavailable_message(reason),
            attachment.id
        );
    }

    let version = match get_latest_remote_version_optional_unavailable(
        &attachment.id,
        state,
    )
    .await?
    {
        SharedInstanceRemoteResponse::Available(version) => version,
        SharedInstanceRemoteResponse::Unavailable(reason) => {
            if shared_attachment_matches_current_user(attachment, state).await?
            {
                handle_unavailable_shared_instance_if_current_user(
                    instance_id,
                    attachment,
                    reason,
                    state,
                )
                .await?;
                return Err(shared_instance_unavailable_error(reason));
            }

            bail!(
                "{} ({})",
                shared_instance_unavailable_message(reason),
                attachment.id
            );
        }
    };

    Ok(version)
}

pub(super) async fn shared_attachment_matches_current_user(
    attachment: &SharedInstanceAttachment,
    state: &Engine,
) -> crate::Result<bool> {
    let Some(linked_user_id) = attachment.linked_user_id.as_deref() else {
        return Ok(false);
    };

    Ok(linked_amberite_user_id(state)
        .await?
        .as_deref()
        .is_some_and(|current_user_id| current_user_id == linked_user_id))
}

pub(super) async fn has_shared_instance_recipients(
    users: &SharedInstanceUsers,
    attachment: &SharedInstanceAttachment,
    has_pending_recipients: bool,
    state: &Engine,
) -> crate::Result<bool> {
    if has_pending_recipients || users.tokens > 0 {
        return Ok(true);
    }

    let current_user_id = linked_amberite_user_id(state).await?;

    Ok(users.user_ids.iter().any(|user_id| {
        Some(user_id.as_str()) != attachment.linked_user_id.as_deref()
            && Some(user_id.as_str()) != attachment.manager_id.as_deref()
            && Some(user_id.as_str()) != current_user_id.as_deref()
    }))
}

pub(super) async fn handle_unavailable_shared_instance_if_current_user(
    instance_id: &str,
    attachment: &SharedInstanceAttachment,
    reason: SharedInstanceUnavailableReason,
    state: &Engine,
) -> crate::Result<()> {
    // A missing ID can belong to another API environment. Keep the attachment
    // so opening a production instance in a staging build cannot unlink it.
    if reason == SharedInstanceUnavailableReason::Deleted {
        return Ok(());
    }

    if reason != SharedInstanceUnavailableReason::Quarantined
        && (!shared_attachment_matches_current_user(attachment, state).await?
            || crate::state::get_instance(instance_id, &state.pool)
                .await?
                .is_some_and(|metadata| metadata.quarantined))
    {
        return Ok(());
    }

    match reason {
        SharedInstanceUnavailableReason::Quarantined => {
            crate::state::set_shared_instance_quarantined(
                instance_id,
                true,
                &state.pool,
            )
            .await?;
        }
        _ => {
            crate::state::clear_shared_instance(instance_id, &state.pool)
                .await?;
            if attachment.server_manager_name.is_some() {
                state
                    .hooks()
                    .remove_managed_servers(state, instance_id)
                    .await?;
            }
        }
    }
    emit_instance(&state.events, instance_id, InstancePayloadType::Edited)
        .await?;

    Ok(())
}

pub(super) fn shared_instance_unavailable_error(
    reason: SharedInstanceUnavailableReason,
) -> crate::Error {
    crate::ErrorKind::SharedInstanceUnavailable(reason).into()
}

pub(super) fn shared_instance_unavailable_message(
    reason: SharedInstanceUnavailableReason,
) -> &'static str {
    match reason {
        SharedInstanceUnavailableReason::Deleted => {
            "shared instance was deleted"
        }
        SharedInstanceUnavailableReason::AccessRevoked => {
            "shared instance access was revoked"
        }
        SharedInstanceUnavailableReason::Quarantined => {
            "shared instance was quarantined"
        }
    }
}

/// `file` as an install fetches it: from `history`, the owner's saved copies, when restoring a
/// version of their history, else through `access`, the version's pool. A restore never reaches
/// the pool. A version whose files are in the pool but has no holders cannot be fetched.
fn shared_instance_external_file_data(
    file: ExternalFile,
    access: Option<&std::sync::Arc<PoolAccess>>,
    history: Option<&[(ExternalFile, std::path::PathBuf)]>,
) -> crate::Result<SharedInstanceExternalFileData> {
    let (local, pool) = match history {
        Some(history) => {
            let path = history
                .iter()
                .find(|(saved, _)| saved == &file)
                .map(|(_, path)| path.clone())
                .ok_or_else(|| {
                    crate::ErrorKind::InputError(format!(
                        "the saved copy of {} is gone",
                        file.file_name
                    ))
                })?;
            (Some(path), None)
        }
        None => {
            let access =
                access.ok_or(crate::ErrorKind::PoolFilesUnavailable)?;
            let pool = PoolFile::new(&file, std::sync::Arc::clone(access))
                .map_err(|error| {
                    crate::ErrorKind::InputError(error.to_string())
                })?;
            (None, Some(pool))
        }
    };
    Ok(SharedInstanceExternalFileData {
        file_name: file.file_name,
        file_type: file.file_type,
        // Pool files are fetched from a Core, never by URL.
        url: String::new(),
        file_size: file.file_size,
        sha1: Some(file.sha1),
        pool,
        local,
    })
}

pub(super) async fn shared_instance_install_data(
    shared_instance_id: &str,
    manager_id: Option<String>,
    server_manager_name: Option<String>,
    server_manager_icon_url: Option<String>,
    instance_icon_url: Option<String>,
    instance_icon_config: Option<IconConfig>,
    name: String,
    version: InstanceVersion,
    configs: ConfigUpdate,
    history: Option<&[(ExternalFile, std::path::PathBuf)]>,
    state: &Engine,
) -> crate::Result<SharedInstanceInstallData> {
    check_removed_files(&version)?;
    if !version.ready {
        bail!(crate::ErrorKind::InputError(
            "shared instance version is not ready to install".to_string(),
        ));
    }

    // A Core's key reads a share's versions but not its record, which holds nothing for a server.
    let remote = if state.side == contracts::Side::Server {
        SharedInstance {
            name: String::new(),
            icon: None,
            icon_config: None,
            quarantine: false,
            installed_once: false,
            linked_server: None,
        }
    } else {
        match get_remote_instance_access(shared_instance_id, state).await? {
            SharedInstanceRemoteResponse::Available(remote) => remote,
            SharedInstanceRemoteResponse::Unavailable(reason) => {
                return Err(shared_instance_unavailable_error(reason));
            }
        }
    };
    // A player's server has no icon: the backend keeps none.
    let (manager_id, server_manager_name, server_manager_icon_url) =
        if remote.linked_server.is_some() {
            (None, Some(remote.name), None)
        } else {
            (manager_id, server_manager_name, server_manager_icon_url)
        };
    let instance_icon_url = if remote.linked_server.is_some() {
        server_manager_icon_url.clone()
    } else if server_manager_name.is_some() {
        instance_icon_url.or(remote.icon)
    } else {
        remote.icon.or(instance_icon_url)
    };

    let name = shared_instance_name(name);
    let linked_user_id = linked_amberite_user_id(state).await?;
    let modpack = shared_instance_install_modpack(&version, state).await?;
    let modpack_version_id =
        modpack.as_ref().map(|modpack| modpack.version_id.as_str());
    let inherited = if let Some(modpack_id) = modpack_version_id {
        shared_modpack_files(modpack_id, state).await?
    } else {
        Vec::new()
    };
    // The modpack's install places its own files, so only what the version adds is installed:
    // its Modrinth versions, the pool files it places and the configs that left the share.
    let plan = sharing_client::install::install_plan(
        &version, inherited, configs, state.side,
    );
    let access =
        sharing_client::pool::pool_access(&version, shared_instance_id);
    let external_files = plan
        .pool_files()
        .map(|(_, file)| {
            shared_instance_external_file_data(
                file.clone(),
                access.as_ref(),
                history,
            )
        })
        .collect::<crate::Result<Vec<_>>>()?;
    let removed_config_files = plan
        .deleted()
        .map(|(_, file)| crate::install::SharedInstanceRemovedConfig {
            file_name: file.file_name.clone(),
            file_size: file.file_size,
            sha1: file.sha1.clone(),
        })
        .collect();
    let (loader, loader_version) = instance_loader(&version);
    let content = version.manifest.content;
    let applied_files = version.manifest.external_files;

    Ok(SharedInstanceInstallData {
        linked_server: remote.linked_server.map(|server| {
            crate::install::model::SharedInstanceLinkedServer {
                domain: server.domain,
                region: server.region,
            }
        }),
        shared_instance_id: shared_instance_id.to_string(),
        role: SharedInstanceRole::Member,
        restored_from_remote: false,
        manager_id,
        server_manager_name,
        server_manager_icon_url,
        instance_icon_url,
        instance_icon_config,
        linked_user_id,
        name,
        version: version.version,
        modrinth_ids: plan.modrinth_ids,
        removed_files: content.removed_files,
        external_files,
        removed_config_files,
        modpack,
        game_version: content.game_version,
        loader,
        loader_version: shared_instance_loader_version(loader_version),
        restore: None,
        applied_files,
    })
}

pub(super) async fn linked_amberite_user_id(
    state: &Engine,
) -> crate::Result<Option<String>> {
    Ok(state
        .sessions
        .backend()
        .and_then(|session| match session.kind {
            BackendSessionKind::User { user_id } => Some(user_id),
            BackendSessionKind::CoreKey => None,
        }))
}
