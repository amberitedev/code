//! Sessions: one per device per Core, made from a ticket the backend issues (`SignIn`). The token
//! is the bearer of every other call. Core stores only its hash.

use contracts::{ApiError, ErrorCode};
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::{Core, die, died, fail, unary};
use crate::{
    CoreRpcs,
    access::{Caller, Peer, activity, now, sessions},
    core_rpcs::{ListSessions, RevokeSession, SignIn, SignOut},
};

rsfx::import!({ NotFound } from "@amberite/contracts/engine");
rsfx::import!({
    Action, CoreSession, SignInRefused, SignedIn, TicketProblem, TooManySignIns
} from "@amberite/contracts/core");

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    unary!(
        builder,
        core,
        [sign_in, list_sessions, sign_out, revoke_session]
    )
}

impl Core {
    async fn sign_in(
        &self,
        SignIn {
            ticket,
            device_name,
        }: SignIn,
        call: RpcContext,
    ) -> Result<SignedIn, Failure<crate::core_rpcs::SignInError>> {
        if let Some(Peer(address)) = call.client().get::<Peer>()
            && !self.access.allow_sign_in(*address)
        {
            return Err(fail(TooManySignIns {}));
        }
        sessions::sign_in(
            &self.db,
            &self.access.keys,
            &ticket,
            &device_name,
            now(),
        )
        .await
        .map_err(refused_ticket)
    }

    async fn list_sessions(
        &self,
        _: ListSessions,
        call: RpcContext,
    ) -> Result<Vec<CoreSession>, Failure<crate::core_rpcs::ListSessionsError>>
    {
        let caller = self.owner(&call).await?;
        let current = match &caller {
            Caller::Session { id, .. } => Some(id.as_str()),
            Caller::Local => None,
        };
        sessions::list(&self.db, current, now()).await.map_err(die)
    }

    async fn sign_out(
        &self,
        _: SignOut,
        call: RpcContext,
    ) -> Result<(), Failure<crate::core_rpcs::SignOutError>> {
        let caller = self.owner(&call).await?;
        // The local CLI has no session to end.
        if let Caller::Session { id, .. } = &caller {
            self.end_session(&caller, id).await.map_err(died)?;
        }
        Ok(())
    }

    async fn revoke_session(
        &self,
        RevokeSession { session_id }: RevokeSession,
        call: RpcContext,
    ) -> Result<(), Failure<crate::core_rpcs::RevokeSessionError>> {
        let caller = self.dangerous(&call).await?;
        if sessions::get(&self.db, &session_id, None)
            .await
            .map_err(die)?
            .is_none()
        {
            return Err(fail(NotFound {
                message: "There is no such session.".into(),
            }));
        }
        self.end_session(&caller, &session_id).await.map_err(died)
    }

    async fn end_session(
        &self,
        caller: &Caller,
        id: &str,
    ) -> Result<(), ApiError> {
        if let Some(user) = sessions::revoke(&self.db, id)
            .await
            .map_err(super::internal)?
        {
            self.access.changed(&user);
            activity::log(
                &self.db,
                caller,
                None,
                Action::SessionRevoked {
                    session_id: id.into(),
                },
            )
            .await;
        }
        Ok(())
    }
}

/// Why `sessions::sign_in` would not take a ticket.
fn refused_ticket<E: From<SignInRefused>>(error: ApiError) -> Failure<E> {
    let problem = match error.error {
        ErrorCode::TicketReused => TicketProblem::Reused,
        ErrorCode::TicketWrongCore => TicketProblem::WrongCore,
        ErrorCode::TicketExpired => TicketProblem::Expired,
        ErrorCode::ClockWrong => TicketProblem::ClockWrong,
        ErrorCode::TicketInvalid | ErrorCode::Forbidden => {
            TicketProblem::Invalid
        }
        _ => return died(error),
    };
    fail(SignInRefused { problem })
}
