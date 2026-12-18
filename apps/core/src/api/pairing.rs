//! Pairing as the owner sees it on this machine, and removing this Core from its account. The App
//! unpairs before it deletes the Core on the backend; `copal logout` has the Core leave the account
//! itself first. A Core that was off when its owner removed it learns from the backend instead, at
//! its next start (see `access::sync`).

use std::time::{Duration, Instant};

use contracts::{ApiError, ErrorCode};
use engine::sharing::backend::Backend;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};
use sqlx::SqlitePool;

use super::{Core, CoreState, die, died, fail, internal, unary};
use crate::{
    CoreRpcs,
    access::{Caller, Changed, activity, pairing, sync},
    core_rpcs::{
        GetPairing, GetPairingError, RequestPairingCode, RequestPairingCodeError,
        Unpair, UnpairError,
    },
};

rsfx::import!({
    Action, PairingStatus, PairingUnavailable, PairingUnavailableReason
} from "@amberite/contracts/core");

/// How long `POST /pairing/code` waits for the new code.
const NEW_CODE_WAIT: Duration = Duration::from_secs(20);
/// How long `DELETE /pairing` from the CLI waits for the backend.
const LEAVE_TIMEOUT: Duration = Duration::from_secs(10);

rsfx::import!({ BackendError, BackendRpcs } from "@amberite/contracts/backend");

/// The owner's name, while the Core has one.
pub async fn owner(db: &SqlitePool) -> Result<Option<String>, ApiError> {
    sqlx::query_scalar(
        "SELECT u.name FROM core c JOIN users u ON u.id = c.owner_user_id WHERE c.id = 1",
    )
    .fetch_optional(db)
    .await
    .map_err(internal)
}

async fn status(db: &SqlitePool) -> Result<PairingStatus, ApiError> {
    let paired = pairing::paired(db).await.map_err(internal)?;
    let shown = if paired {
        None
    } else {
        pairing::shown(db).await.map_err(internal)?
    };
    let owner = if paired { owner(db).await? } else { None };
    Ok(PairingStatus {
        paired,
        owner,
        expires_at: shown
            .as_ref()
            .map(|shown| crate::access::at(shown.expires_at).into()),
        code: shown.map(|shown| shown.code),
    })
}

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    unary!(builder, core, [get_pairing, request_pairing_code, unpair])
}

impl Core {
    async fn get_pairing(
        &self,
        _: GetPairing,
        call: RpcContext,
    ) -> Result<PairingStatus, Failure<GetPairingError>> {
        self.owner(&call).await?;
        status(&self.db).await.map_err(died)
    }

    /// Drops the code shown and waits for the backend's next one.
    async fn request_pairing_code(
        &self,
        _: RequestPairingCode,
        call: RpcContext,
    ) -> Result<PairingStatus, Failure<RequestPairingCodeError>> {
        self.owner(&call).await?;
        if pairing::paired(&self.db).await.map_err(die)? {
            return Err(fail(PairingUnavailable {
                reason: PairingUnavailableReason::Paired,
            }));
        }
        let old = pairing::shown(&self.db)
            .await
            .map_err(die)?
            .map(|shown| shown.code);
        pairing::drop_code(&self.db).await.map_err(die)?;
        self.access.new_code.notify_one();
        let deadline = Instant::now() + NEW_CODE_WAIT;
        loop {
            let status = status(&self.db).await.map_err(died)?;
            if status.paired || (status.code.is_some() && status.code != old) {
                return Ok(status);
            }
            if Instant::now() > deadline {
                return Err(fail(PairingUnavailable {
                    reason: PairingUnavailableReason::TooSoon,
                }));
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }

    /// Removes the Core from its owner's account; sync pairs it again with a new code.
    async fn unpair(
        &self,
        _: Unpair,
        call: RpcContext,
    ) -> Result<(), Failure<UnpairError>> {
        let caller = self.dangerous(&call).await?;
        // The App removes the Core on the backend itself; the CLI has no one else to.
        if matches!(caller, Caller::Local) {
            leave_account(self).await.map_err(died)?;
        }
        let mut tx = crate::db::write(&self.db).await.map_err(die)?;
        activity::record(&mut tx, &caller, None, &Action::CoreRemoved {})
            .await
            .map_err(die)?;
        sync::unpair(&mut tx).await.map_err(die)?;
        tx.commit().await.map_err(die)?;
        let _ = self.access.changed.send(Changed::Everyone);
        self.servers.list_changed();
        self.access.owed.notify_one();
        Ok(())
    }
}

async fn leave_account(state: &CoreState) -> Result<(), ApiError> {
    match leave(&state.db, state.storage.backend_url())
        .await
        .map_err(internal)?
    {
        Some(false) => Err(ApiError::new(
            ErrorCode::InternalError,
            "Core could not reach Amberite to leave the account. Check the internet connection and try again, or remove this Core in Amberite under Settings, Cores.",
        )),
        Some(true) | None => Ok(()),
    }
}

/// Whether the backend took the Core in `db` off its account. `None` when there is nothing to
/// leave: no backend, or not paired. `copal uninstall` calls this too, before it deletes the
/// key with the data folder.
pub async fn leave(
    db: &SqlitePool,
    backend_url: Option<&str>,
) -> sqlx::Result<Option<bool>> {
    let Some(base) = backend_url else {
        return Ok(None);
    };
    let key: Option<String> = sqlx::query_scalar(
        "SELECT backend_key FROM core WHERE id = 1 AND owner_user_id IS NOT NULL",
    )
    .fetch_optional(db)
    .await?
    .flatten();
    let Some(key) = key else {
        return Ok(None);
    };
    Ok(Some(told(base, &key).await))
}

/// Whether the backend took the Core with `key` off its account.
async fn told(base: &str, key: &str) -> bool {
    let Ok(backend) = Backend::new(base, Some(key), crate::daemon::USER_AGENT)
    else {
        return false;
    };
    let backend = backend.timeout(LEAVE_TIMEOUT);
    match backend.call(backend_rpcs::LeaveAccount).await {
        Ok(()) => true,
        Err(error)
            if matches!(
                error.refused(),
                Some(BackendError::CoreRemoved(_))
            ) =>
        {
            true
        }
        Err(error) => {
            tracing::warn!(%error, "could not leave the account");
            false
        }
    }
}
