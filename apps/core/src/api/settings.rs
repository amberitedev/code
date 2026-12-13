//! The Core's settings over the connection. Owner only; choosing what Core installs next needs a
//! fresh ticket, as `PATCH /update` does.

use std::sync::Arc;

use contracts::{ErrorCode, core::TICKET_HEADER};
use engine::access::Access;
use futures::{StreamExt, stream};
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::CoreState;
use crate::{
    access::{Caller, fresh_ticket},
    settings,
};

rsfx::import!({ FreshTicketNeeded } from "@amberite/contracts/settings");
rsfx::import!({ EngineError, Forbidden, SessionEnded } from "@amberite/contracts/engine");

use crate::{
    CoreRpcs,
    core_rpcs::{GetServerSettings, SetServerSettings, WatchServerSettings},
};

pub fn handlers(
    builder: RpcServerBuilder<CoreRpcs>,
    state: &Arc<CoreState>,
) -> RpcServerBuilder<CoreRpcs> {
    let (get, set, watch) = (state.clone(), state.clone(), state.clone());
    builder
        .handle(move |_: GetServerSettings, call| {
            let state = get.clone();
            async move {
                owner(&state, &call).await?;
                settings::get(state.engine.pool()).await.map_err(die)
            }
        })
        .handle(move |SetServerSettings { settings }, call| {
            let state = set.clone();
            async move {
                let caller = owner(&state, &call).await?;
                let sql = state.engine.pool();
                let current = settings::get(sql).await.map_err(die)?;
                let dangerous = (settings.auto_update && !current.auto_update)
                    || settings.update_channel != current.update_channel;
                if dangerous {
                    let ticket = call.headers().get(TICKET_HEADER);
                    fresh_ticket(&state, &caller, ticket).await.map_err(
                        |error| match error.error {
                            ErrorCode::InternalError => die(error.description),
                            _ => Failure::Fail(FreshTicketNeeded {}.into()),
                        },
                    )?;
                }
                settings::set(sql, &settings).await.map_err(die)
            }
        })
        .handle_stream(move |_: WatchServerSettings, call| {
            let state = watch.clone();
            stream::once(async move {
                owner(&state, &call).await?;
                Ok(settings::watch(state.engine.pool())
                    .map(|item| item.map_err(die)))
            })
            .flat_map(|watched| match watched {
                Ok(watched) => watched.left_stream(),
                Err(failure) => {
                    stream::once(async { Err(failure) }).right_stream()
                }
            })
        })
}

/// The caller, if it is the owner. A session that ended or someone else is refused.
async fn owner<E>(
    state: &CoreState,
    call: &RpcContext,
) -> Result<Caller, Failure<E>>
where
    E: From<SessionEnded> + From<Forbidden>,
{
    let refused = |error: EngineError| match error {
        EngineError::SessionEnded(error) => Failure::Fail(error.into()),
        EngineError::Forbidden(error) => Failure::Fail(error.into()),
        error => die(format!("{error:?}")),
    };
    let caller = state.access.caller(call).await.map_err(refused)?;
    Access::require(&*state.access, &caller, None)
        .await
        .map_err(refused)?;
    Ok(caller)
}

/// Reading or writing core.db failed: a bug, not an answer.
fn die<E>(error: impl std::fmt::Display) -> Failure<E> {
    Failure::die(format!("{error:#}"))
}
