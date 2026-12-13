use rsfx::import;
use rsfx::rpc::{RpcContext, RpcServerBuilder};

use super::engine_rpcs::GetLoaderManifest;
use super::shared::modrinth;
use super::{EngineError, EngineRpcs, Handlers, failed, unary};
use crate::metadata;

import!({ Manifest } from "@amberite/contracts/engine");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    unary!(builder, rpc, [get_loader_manifest])
}

impl Handlers {
    async fn get_loader_manifest(
        &self,
        GetLoaderManifest { loader }: GetLoaderManifest,
        call: RpcContext,
    ) -> Result<Manifest, EngineError> {
        self.host(&call).await?;
        let manifest = metadata::get_loader_versions(&self.engine, &loader)
            .await
            .map_err(failed)?;
        Ok(modrinth(&manifest))
    }
}
