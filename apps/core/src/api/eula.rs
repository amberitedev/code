//! The Minecraft EULA, accepted once by the owner for every server on this Core. No server
//! starts before that. Owner only.

use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};
use sqlx::SqlitePool;

use super::{Core, die, unary};
use crate::{
    CoreRpcs,
    access::{activity, now},
    core_rpcs::{AcceptEula, AcceptEulaError, GetEula, GetEulaError},
};

rsfx::import!({ Action, Eula } from "@amberite/contracts/core");

/// Where the EULA is, to show before accepting it.
pub const URL: &str = "https://aka.ms/MinecraftEULA";

/// When the owner accepted the EULA, if they did.
pub async fn accepted_at(db: &SqlitePool) -> sqlx::Result<Option<i64>> {
    Ok(
        sqlx::query_scalar("SELECT eula_accepted_at FROM core WHERE id = 1")
            .fetch_optional(db)
            .await?
            .flatten(),
    )
}

/// Accept the EULA, keeping the first acceptance's time.
pub async fn accept(db: &SqlitePool) -> sqlx::Result<()> {
    crate::db::core_id(db).await?;
    sqlx::query(
        "UPDATE core SET eula_accepted_at = coalesce(eula_accepted_at, ?) WHERE id = 1",
    )
    .bind(now())
    .execute(db)
    .await?;
    Ok(())
}

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    unary!(builder, core, [get_eula, accept_eula])
}

impl Core {
    async fn get_eula(
        &self,
        _: GetEula,
        call: RpcContext,
    ) -> Result<Eula, Failure<GetEulaError>> {
        self.owner(&call).await?;
        self.eula().await
    }

    async fn accept_eula(
        &self,
        _: AcceptEula,
        call: RpcContext,
    ) -> Result<Eula, Failure<AcceptEulaError>> {
        let caller = self.owner(&call).await?;
        let before = accepted_at(&self.db).await.map_err(die)?;
        accept(&self.db).await.map_err(die)?;
        if before.is_none() {
            activity::log(&self.db, &caller, None, Action::EulaAccepted {})
                .await;
            self.servers.list_changed();
        }
        self.eula().await
    }

    async fn eula<E>(&self) -> Result<Eula, Failure<E>> {
        Ok(Eula {
            url: URL.into(),
            accepted_at: accepted_at(&self.db)
                .await
                .map_err(die)?
                .map(|at| crate::access::at(at).into()),
        })
    }
}
