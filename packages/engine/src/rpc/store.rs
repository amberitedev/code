use rsfx::import;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::engine_rpcs::{
    CleanStore, CleanStoreError, CleanStoreSuccess, GetStoreUsage,
    GetStoreUsageError, SetStoreCacheLimit, SetStoreCacheLimitError,
};
use super::{EngineRpcs, Handlers, defect, unary};
use crate::settings;

import!({ StoreUsage } from "@amberite/contracts/engine");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    unary!(
        builder,
        rpc,
        [get_store_usage, clean_store, set_store_cache_limit]
    )
}

impl Handlers {
    async fn get_store_usage(
        &self,
        _: GetStoreUsage,
        call: RpcContext,
    ) -> Result<StoreUsage, Failure<GetStoreUsageError>> {
        self.on_host(&call).await?;
        let usage =
            settings::store_usage(&self.engine).await.map_err(defect)?;
        Ok(StoreUsage {
            unique_bytes: usage.unique_bytes,
            shared_bytes: usage.shared_bytes,
            unused_cache_bytes: usage.unused_cache_bytes,
            estimated_saved_bytes: usage.estimated_saved_bytes,
            private_copy_bytes: usage.private_copy_bytes,
            object_count: usage.object_count as u64,
            damaged_objects: usage.damaged_objects as u64,
            cache_limit_bytes: usage.cache_limit_bytes,
        })
    }

    async fn clean_store(
        &self,
        _: CleanStore,
        call: RpcContext,
    ) -> Result<CleanStoreSuccess, Failure<CleanStoreError>> {
        self.on_host(&call).await?;
        settings::store_cleanup(&self.engine)
            .await
            .map(CleanStoreSuccess)
            .map_err(defect)
    }

    async fn set_store_cache_limit(
        &self,
        SetStoreCacheLimit { bytes }: SetStoreCacheLimit,
        call: RpcContext,
    ) -> Result<(), Failure<SetStoreCacheLimitError>> {
        self.on_host(&call).await?;
        settings::store_set_cache_limit(&self.engine, bytes)
            .await
            .map_err(defect)
    }
}
