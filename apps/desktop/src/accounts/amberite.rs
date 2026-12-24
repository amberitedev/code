//! Signing in to Amberite with a Minecraft account, and linking more of them, by proof (see
//! [`prove`]).

use engine::sharing::backend::{Backend, BackendCallError};
use engine::{BackendSession, ErrorKind};
use futures::{StreamExt as _, stream};
use uuid::Uuid;

use crate::accounts::state::{Credentials, prove};
use crate::accounts::{mr_auth, self_hosted};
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

/// A Minecraft account that was not linked.
pub struct Unlinked {
    pub id: Uuid,
    /// `None` when it is linked to someone else's Amberite account.
    pub error: Option<engine::Error>,
}

/// Signs in to the Amberite account `account` is linked to. Answers whether that just made it.
pub async fn sign_in(
    desktop: &Desktop,
    presence: &Presence,
    account: &Credentials,
) -> Result<bool, LinkError> {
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
    Credentials::set_proven_name(id, Some(&proven.name), desktop.pool())
        .await?;
    Ok(signed_in.created)
}

/// Links `ids`, Minecraft accounts of the launcher, to the signed-in Amberite account, or brings
/// the names of linked ones up to date. Answers those it could not link.
pub async fn link(
    desktop: &Desktop,
    ids: Vec<Uuid>,
) -> Result<Vec<Unlinked>, LinkError> {
    let session = session(desktop)?;
    let origin = origin(&session.base_url);
    let proofs = stream::iter(ids)
        .map(|id| {
            let origin = &origin;
            async move { (id, prove_saved(desktop, id, origin).await) }
        })
        .buffered(PROOFS_AT_ONCE)
        .collect::<Vec<_>>()
        .await;

    let mut unlinked = Vec::new();
    let mut proven = Vec::new();
    for (id, proof) in proofs {
        match proof {
            Ok(proof) => proven.push((id, proof)),
            Err(error) => unlinked.push(Unlinked {
                id,
                error: Some(error),
            }),
        }
    }
    if proven.is_empty() {
        return Ok(unlinked);
    }
    let backend = self_hosted::client(&session.base_url, &session.bearer)?;
    for batch in proven.chunks(MAX_PROOFS as usize) {
        let proofs = batch.iter().map(|(_, one)| one.proof.clone()).collect();
        let taken = backend
            .call(backend_rpcs::LinkMinecraftAccounts { proofs })
            .await?
            .taken;
        for (id, one) in batch {
            if taken.contains(&id.to_string()) {
                unlinked.push(Unlinked {
                    id: *id,
                    error: None,
                });
            } else {
                Credentials::set_proven_name(
                    *id,
                    Some(&one.name),
                    desktop.pool(),
                )
                .await?;
            }
        }
    }
    Ok(unlinked)
}

/// Tells the backend the new names of linked Minecraft accounts that were renamed, so friends
/// find them. Asks it nothing when none was.
pub async fn update_names(desktop: &Desktop) -> Result<(), LinkError> {
    let Ok(session) = session(desktop) else {
        return Ok(());
    };
    let renamed = Credentials::renamed(desktop.pool()).await?;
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
        Credentials::set_proven_name(id, None, desktop.pool()).await?;
    }
    for unlinked in link(desktop, renamed).await? {
        tracing::warn!(
            "Could not update the name of Minecraft account {}: {:?}",
            unlinked.id,
            unlinked.error
        );
    }
    Ok(())
}

async fn prove_saved(
    desktop: &Desktop,
    id: Uuid,
    origin: &str,
) -> engine::Result<crate::accounts::state::Proven> {
    let account = Credentials::renewed(id, desktop.pool())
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
