use rsfx::rpc::RpcServerBuilder;

use super::{EngineRpcs, Handlers};

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    _rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    builder
}
