use super::client::*;
use super::install::*;
use super::publish::*;
use super::types::*;
use super::*;
use sharing::shares::Age;

/// Resolves a pasted invite link or ID to the shared instance it points to,
/// and previews relinking a local instance to it as its owner.
#[tracing::instrument(skip(state, input))]
pub async fn get_shared_instance_relink_preview(
    state: &Engine,
    instance_id: &str,
    input: &str,
) -> crate::Result<SharedInstanceRelinkPreview> {
    let metadata = ::instances::get_instance(instance_id, &state.pool)
        .await?
        .ok_or(crate::ErrorKind::InputError(
        "unknown instance".to_string(),
    ))?;
    let shared_instance_id = resolve_shared_instance_id(input, state).await?;

    Ok(relink_target(&metadata, &shared_instance_id, state)
        .await?
        .preview)
}

/// Links a local instance back to a shared instance its user owns, such as
/// after the app unlinked it. The local content is kept, and the owner can
/// publish it as the next version.
#[tracing::instrument(skip(state))]
pub async fn relink_shared_instance(
    state: &Engine,
    instance_id: &str,
    shared_instance_id: &str,
) -> crate::Result<()> {
    let locks = &state.instance_locks;
    let relink = locks.relink(shared_instance_id, async {
        let metadata = ::instances::get_instance(instance_id, &state.pool)
            .await?
            .ok_or(crate::ErrorKind::InputError(
                "unknown instance".to_string(),
            ))?;
        let target =
            relink_target(&metadata, shared_instance_id, state).await?;
        if target.preview.blocker.is_some() {
            bail!(crate::state::SharingProblem::Blocked);
        }

        ::instances::commands::attach_shared_instance(
            instance_id,
            ::instances::SharedInstanceAttachmentInput {
                id: shared_instance_id.to_string(),
                role: SharedInstanceRole::Owner,
                restored_from_remote: false,
                manager_id: None,
                server_manager_name: None,
                server_manager_icon_url: None,
                linked_user_id: Some(target.user_id),
                status: ContentSetSyncStatus::Unknown,
                applied_version: Some(target.preview.version),
                applied_backtrack_version: None,
                latest_version: Some(target.preview.version),
            },
            &state.pool,
        )
        .await?;
        ::instances::changes::instance(&state.pool, instance_id);
        crate::share_changes::share(state, instance_id);

        Ok(())
    });
    locks.shared(instance_id, relink).await
}

/// Where to find the shared instance pasted to relink an instance.
enum RelinkInput {
    /// An invite's ID.
    Invite(String),
    /// A shared instance's ID.
    Share(String),
}

/// Parses an invite link (`.../share/<invite id>`), or a bare shared instance
/// or invite ID.
fn parse_relink_input(input: &str) -> crate::Result<RelinkInput> {
    let input = input.trim();
    let (id, is_invite) = match input.split_once("/share/") {
        Some((_, rest)) => {
            (rest.split(['/', '?', '#']).next().unwrap_or_default(), true)
        }
        None => (input, false),
    };
    if id.is_empty()
        || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        bail!(crate::state::SharingProblem::BadLink);
    }

    // Shared instance IDs are UUIDs, invite IDs are alphanumeric codes.
    Ok(if is_invite || uuid::Uuid::try_parse(id).is_err() {
        RelinkInput::Invite(id.to_string())
    } else {
        RelinkInput::Share(id.to_string())
    })
}

/// Resolves pasted input to a shared instance ID.
async fn resolve_shared_instance_id(
    input: &str,
    state: &Engine,
) -> crate::Result<String> {
    match parse_relink_input(input)? {
        RelinkInput::Share(id) => Ok(id),
        RelinkInput::Invite(invite_id) => {
            find_shared_instance_invite_info(&invite_id, state)
                .await?
                .map(|invite| invite.instance_id)
                .ok_or(crate::state::SharingProblem::LinkNotFound.into())
        }
    }
}

/// A shared instance a local instance could be relinked to.
struct RelinkTarget {
    preview: SharedInstanceRelinkPreview,
    user_id: String,
}

/// Checks that the local instance can be relinked, then fetches the shared
/// instance and what would prevent relinking the instance to it.
async fn relink_target(
    metadata: &::instances::InstanceMetadata,
    shared_instance_id: &str,
    state: &Engine,
) -> crate::Result<RelinkTarget> {
    ensure_relinkable_instance(metadata)?;
    let user_id = linked_amberite_user_id(state)
        .await?
        .ok_or(crate::ErrorKind::NotLoggedIn)?;

    let read = match read_joined_share(shared_instance_id, Age::Current, state)
        .await?
    {
        SharedInstanceRemoteResponse::Available(read) => read,
        SharedInstanceRemoteResponse::Unavailable(
            SharedInstanceUnavailableReason::Deleted,
        ) => bail!(crate::state::SharingProblem::LinkNotFound),
        SharedInstanceRemoteResponse::Unavailable(reason) => {
            return Err(shared_instance_unavailable_error(reason));
        }
    };
    let remote = read.share.as_ref().ok_or(crate::ErrorKind::NotLoggedIn)?;
    let latest_version = latest_version(&read)?;
    let content = &latest_version.manifest.content;
    let (loader, _) = instance_loader(content);
    let game_version = content.game_version.clone();

    let blocker = if remote.linked_server.is_some() {
        Some(SharedInstanceRelinkBlocker::ServerManaged)
    } else if remote.owner_id != user_id {
        Some(SharedInstanceRelinkBlocker::NotOwner)
    } else {
        ::instances::list_instances(&state.pool)
            .await?
            .into_iter()
            .find(|instance| {
                instance.shared_instance.as_ref().is_some_and(|attachment| {
                    attachment.id == shared_instance_id
                })
            })
            .map(|instance| SharedInstanceRelinkBlocker::AlreadyLinked {
                instance_id: instance.instance.id,
                instance_name: instance.instance.name,
            })
    };

    let content_set = &metadata.applied_content_set;
    Ok(RelinkTarget {
        preview: SharedInstanceRelinkPreview {
            shared_instance_id: shared_instance_id.to_string(),
            name: remote.name.clone(),
            icon_url: remote.icon.clone().filter(|icon| !icon.is_empty()),
            version: latest_version.version,
            game_version_mismatch: content_set.game_version != game_version,
            game_version,
            loader_mismatch: content_set.loader != loader,
            loader,
            blocker,
        },
        user_id,
    })
}

/// Checks that a local instance is installed, unlinked and could be shared.
fn ensure_relinkable_instance(
    metadata: &::instances::InstanceMetadata,
) -> crate::Result<()> {
    if metadata.shared_instance.is_some()
        || matches!(metadata.link, InstanceLink::SharedInstance { .. })
    {
        bail!(crate::state::SharingProblem::AlreadyShared);
    }
    if matches!(
        metadata.link,
        InstanceLink::ServerProject { .. }
            | InstanceLink::ServerProjectModpack { .. }
            | InstanceLink::ModrinthHosting { .. }
    ) {
        bail!(crate::state::SharingProblem::ServerProject);
    }
    if metadata.quarantined {
        bail!(crate::state::SharingProblem::Quarantined);
    }
    if metadata.instance.install_stage
        != ::instances::InstanceInstallStage::Installed
    {
        bail!(crate::state::SharingProblem::NotInstalled);
    }

    ensure_shareable_link(&metadata.link)
}
