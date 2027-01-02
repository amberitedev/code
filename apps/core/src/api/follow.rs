//! A server following an App instance through the instance's share, as one more member: the
//! engine reads the share's latest version as the Core's owner, who must read the share, and
//! applies it as a member's update. A running server keeps running; the version waits for it to
//! stop, or with `restart` the server is stopped for it and started again after.

use std::sync::Arc;

use engine::install::Unfinished;
use instances::{SharedInstanceAttachment, SharedInstanceRole};
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};
use shared::ApiError;

use super::{
    Core, CoreState, api_error, busy, die, died, fail, internal,
    servers::{finish_job, forget_players},
    unary,
};
use crate::{
    CoreRpcs,
    access::activity,
    core_rpcs::{FollowInstance, FollowInstanceError},
    servers::{Hold, Lifecycle, Phase, ServerError},
};

rsfx::import!({ Action, LinkedInstance, LinkedPackState } from "@amberite/contracts/core");

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    unary!(builder, core, [follow_instance])
}

impl Core {
    async fn follow_instance(
        &self,
        FollowInstance {
            server_id: id,
            instance_id,
            instance_name,
            shared_instance_id,
            restart,
        }: FollowInstance,
        call: RpcContext,
    ) -> Result<(), Failure<FollowInstanceError>> {
        let caller = self.on_server(&call, &id).await?;
        let stops = self.servers.owner_stops(&id);
        if self.servers.engine_installing(&id) {
            return Err(busy(&id, ServerError::Installing));
        }
        // Read now, so a version that cannot go fails the call, and from the backend: the App just
        // pushed one. The update takes the same answer.
        let change = engine::share_changes::ShareChange::Other;
        engine::share_changes::shared(
            &self.engine,
            &shared_instance_id,
            change,
        )
        .await
        .map_err(|error| fail(engine::rpc::failure(&error)))?;
        engine::instance::followed_shared_instance_version(
            &self.engine,
            &id,
            &shared_instance_id,
        )
        .await
        .map_err(|error| fail(engine::rpc::failure(&error)))?;
        let hold = match self.servers.hold(&id) {
            Ok(hold) => Some(hold),
            Err(ServerError::AlreadyRunning | ServerError::CannotTell) => None,
            Err(error) => return Err(busy(&id, error)),
        };
        // A version still waiting from an earlier push is superseded.
        sqlx::query(
            "INSERT INTO follows (server_id, instance_id, instance_name, shared_instance_id, state, error, pending, start_after)              VALUES (?, ?, ?, ?, ?, NULL, ?, ?)              ON CONFLICT (server_id) DO UPDATE SET instance_id = excluded.instance_id,              instance_name = excluded.instance_name, shared_instance_id = excluded.shared_instance_id,              state = excluded.state, error = NULL, pending = excluded.pending,              start_after = excluded.start_after",
        )
        .bind(&id)
        .bind(&instance_id)
        .bind(&instance_name)
        .bind(&shared_instance_id)
        .bind(if hold.is_some() { "applying" } else { "pending" })
        .bind(hold.is_none())
        .bind(restart && hold.is_none())
        .execute(&self.db)
        .await
        .map_err(die)?;
        // A Stop pressed while this read the version came last, so it stays off.
        let stopped = self.servers.owner_stops(&id) != stops;
        if stopped {
            self.servers.take_start_after(&id).await.map_err(die)?;
        }
        self.servers.list_changed();
        activity::log(&self.db, &caller, Some(&id), Action::ContentChanged {})
            .await;
        match hold {
            Some(hold) => {
                if let Err(error) =
                    apply(&self.0, hold, shared_instance_id).await
                {
                    failed(self, &id, &error.description).await;
                    return Err(died(error));
                }
            }
            None => {
                if restart && !stopped {
                    let (state, id) = (Arc::clone(&self.0), id.clone());
                    tokio::spawn(async move {
                        match state.servers.stop_for_update(&id).await {
                            Ok(()) | Err(ServerError::NotRunning) => {}
                            Err(error) => {
                                tracing::warn!(server = %id, %error, "could not stop the server for its update");
                            }
                        }
                    });
                }
                // It may have stopped while the version was read.
                tokio::spawn(apply_pending(Arc::clone(&self.0), id));
            }
        }
        Ok(())
    }
}

/// Apply each version waiting for its server once the server stops, starting with those pushed
/// before the Core last stopped to servers that are stopped now. Also takes up the updates that
/// Core left part-way.
pub async fn apply_on_stop(state: Arc<CoreState>) {
    use tokio::sync::broadcast::error::RecvError;

    let mut events = state.servers.events.subscribe();
    take_up(&state).await;
    let waiting: Vec<String> =
        sqlx::query_scalar("SELECT server_id FROM follows WHERE pending")
            .fetch_all(&state.db)
            .await
            .unwrap_or_default();
    for id in waiting {
        tokio::spawn(apply_pending(Arc::clone(&state), id));
    }
    loop {
        match events.recv().await {
            Ok(Lifecycle::Ended(id)) => {
                tokio::spawn(apply_pending(Arc::clone(&state), id));
            }
            Ok(_) | Err(RecvError::Lagged(_)) => {}
            Err(RecvError::Closed) => return,
        }
    }
}

/// Takes up the updates a Core that stopped left part-way: the engine runs their installs on by
/// itself, so each only needs following to its end. A version whose install never started, or
/// ended just as the Core stopped, applies again. Also starts the servers it had not started again
/// yet.
async fn take_up(state: &Arc<CoreState>) {
    let left: Vec<(String, String)> = sqlx::query_as(
        "SELECT server_id, state FROM follows \
         WHERE state IN ('applying', 'failed') AND NOT pending",
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    for (id, update) in left {
        if let Some(run) = engine::install::applying_share(&state.engine, &id) {
            applying(state, &id).await;
            tokio::spawn(finish(Arc::clone(state), id, None, run));
        } else if update == "applying" {
            let _ = sqlx::query(
                "UPDATE follows SET state = 'pending', pending = 1 WHERE server_id = ?",
            )
            .bind(&id)
            .execute(&state.db)
            .await;
        } else {
            tokio::spawn(start_again(Arc::clone(state), id));
        }
    }
    let updated: Vec<String> = sqlx::query_scalar(
        "SELECT server_id FROM follows WHERE state IS NULL AND NOT pending AND start_after",
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    for id in updated {
        tokio::spawn(start_again(Arc::clone(state), id));
    }
}

async fn start_again(state: Arc<CoreState>, id: String) {
    if let Err(error) = state.servers.start_after_update(&id).await {
        tracing::warn!(server = %id, %error, "could not start the server after its update");
    }
}

/// Apply the version waiting for server `id`, when one waits and the server is stopped. Another
/// change to its content is waited for, so it never costs the version.
pub(super) async fn apply_pending(state: Arc<CoreState>, id: String) {
    // Read before the hold, so a stop with nothing waiting does not show as an install.
    let waits: sqlx::Result<bool> = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM follows WHERE server_id = ? AND pending)",
    )
    .bind(&id)
    .fetch_one(&state.db)
    .await;
    if matches!(waits, Ok(false)) {
        return;
    }
    let hold = loop {
        match state.servers.hold_for_core(&id) {
            Ok(hold) => break hold,
            Err(ServerError::Installing) => {
                state
                    .servers
                    .until(|servers| {
                        servers.phase(&id) != Some(Phase::Installing)
                    })
                    .await;
            }
            Err(_) => return,
        }
    };
    let taken: Option<String> = match sqlx::query_scalar(
        "UPDATE follows SET state = 'applying', pending = 0 \
         WHERE server_id = ? AND pending RETURNING shared_instance_id",
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await
    {
        Ok(taken) => taken,
        Err(error) => {
            tracing::warn!(server = %id, %error, "could not read the version waiting for the server");
            return;
        }
    };
    let Some(share_id) = taken else {
        return;
    };
    state.servers.list_changed();
    // Read here too: an install that fails keeps the server off, also when it only could not reach
    // the backend.
    let read = engine::instance::followed_shared_instance_version(
        &state.engine,
        &id,
        &share_id,
    )
    .await;
    if let Err(error) = read {
        let gone = matches!(
            engine::error_code(&error),
            "shared_instance_deleted" | "shared_instance_access_revoked"
        );
        if gone {
            // No later stop would read it either.
            failed(&state, &id, &format!("{error:#}")).await;
            drop(hold);
            start_again(state, id).await;
            return;
        }
        tracing::warn!(server = %id, %error, "the server's new version waits for its next stop");
        let _ = sqlx::query(
            "UPDATE follows SET state = 'pending', pending = 1 WHERE server_id = ?",
        )
        .bind(&id)
        .execute(&state.db)
        .await;
        state.servers.list_changed();
        drop(hold);
        start_again(state, id).await;
        return;
    }
    if let Err(error) = apply(&state, hold, share_id).await {
        failed(&state, &id, &error.description).await;
        // No file changed yet, so it goes on with the version it has.
        start_again(state, id).await;
    }
}

/// Apply the latest version of `share_id` to the held server in the background, after letting go
/// of the share it had: its own, or the one it followed before.
async fn apply(
    state: &Arc<CoreState>,
    hold: Hold,
    share_id: String,
) -> Result<(), ApiError> {
    let id = hold.id().to_owned();
    let had = engine::instance::get(&state.engine, &id)
        .await
        .map_err(api_error)?
        .ok_or_else(|| ServerError::NotFound(id.clone()))?
        .shared_instance;
    match had {
        Some(own) if own.role == SharedInstanceRole::Owner => {
            engine::instance::unpublish_shared_instance(&state.engine, &id)
                .await
                .map_err(api_error)?;
        }
        Some(followed) if followed.id != share_id => {
            engine::instance::unlink_shared_instance(&state.engine, &id)
                .await
                .map_err(api_error)?;
            forget_players(state, &id, followed.id).await?;
        }
        _ => {}
    }
    let execution_id =
        engine::install::apply_followed_share(&state.engine, &id, &share_id)
            .await
            .map_err(api_error)?;
    tokio::spawn(finish(Arc::clone(state), id, Some(hold), execution_id));
    Ok(())
}

/// Follows an update's install to its end and shows how it went. One that failed lets go of the
/// server and is followed again once it is retried or cancelled. Starts the server again after if
/// it was stopped for this.
async fn finish(
    state: Arc<CoreState>,
    id: String,
    mut hold: Option<Hold>,
    execution_id: String,
) {
    loop {
        let settled =
            engine::install::settled(&state.engine, &execution_id).await;
        match &settled {
            Ok(()) => {
                let _ = sqlx::query(
                    "UPDATE follows SET state = NULL, error = NULL WHERE server_id = ?",
                )
                .bind(&id)
                .execute(&state.db)
                .await;
                state.servers.list_changed();
            }
            Err(error) => failed(&state, &id, &error.to_string()).await,
        }
        if let Some(hold) = hold.take() {
            finish_job(Arc::clone(&state), hold).await;
        }
        let Err(Unfinished::Failed(_)) = settled else {
            break;
        };
        engine::install::resumed(&state.engine, &execution_id).await;
        applying(&state, &id).await;
    }
    start_again(state, id).await;
}

async fn applying(state: &CoreState, id: &str) {
    let _ = sqlx::query(
        "UPDATE follows SET state = 'applying', error = NULL WHERE server_id = ?",
    )
    .bind(id)
    .execute(&state.db)
    .await;
    state.servers.list_changed();
}

async fn failed(state: &CoreState, id: &str, error: &str) {
    tracing::warn!(server = %id, error, "the server could not take its instance's version");
    let _ = sqlx::query(
        "UPDATE follows SET state = 'failed', error = ? WHERE server_id = ?",
    )
    .bind(error)
    .bind(id)
    .execute(&state.db)
    .await;
    state.servers.list_changed();
}

/// The App instance server `id` follows, with `attachment`, its instance's share: shown while it
/// follows the share, and while a version pushed to it waits, applies or failed.
pub(super) async fn linked(
    state: &CoreState,
    id: &str,
    attachment: Option<&SharedInstanceAttachment>,
) -> Result<Option<LinkedInstance>, ApiError> {
    let row: Option<(String, String, String, Option<String>, Option<String>)> =
        sqlx::query_as(
            "SELECT instance_id, instance_name, shared_instance_id, state, error \
             FROM follows WHERE server_id = ?",
        )
        .bind(id)
        .fetch_optional(&state.db)
        .await
        .map_err(internal)?;
    let Some((instance_id, name, share, update, error)) = row else {
        return Ok(None);
    };
    let version = attachment
        .filter(|attachment| {
            attachment.role.is_member() && attachment.id == share
        })
        .and_then(|attachment| attachment.applied_version);
    let state = match update.as_deref() {
        None if version.is_none() => return Ok(None),
        None => LinkedPackState::UpToDate,
        Some("pending") => LinkedPackState::Pending,
        Some("applying") => LinkedPackState::Applying,
        Some(_) => LinkedPackState::Failed,
    };
    Ok(Some(LinkedInstance {
        id: instance_id,
        name,
        state,
        error,
        shared_instance_id: Some(share),
        version: version.map(i64::from),
    }))
}
