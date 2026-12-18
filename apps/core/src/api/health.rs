//! `CheckHealth`: whether Core is up, which Core it is, and the protocol it speaks. The App asks
//! it to pick between a Core's local and internet address and to check the protocol, and Core
//! asks it of itself on start: the first answer writes the health marker that ends an update's
//! trial (see `update::launcher`).

use contracts::PROTOCOL_VERSION;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::{Core, die, unary};
use crate::{CoreRpcs, core_rpcs::CheckHealth, db};

rsfx::import!({ Health } from "@amberite/contracts/core");

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    unary!(builder, core, [check_health])
}

impl Core {
    async fn check_health(
        &self,
        _: CheckHealth,
        _: RpcContext,
    ) -> Result<Health, Failure<rsfx::Never>> {
        let core_id = db::core_id(&self.db).await.map_err(die)?;
        self.update.answered();
        Ok(Health {
            protocol: PROTOCOL_VERSION,
            version: env!("CARGO_PKG_VERSION").into(),
            core_id,
        })
    }
}
