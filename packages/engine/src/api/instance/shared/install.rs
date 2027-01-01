use super::client::*;
use super::content::{remote_config_update, shared_content};
use super::diff::*;
use super::publish::*;
use super::types::*;
use super::*;
use crate::self_hosted::pool::{PoolAccess, PoolFile};
use crate::state::BackendSessionKind;
use shared::content::content_type_name;
use sharing::diff::CarriedFile;
use sharing::install::ConfigUpdate;
use sharing::shares::{Age, ReadShare};
use std::sync::Arc;

rsfx::import!({ Share } from "@amberite/contracts/backend");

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
    let read = match read_joined_share(shared_instance_id, Age::Download, state)
        .await?
    {
        SharedInstanceRemoteResponse::Available(read) => read,
        SharedInstanceRemoteResponse::Unavailable(reason) => {
            return Err(shared_instance_unavailable_error(reason));
        }
    };
    let version = latest_version(&read)?.clone();
    let configs = remote_config_update(None, None, &version, state).await?;
    let mut data = shared_instance_install_data(
        shared::Side::Client,
        shared_instance_id,
        read.share.as_ref(),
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
        && read.share.as_ref().is_some_and(|share| {
            Some(&share.owner_id) == data.linked_user_id.as_ref()
        })
    {
        data.role = SharedInstanceRole::Owner;
        data.restored_from_remote = true;
        data.server_manager_icon_url = None;
    }
    Ok(data)
}

#[tracing::instrument(skip(state))]
pub async fn dismiss_shared_instance_restored_notice(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<()> {
    ::instances::commands::set_shared_instance_restored_from_remote(
        instance_id,
        false,
        &state.pool,
    )
    .await?;
    ::instances::changes::instance(&state.pool, instance_id);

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
    let read = available_share(shared_instance_id, Age::Current, state).await?;
    let version = latest_version(&read)?;
    shared_instance_install_preview_from_version(
        shared_instance_id.to_string(),
        name,
        version.version,
        &version.manifest.content,
        version
            .manifest
            .external_files
            .iter()
            .map(CarriedFile::from),
        state,
    )
    .await
}

#[tracing::instrument(skip(state, invite_id))]
pub async fn get_shared_instance_invite_install_preview(
    state: &Engine,
    invite_id: &str,
) -> crate::Result<SharedInstanceInviteInstallPreview> {
    let PreviewedInvite { invite, preview } =
        get_shared_instance_invite_info(invite_id, state).await?;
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
    let (Some(version), Some(version_preview)) = (invite.version, preview)
    else {
        bail!(crate::ErrorKind::InputError(
            "invite preview has no ready version".to_string(),
        ));
    };
    let files = version_preview.files.iter().map(|file| CarriedFile {
        file_type: &file.file_type,
        file_name: &file.file_name,
        sha1: None,
    });
    let mut preview = shared_instance_install_preview_from_version(
        shared_instance_id.clone(),
        name,
        version,
        &version_preview.content,
        files,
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
    accept_shared_instance_invite(shared_instance_id, invite_id, state).await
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
    version: i32,
    content: &VersionContent,
    files: impl IntoIterator<Item = CarriedFile<'_>>,
    state: &Engine,
) -> crate::Result<SharedInstanceInstallPreview> {
    let (loader, _) = instance_loader(content);
    let name = match name.trim() {
        "" => "Shared instance".to_string(),
        name => name.to_string(),
    };
    let modpack = shared_instance_install_modpack(content, state).await?;
    let shared = shared_content(content, files, state).await?;
    let content_version_ids = shared.version_ids;
    let modpack_version_id =
        modpack.as_ref().map(|modpack| modpack.version_id.clone());
    let icon_url = modpack
        .as_ref()
        .and_then(|modpack| modpack.icon_url.clone());
    let external_files = shared
        .external_files
        .into_keys()
        .map(|file| SharedInstanceExternalFilePreview {
            file_name: file.path,
            file_type: content_type_name(&file.content_type).to_string(),
        })
        .collect::<Vec<_>>();
    let external_file_count = external_files.len();

    Ok(SharedInstanceInstallPreview {
        shared_instance_id,
        version,
        name,
        icon_url,
        game_version: content.game_version.clone(),
        loader,
        mod_count: content_version_ids.len() + external_file_count,
        external_file_count,
        modpack_version_id,
        content_version_ids,
        external_files,
        removed_files: content.removed_files.clone(),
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
    let metadata = ::instances::get_instance(instance_id, &state.pool)
        .await?
        .ok_or(crate::ErrorKind::InputError(
        "unknown instance".to_string(),
    ))?;
    let Some(attachment) = metadata.shared_instance.clone() else {
        return Ok(None);
    };
    if !attachment.role.is_member() && attachment.applied_version.is_none() {
        if !is_unpublished(&attachment)
            && let SharedInstanceRemoteResponse::Unavailable(reason) =
                read_joined_share(&attachment.id, Age::Current, state).await?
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

    let read =
        attached_share(instance_id, &attachment, Age::Current, state).await?;
    let version = latest_version(&read)?;
    if !version.ready {
        return Ok(Some(SharedInstanceUpdatePreview {
            shared_instance_id: attachment.id,
            current_version: attachment.applied_version,
            latest_version: version.version,
            update_available: false,
            diffs: Vec::new(),
        }));
    }
    check_removed_files(&version.manifest.content)?;

    let newer = attachment
        .applied_version
        .is_none_or(|current| current < version.version);
    let diffs = if newer {
        let configs = remote_config_update(
            Some(&metadata.instance.id),
            Some(&attachment),
            version,
            state,
        )
        .await?;
        let removed =
            unedited_configs(&metadata.instance.id, &configs.left, state)
                .await?;
        shared_instance_update_diffs(
            &metadata,
            version,
            &configs.write,
            &removed,
            state,
        )
        .await?
    } else {
        Vec::new()
    };

    // A newer version with nothing a player runs, such as one that only changed server-only
    // mods, is not offered. The member takes it with the next update that matters to them. An owner
    // gets every one they did not push here, as they cannot push before they have it.
    let update_available = if attachment.role.is_member() {
        !diffs.is_empty()
    } else {
        newer && !made_here(instance_id, version, state).await?
    };
    Ok(Some(SharedInstanceUpdatePreview {
        shared_instance_id: attachment.id,
        current_version: attachment.applied_version,
        latest_version: version.version,
        update_available,
        diffs,
    }))
}

pub(crate) async fn check_shared_instance_availability_before_launch(
    instance_id: &str,
    state: &Engine,
) -> crate::Result<()> {
    let metadata = ::instances::get_instance(instance_id, &state.pool)
        .await?
        .ok_or(crate::ErrorKind::InputError(
        "unknown instance".to_string(),
    ))?;
    let Some(attachment) = metadata.shared_instance else {
        return Ok(());
    };

    let availability =
        match read_joined_share(&attachment.id, Age::Current, state).await {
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

    let read = match availability {
        SharedInstanceRemoteResponse::Available(read) => read,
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
            // What is installed stays playable after the share is deleted.
            if reason == SharedInstanceUnavailableReason::Deleted {
                return Ok(());
            }
            return Err(shared_instance_unavailable_error(reason));
        }
    };

    if metadata.quarantined {
        ::instances::commands::set_shared_instance_quarantined(
            instance_id,
            false,
            &state.pool,
        )
        .await?;
        ::instances::changes::instance(&state.pool, instance_id);
    }

    if let Some(share) = &read.share
        && let Some(server) = &share.linked_server
        && let Err(error) = state
            .worlds
            .ensure_managed_server(
                instance_id,
                share.name.clone(),
                server.domain.clone(),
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

fn member_attachment(
    metadata: &::instances::InstanceMetadata,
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
    let metadata = ::instances::get_instance(instance_id, &state.pool)
        .await?
        .ok_or(crate::ErrorKind::InputError(
        "unknown instance".to_string(),
    ))?;
    let attachment = member_attachment(&metadata)?;

    let read =
        attached_share(instance_id, &attachment, Age::Download, state).await?;
    let version = latest_version(&read)?.clone();
    let configs = remote_config_update(
        Some(&metadata.instance.id),
        Some(&attachment),
        &version,
        state,
    )
    .await?;
    let mut data = shared_instance_install_data(
        metadata.instance.kind.side(),
        &attachment.id,
        read.share.as_ref(),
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

/// The share the instance is attached to, with a version, to update from.
async fn attached_share(
    instance_id: &str,
    attachment: &SharedInstanceAttachment,
    age: Age,
    state: &Engine,
) -> crate::Result<Arc<ReadShare>> {
    let reason = match read_joined_share(&attachment.id, age, state).await? {
        SharedInstanceRemoteResponse::Available(read)
            if read.version.is_some() =>
        {
            return Ok(read);
        }
        SharedInstanceRemoteResponse::Available(_) => {
            SharedInstanceUnavailableReason::Deleted
        }
        SharedInstanceRemoteResponse::Unavailable(reason) => reason,
    };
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
    )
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
            || ::instances::get_instance(instance_id, &state.pool)
                .await?
                .is_some_and(|metadata| metadata.quarantined))
    {
        return Ok(());
    }

    match reason {
        SharedInstanceUnavailableReason::Quarantined => {
            ::instances::commands::set_shared_instance_quarantined(
                instance_id,
                true,
                &state.pool,
            )
            .await?;
        }
        _ => {
            ::instances::commands::clear_shared_instance(
                instance_id,
                &state.pool,
            )
            .await?;
            if attachment.server_manager_name.is_some() {
                state
                    .worlds
                    .lists()
                    .remove_managed_servers(instance_id)
                    .await?;
            }
        }
    }
    ::instances::changes::instance(&state.pool, instance_id);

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

/// `share` is what the caller knows of the share besides `version`: nothing for a Core, and maybe
/// nothing for a restore, which reads only what is on this computer.
pub(super) async fn shared_instance_install_data(
    side: shared::Side,
    shared_instance_id: &str,
    share: Option<&Share>,
    manager_id: Option<String>,
    server_manager_name: Option<String>,
    server_manager_icon_url: Option<String>,
    instance_icon_url: Option<String>,
    instance_icon_config: Option<IconConfig>,
    name: String,
    version: SharedVersion,
    configs: ConfigUpdate,
    history: Option<&[(ExternalFile, std::path::PathBuf)]>,
    state: &Engine,
) -> crate::Result<SharedInstanceInstallData> {
    check_removed_files(&version.manifest.content)?;
    if !version.ready {
        bail!(crate::ErrorKind::InputError(
            "shared instance version is not ready to install".to_string(),
        ));
    }

    let linked_server = share.and_then(|share| share.linked_server.as_ref());
    // A player's server has no icon: the backend keeps none.
    let (manager_id, server_manager_name, server_manager_icon_url) = match share
    {
        Some(share) if linked_server.is_some() => {
            (None, Some(share.name.clone()), None)
        }
        _ => (manager_id, server_manager_name, server_manager_icon_url),
    };
    let share_icon = share
        .and_then(|share| share.icon.clone())
        .filter(|icon| !icon.is_empty());
    let instance_icon_url = if linked_server.is_some() {
        None
    } else if server_manager_name.is_some() {
        instance_icon_url.or(share_icon)
    } else {
        share_icon.or(instance_icon_url)
    };

    let name = shared_instance_name(name);
    let linked_user_id = linked_amberite_user_id(state).await?;
    let modpack =
        shared_instance_install_modpack(&version.manifest.content, state)
            .await?;
    let modpack_version_id =
        modpack.as_ref().map(|modpack| modpack.version_id.as_str());
    let inherited = if let Some(modpack_id) = modpack_version_id {
        shared_modpack_files(modpack_id, state).await?
    } else {
        Vec::new()
    };
    // The modpack's install places its own files, so only what the version adds is installed:
    // its Modrinth versions, the pool files it places and the configs that left the share.
    let plan =
        sharing::install::install_plan(&version, inherited, configs, side);
    let access = sharing::pool::pool_access(&version, shared_instance_id);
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
    let (loader, loader_version) = instance_loader(&version.manifest.content);
    let content = version.manifest.content;
    let applied_files = version.manifest.external_files;

    Ok(SharedInstanceInstallData {
        linked_server: linked_server.map(|server| {
            crate::install::model::SharedInstanceLinkedServer {
                domain: server.domain.clone(),
                region: server.region.clone(),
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
