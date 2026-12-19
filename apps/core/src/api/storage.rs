//! Storage for the shared file pool (see `crate::storage`). Its settings are the Core's
//! (`SetServerSettings`); `/store/...`, every method, is forwarded to the store unchanged. Pool
//! tickets, not sessions, decide who may use it, and the store checks them itself.

use std::net::IpAddr;

use axum::{extract::Request, response::Response};
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::{Core, CoreState, died, unary};
use crate::{
    CoreRpcs,
    access::Peer,
    core_rpcs::{GetStorage, GetStorageError},
};

rsfx::import!({ StorageStatus } from "@amberite/contracts/core");

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    unary!(builder, core, [get_storage])
}

impl Core {
    async fn get_storage(
        &self,
        _: GetStorage,
        call: RpcContext,
    ) -> Result<StorageStatus, Failure<GetStorageError>> {
        self.owner(&call).await?;
        self.storage.status().await.map_err(died)
    }
}

/// `/store/...`. The local socket has no peer and counts as this machine.
pub async fn forward(state: &CoreState, request: Request) -> Response {
    let caller = request
        .extensions()
        .get::<Peer>()
        .map_or(IpAddr::from([127, 0, 0, 1]), |Peer(ip)| *ip);
    state.storage.forward(request, caller).await
}
