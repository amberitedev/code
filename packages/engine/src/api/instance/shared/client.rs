//! The engine's side of the backend's share RPCs: the host's backend credential, the API
//! semaphore, the App's errors, and the shapes its commands return. A Core's key calls the twins
//! it has.

use super::install::*;
use super::*;
use crate::ErrorKind;
use crate::sharing::backend::{Backend, BackendCallError};
use crate::sharing::shares::{
    Caller, Icon, ShareBackend, Unavailable, delete_share, set_icon,
};
use crate::state::{BackendSessionKind, Sessions};
use rsfx::rpc::{Member, Rpc, Unary};

rsfx::import!({ BackendError, ForbiddenReason } from "@amberite/contracts/backend");

use backend_rpcs::{
    AcceptInvite, AcceptPendingInvite, CreateInvite, CreateServerShare,
    CreateSharedInstance, DeclinePendingInvite, DeleteInvite, GetInvite,
    GetLatestShareVersion, GetLatestVersion, GetSharedInstance,
    InviteInstanceUsers, ListInstanceUsers, ListInvites, RemoveInstanceUsers,
    RenameServerShare, UpdateSharedInstance,
};

/// How long a call may take, but for uploads and pushes, which take as long as they need.
const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

#[derive(Debug)]
pub(super) enum SharedInstanceRemoteResponse<T> {
    Available(T),
    Unavailable(SharedInstanceUnavailableReason),
}

#[derive(Clone, Debug)]
pub(super) struct ExternalFileCandidate {
    pub(super) file_name: String,
    pub(super) file_type: String,
    pub(super) source: ExternalFileSource,
}

#[derive(Clone, Debug)]
pub(super) enum ExternalFileSource {
    InstanceFile(String),
    SharedFile(std::path::PathBuf),
}

/// The loader an instance installs a version with. Servers without a client loader (vanilla,
/// Paper, Purpur) are installed as Fabric so players can add client-side mods on top.
pub(super) fn instance_loader(
    version: &InstanceVersion,
) -> (ModLoader, String) {
    let content = &version.manifest.content;
    let loader = crate::sharing::versions::loader_name(content);
    match ModLoader::from_string(&loader) {
        ModLoader::Vanilla => (ModLoader::Fabric, String::new()),
        loader => (loader, content.loader_version.clone()),
    }
}

/// Refuses a version whose removed files the App would not apply.
pub(super) fn check_removed_files(
    version: &InstanceVersion,
) -> crate::Result<()> {
    crate::sharing::versions::check_removed_files(version)
        .map_err(|error| ErrorKind::InputError(error.to_string()).into())
}

/// A date the backend sent, which it writes as ISO 8601.
pub(super) fn date(text: &str) -> crate::Result<DateTime<Utc>> {
    let date = DateTime::parse_from_rfc3339(text)
        .with_context(|| format!("the backend sent an invalid date: {text}"))?;
    Ok(date.with_timezone(&Utc))
}

/// The backend as the host's credential: the signed-in account, or a Core's key. Uploads and
/// pushes take `long` to have no overall timeout.
fn backend_with(
    sessions: &Sessions,
    long: bool,
) -> crate::Result<ShareBackend> {
    if sessions.accounts.is_none() {
        return Err(anyhow::anyhow!(
            "Amberite shared clients service is not configured"
        )
        .context(ErrorKind::SharedInstancesApiError));
    }
    let session = sessions.backend().ok_or(ErrorKind::NotLoggedIn)?;
    let backend = Backend::new(
        session.base_url.as_str(),
        Some(&session.bearer),
        &crate::launcher_user_agent(),
    )
    .map_err(backend_error)?;
    Ok(ShareBackend {
        backend: if long {
            backend
        } else {
            backend.timeout(TIMEOUT)
        },
        caller: match session.kind {
            BackendSessionKind::User { .. } => Caller::Account,
            BackendSessionKind::CoreKey => Caller::Core,
        },
    })
}

/// The share RPCs as the host's backend credential.
pub(crate) fn share_backend(
    sessions: &Sessions,
) -> crate::Result<ShareBackend> {
    backend_with(sessions, false)
}

/// The share RPCs as the host's backend credential, without an overall timeout, for a push.
pub(super) fn push_backend(sessions: &Sessions) -> crate::Result<ShareBackend> {
    backend_with(sessions, true)
}

/// The App's error for a failed call. An unreachable or failing backend is
/// `SharedInstancesApiError`; a refusal keeps the backend's message.
pub(super) fn backend_error(error: BackendCallError) -> crate::Error {
    if let Some(reason) = Unavailable::of(&error) {
        return ErrorKind::SharedInstanceUnavailable(unavailable_reason(
            reason,
        ))
        .into();
    }
    let refused = error.refused().is_some();
    let error = anyhow::Error::new(error);
    if refused {
        error
    } else {
        error.context(ErrorKind::SharedInstancesApiError)
    }
}

pub(super) fn unavailable_reason(
    reason: Unavailable,
) -> SharedInstanceUnavailableReason {
    match reason {
        Unavailable::Deleted => SharedInstanceUnavailableReason::Deleted,
        Unavailable::AccessRevoked => {
            SharedInstanceUnavailableReason::AccessRevoked
        }
    }
}

/// One call while holding the API semaphore.
async fn send<R>(
    state: &Engine,
    backend: &Backend,
    payload: R,
) -> crate::Result<Result<R::Success, BackendCallError>>
where
    R: Rpc<Kind = Unary> + Member<BackendRpcs>,
{
    let _permit = state.api_semaphore.0.acquire().await?;
    Ok(backend.call(payload).await)
}

/// One call as the signed-in account.
async fn call<R>(state: &Engine, payload: R) -> crate::Result<R::Success>
where
    R: Rpc<Kind = Unary> + Member<BackendRpcs>,
{
    let backend = share_backend(&state.sessions)?;
    send(state, &backend.backend, payload)
        .await?
        .map_err(backend_error)
}

/// A call on a share, telling an unavailable share apart. A revoked member without a session
/// means the account signed out.
async fn call_share<T>(
    state: &Engine,
    result: Result<T, BackendCallError>,
) -> crate::Result<SharedInstanceRemoteResponse<T>> {
    match result {
        Ok(value) => Ok(SharedInstanceRemoteResponse::Available(value)),
        Err(error) => match Unavailable::of(&error) {
            Some(reason) => {
                if reason == Unavailable::AccessRevoked
                    && !active_amberite_session_is_configured(state).await?
                {
                    bail!(ErrorKind::NotLoggedIn);
                }
                Ok(SharedInstanceRemoteResponse::Unavailable(
                    unavailable_reason(reason),
                ))
            }
            None => Err(backend_error(error)),
        },
    }
}

/// A new share of instance `instance_id`: the account's, or with a Core's key its owner's share
/// of server `instance_id`.
pub(super) async fn create_remote_instance(
    name: String,
    instance_id: &str,
    state: &Engine,
) -> crate::Result<String> {
    let shares = share_backend(&state.sessions)?;
    let backend = &shares.backend;
    let created = match shares.caller {
        Caller::Account => send(state, backend, CreateSharedInstance { name })
            .await?
            .map(|created| created.id),
        Caller::Core => {
            let server_id = instance_id.to_owned();
            send(state, backend, CreateServerShare { name, server_id })
                .await?
                .map(|created| created.id)
        }
    };
    created.map_err(backend_error)
}

pub(super) async fn delete_remote_instance(
    shared_instance_id: &str,
    state: &Engine,
) -> crate::Result<()> {
    let shares = share_backend(&state.sessions)?;
    let _permit = state.api_semaphore.0.acquire().await?;
    delete_share(&shares, shared_instance_id)
        .await
        .map_err(backend_error)
}

pub(super) async fn update_remote_instance(
    shared_instance_id: &str,
    name: String,
    state: &Engine,
) -> crate::Result<()> {
    let shares = share_backend(&state.sessions)?;
    let (backend, id) = (&shares.backend, shared_instance_id.to_owned());
    let updated = match shares.caller {
        Caller::Account => {
            send(state, backend, UpdateSharedInstance { id, name }).await?
        }
        Caller::Core => {
            send(state, backend, RenameServerShare { id, name }).await?
        }
    };
    updated.map_err(backend_error)
}

pub(super) async fn get_remote_instance_access(
    shared_instance_id: &str,
    state: &Engine,
) -> crate::Result<SharedInstanceRemoteResponse<SharedInstance>> {
    let shares = share_backend(&state.sessions)?;
    let id = shared_instance_id.to_owned();
    let result = send(state, &shares.backend, GetSharedInstance { id }).await?;
    Ok(match call_share(state, result).await? {
        SharedInstanceRemoteResponse::Available(instance)
            if instance.quarantine =>
        {
            SharedInstanceRemoteResponse::Unavailable(
                SharedInstanceUnavailableReason::Quarantined,
            )
        }
        response => response,
    })
}

pub(super) async fn update_remote_instance_icon(
    shared_instance_id: &str,
    icon_path: Option<&str>,
    icon_config: Option<&IconConfig>,
    state: &Engine,
) -> crate::Result<()> {
    // An icon editor icon goes up as its settings alone; members draw it themselves.
    let icon = match (icon_config, icon_path) {
        (Some(config), _) => Icon::Generated(config.clone()),
        (None, Some(icon_path)) => {
            Icon::Image(crate::util::io::read(icon_path).await?)
        }
        (None, None) => Icon::None,
    };
    let shares = backend_with(&state.sessions, matches!(icon, Icon::Image(_)))?;
    let _permit = state.api_semaphore.0.acquire().await?;
    set_icon(&shares, shared_instance_id, icon)
        .await
        .map_err(backend_error)
}

pub(super) async fn get_remote_users(
    shared_instance_id: &str,
    state: &Engine,
) -> crate::Result<SharedInstanceUsers> {
    let id = shared_instance_id.to_owned();
    let users = call(state, ListInstanceUsers { id }).await?;
    Ok(SharedInstanceUsers::from_users(
        users
            .users
            .into_iter()
            .map(shared_instance_user)
            .collect::<crate::Result<_>>()?,
        users.tokens as i32,
    ))
}

fn shared_instance_user(
    user: InstanceUser,
) -> crate::Result<SharedInstanceUser> {
    Ok(SharedInstanceUser {
        id: user.id,
        joined_at: user.joined_at.as_deref().map(date).transpose()?,
        join_type: match user.join_type {
            JoinType::Owner => SharedInstanceJoinType::Owner,
            JoinType::Invite => SharedInstanceJoinType::Invite,
            JoinType::Link => SharedInstanceJoinType::Link,
        },
        last_played: user.last_played.as_deref().map(date).transpose()?,
    })
}

pub(super) async fn get_latest_remote_version(
    shared_instance_id: &str,
    state: &Engine,
) -> crate::Result<InstanceVersion> {
    match get_latest_remote_version_optional_unavailable(
        shared_instance_id,
        state,
    )
    .await?
    {
        SharedInstanceRemoteResponse::Available(version) => Ok(version),
        SharedInstanceRemoteResponse::Unavailable(reason) => {
            Err(shared_instance_unavailable_error(reason))
        }
    }
}

pub(super) async fn get_latest_remote_version_optional_unavailable(
    shared_instance_id: &str,
    state: &Engine,
) -> crate::Result<SharedInstanceRemoteResponse<InstanceVersion>> {
    let shares = share_backend(&state.sessions)?;
    let (backend, id) = (&shares.backend, shared_instance_id.to_owned());
    let result = match shares.caller {
        Caller::Account => {
            send(state, backend, GetLatestVersion { id }).await?
        }
        Caller::Core => {
            send(state, backend, GetLatestShareVersion { id }).await?
        }
    };
    call_share(state, result).await
}

pub(super) async fn add_remote_users(
    shared_instance_id: &str,
    user_ids: Vec<String>,
    state: &Engine,
) -> crate::Result<()> {
    let id = shared_instance_id.to_owned();
    let invited = call(state, InviteInstanceUsers { id, user_ids }).await?;
    if !invited.failed.is_empty() {
        bail!(ErrorKind::InputError(format!(
            "{} of the invited accounts do not allow sharing invitations in their privacy settings",
            invited.failed.len()
        )));
    }
    Ok(())
}

pub(super) async fn remove_remote_users(
    shared_instance_id: &str,
    user_ids: Vec<String>,
    state: &Engine,
) -> crate::Result<()> {
    let id = shared_instance_id.to_owned();
    call(state, RemoveInstanceUsers { id, user_ids }).await
}

/// Takes `user_id`, the caller, off the share. A share that is gone, or that they were removed
/// from, is left already.
pub(super) async fn leave_remote_share(
    shared_instance_id: &str,
    user_id: String,
    state: &Engine,
) -> crate::Result<()> {
    let shares = share_backend(&state.sessions)?;
    let leave = RemoveInstanceUsers {
        id: shared_instance_id.to_owned(),
        user_ids: vec![user_id],
    };
    match send(state, &shares.backend, leave).await? {
        Err(error)
            if Unavailable::of(&error).is_none()
                && !matches!(
                    error.refused(),
                    Some(BackendError::Forbidden(forbidden))
                        if forbidden.reason == ForbiddenReason::AccessRevoked
                ) =>
        {
            Err(backend_error(error))
        }
        _ => Ok(()),
    }
}

/// Accepts the caller's pending invite. False when there is none.
pub(super) async fn accept_pending_remote_invite(
    shared_instance_id: &str,
    state: &Engine,
) -> crate::Result<bool> {
    let shares = share_backend(&state.sessions)?;
    let id = shared_instance_id.to_owned();
    match send(state, &shares.backend, AcceptPendingInvite { id }).await? {
        Ok(()) => Ok(true),
        Err(error) if Unavailable::of(&error) == Some(Unavailable::Deleted) => {
            Ok(false)
        }
        Err(error) => Err(backend_error(error)),
    }
}

/// Joins the share through an invite link. Joining a share one already has is done.
pub(super) async fn accept_shared_instance_invite(
    shared_instance_id: &str,
    invite: &str,
    state: &Engine,
) -> crate::Result<()> {
    call(
        state,
        AcceptInvite {
            id: shared_instance_id.to_owned(),
            invite_id: invite.to_owned(),
        },
    )
    .await
}

pub(super) async fn create_remote_invite(
    shared_instance_id: &str,
    max_age_seconds: i32,
    max_uses: i32,
    state: &Engine,
) -> crate::Result<String> {
    let invite = CreateInvite {
        id: shared_instance_id.to_owned(),
        max_age: Some(max_age_seconds.max(0) as u32),
        max_uses: Some(max_uses.max(0) as u32),
    };
    Ok(call(state, invite).await?.id)
}

pub(super) async fn delete_remote_invite(
    shared_instance_id: &str,
    invite: &str,
    state: &Engine,
) -> crate::Result<()> {
    call(
        state,
        DeleteInvite {
            id: shared_instance_id.to_owned(),
            invite_id: invite.to_owned(),
        },
    )
    .await
}

pub(super) async fn get_remote_invites(
    shared_instance_id: &str,
    state: &Engine,
) -> crate::Result<Vec<SharedInstanceInvite>> {
    let id = shared_instance_id.to_owned();
    call(state, ListInvites { id })
        .await?
        .into_iter()
        .map(|link| {
            Ok(SharedInstanceInvite {
                expiration: date(&link.expiration)?,
                id: link.id,
                max_uses: link.max_uses as i32,
                uses: link.uses as i32,
            })
        })
        .collect()
}

/// An invite's preview, which anyone may read, signed in or not.
pub(super) async fn get_shared_instance_invite_info(
    invite_id: &str,
    state: &Engine,
) -> crate::Result<Invite> {
    invite_preview(invite_id, state)
        .await?
        .map_err(backend_error)
}

/// An invite's preview, or `None` when no usable invite has this ID.
pub(super) async fn find_shared_instance_invite_info(
    invite_id: &str,
    state: &Engine,
) -> crate::Result<Option<Invite>> {
    match invite_preview(invite_id, state).await? {
        Ok(invite) => Ok(Some(invite)),
        Err(error) if Unavailable::of(&error) == Some(Unavailable::Deleted) => {
            Ok(None)
        }
        Err(error) => Err(backend_error(error)),
    }
}

async fn invite_preview(
    invite_id: &str,
    state: &Engine,
) -> crate::Result<Result<Invite, BackendCallError>> {
    let base_url = state
        .sessions
        .accounts
        .as_ref()
        .map(|accounts| &accounts.api)
        .context("Amberite shared clients service is not configured")?;
    let backend =
        Backend::new(base_url.as_str(), None, &crate::launcher_user_agent())
            .map_err(backend_error)?
            .timeout(TIMEOUT);
    let preview = GetInvite {
        id: invite_id.to_owned(),
        version: Some(true),
    };
    send(state, &backend, preview).await
}

pub(super) async fn decline_pending_remote_invite(
    shared_instance_id: &str,
    state: &Engine,
) -> crate::Result<()> {
    let id = shared_instance_id.to_owned();
    call(state, DeclinePendingInvite { id }).await
}

pub(super) async fn active_amberite_session_is_configured(
    state: &Engine,
) -> crate::Result<bool> {
    Ok(state.sessions.backend().is_some())
}
