//! Signing in to Amberite with a Minecraft account, and linking more of them, by proof (see
//! [`prove`]).

use engine::{BackendSession, ErrorKind};
use futures::{StreamExt as _, stream};
use sharing::backend::{Backend, BackendCallError};
use uuid::Uuid;

use crate::accounts::state::{Credentials, Proven, prove};
use crate::accounts::{minecraft_auth, mr_auth, self_hosted};
use crate::presence::Presence;
use crate::state::Desktop;

rsfx::import!({ BackendRpcs } from "@amberite/contracts/backend");
rsfx::import!({ MAX_PROOFS } from "@amberite/contracts/limits");

/// Proofs made at once. Each asks Mojang twice.
const PROOFS_AT_ONCE: usize = 3;

/// Why an account did not sign in or link: Minecraft's half failed, or Amberite's.
#[derive(Debug, thiserror::Error)]
pub enum LinkError {
    #[error("{0:#}")]
    Minecraft(engine::Error),
    #[error(transparent)]
    Backend(#[from] BackendCallError),
    #[error("{0:#}")]
    Other(#[from] engine::Error),
}

/// Signs in to the Amberite account `account` is linked to, which is made when there is none.
pub async fn sign_in(
    desktop: &Desktop,
    presence: &Presence,
    account: &Credentials,
) -> Result<(), LinkError> {
    let api = engine::self_hosted::accounts::api(&desktop.sessions)
        .ok_or_else(|| engine::Error::from(ErrorKind::NotLoggedIn))?;
    let proven = prove(account, &origin(api))
        .await
        .map_err(|error| LinkError::Minecraft(error.into()))?;
    let backend = Backend::new(api.as_str(), None, &crate::user_agent())?
        .timeout(std::time::Duration::from_secs(30));
    let signed_in = backend
        .call(backend_rpcs::SignInWithMinecraft {
            proof: proven.proof,
        })
        .await?;
    mr_auth::save_session(desktop, presence, signed_in.session).await?;
    let id = account.offline_profile.id;
    Credentials::set_proven_name(id, Some(&proven.name), desktop.accounts())
        .await?;
    Ok(())
}

/// Links `account`, which its owner just signed in to, to the signed-in Amberite account, and adds
/// it to the launcher. False when it is linked to someone else's.
pub async fn link(
    desktop: &Desktop,
    account: &mut Credentials,
) -> Result<bool, LinkError> {
    let session = session(desktop)?;
    let proven = prove(account, &origin(&session.base_url))
        .await
        .map_err(|error| LinkError::Minecraft(error.into()))?;
    let id = account.offline_profile.id;
    let proven = [(id, proven)];
    if !send_proofs(&session, &proven).await?.is_empty() {
        return Ok(false);
    }
    // They go on playing as whom they did.
    let playing = Credentials::get_active(desktop.accounts()).await?;
    account.active = playing.is_none_or(|one| one.offline_profile.id == id);
    minecraft_auth::save(desktop, account).await?;
    set_proven_names(desktop, &proven, &[]).await?;
    Ok(true)
}

/// Links the accounts proven, or brings the names of linked ones up to date. Answers those linked
/// to someone else's Amberite account.
async fn send_proofs(
    session: &BackendSession,
    proven: &[(Uuid, Proven)],
) -> Result<Vec<Uuid>, LinkError> {
    let backend = self_hosted::client(&session.base_url, &session.bearer)?;
    let mut others = Vec::new();
    for batch in proven.chunks(MAX_PROOFS as usize) {
        let proofs = batch.iter().map(|(_, one)| one.proof.clone()).collect();
        let taken = backend
            .call(backend_rpcs::LinkMinecraftAccounts { proofs })
            .await?
            .taken;
        others.extend(
            batch
                .iter()
                .map(|(id, _)| *id)
                .filter(|id| taken.contains(&id.to_string())),
        );
    }
    Ok(others)
}

/// Remembers the names the backend has now, except of `others`.
async fn set_proven_names(
    desktop: &Desktop,
    proven: &[(Uuid, Proven)],
    others: &[Uuid],
) -> Result<(), LinkError> {
    for (id, one) in proven.iter().filter(|(id, _)| !others.contains(id)) {
        Credentials::set_proven_name(*id, Some(&one.name), desktop.accounts())
            .await?;
    }
    Ok(())
}

/// Tells the backend the new names of linked Minecraft accounts that were renamed, so friends
/// find them. Asks it nothing when none was.
pub async fn update_names(desktop: &Desktop) -> Result<(), LinkError> {
    let Ok(session) = session(desktop) else {
        return Ok(());
    };
    let renamed = Credentials::renamed(desktop.accounts()).await?;
    if renamed.is_empty() {
        return Ok(());
    }
    // Linking one that was unlinked since would link it again.
    let linked = self_hosted::client(&session.base_url, &session.bearer)?
        .call(backend_rpcs::GetAccount)
        .await?
        .minecraft_accounts;
    let (renamed, gone): (Vec<_>, Vec<_>) =
        renamed.into_iter().partition(|id| {
            let id = id.to_string();
            linked.iter().any(|account| account.id == id)
        });
    for id in gone {
        Credentials::set_proven_name(id, None, desktop.accounts()).await?;
    }
    let origin = origin(&session.base_url);
    let proofs = stream::iter(renamed)
        .map(|id| {
            let origin = &origin;
            async move { (id, prove_saved(desktop, id, origin).await) }
        })
        .buffered(PROOFS_AT_ONCE)
        .collect::<Vec<_>>()
        .await;
    let mut proven = Vec::new();
    for (id, proof) in proofs {
        match proof {
            Ok(proof) => proven.push((id, proof)),
            Err(error) => tracing::warn!(
                "Could not prove the new name of Minecraft account {id}: {error:?}"
            ),
        }
    }
    let others = send_proofs(&session, &proven).await?;
    set_proven_names(desktop, &proven, &others).await?;
    for id in others {
        tracing::warn!("Minecraft account {id} is someone else's by now");
    }
    Ok(())
}

async fn prove_saved(
    desktop: &Desktop,
    id: Uuid,
    origin: &str,
) -> engine::Result<Proven> {
    let account = Credentials::renewed(id, desktop.accounts())
        .await?
        .ok_or(ErrorKind::NoMinecraftProfile)?;
    Ok(prove(&account, origin).await?)
}

fn session(desktop: &Desktop) -> engine::Result<BackendSession> {
    Ok(self_hosted::backend(&desktop.sessions)?
        .ok_or(ErrorKind::NotLoggedIn)?)
}

/// What the backend calls its own address, which a proof is bound to.
fn origin(api: &reqwest::Url) -> String {
    api.origin().ascii_serialization()
}
