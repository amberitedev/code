//! The store behind the page's `TauriKeyValueStore`: Effect's `KeyValueStore.layerSql` on app.db,
//! so what the page saves outlives the window and a restart.

use futures::future::BoxFuture;
use rsfx::persistence::key_value_store::{Backing, Result, Value};
use rsfx::persistence::{KeyValueStore, KeyValueStoreError};
use tokio::sync::OnceCell;

use crate::engine_handle::EngineHandle;

/// app.db opens once the engine starts, after the plugin is built, so each call waits for it.
pub fn app_db(startup: EngineHandle) -> KeyValueStore {
    KeyValueStore::make(AppDb {
        startup,
        store: OnceCell::new(),
    })
}

struct AppDb {
    startup: EngineHandle,
    store: OnceCell<KeyValueStore>,
}

impl AppDb {
    async fn store(&self, method: &'static str) -> Result<&KeyValueStore> {
        self.store
            .get_or_try_init(async || {
                let desktop = self.startup.ready().await.map_err(|error| {
                    KeyValueStoreError::new(method, None, error.description)
                })?;
                KeyValueStore::sql(desktop.engine().pool().clone(), None)
                    .await
                    .map_err(|error| {
                        KeyValueStoreError::new(
                            method,
                            None,
                            "Opening the store failed",
                        )
                        .with_cause(error)
                    })
            })
            .await
    }
}

impl Backing for AppDb {
    fn get<'a>(
        &'a self,
        key: &'a str,
    ) -> BoxFuture<'a, Result<Option<String>>> {
        Box::pin(async move { self.store("get").await?.get(key).await })
    }

    fn get_uint8_array<'a>(
        &'a self,
        key: &'a str,
    ) -> BoxFuture<'a, Result<Option<Vec<u8>>>> {
        Box::pin(async move {
            self.store("getUint8Array")
                .await?
                .get_uint8_array(key)
                .await
        })
    }

    fn set<'a>(
        &'a self,
        key: &'a str,
        value: Value,
    ) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move { self.store("set").await?.set(key, value).await })
    }

    fn remove<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move { self.store("remove").await?.remove(key).await })
    }

    fn clear(&self) -> BoxFuture<'_, Result<()>> {
        Box::pin(async move { self.store("clear").await?.clear().await })
    }

    fn size(&self) -> BoxFuture<'_, Result<usize>> {
        Box::pin(async move { self.store("size").await?.size().await })
    }

    fn keys(&self) -> BoxFuture<'_, Result<Vec<String>>> {
        Box::pin(async move { self.store("keys").await?.keys().await })
    }

    fn clear_prefix<'a>(
        &'a self,
        prefix: &'a str,
    ) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            self.store("clearPrefix").await?.clear_prefix(prefix).await
        })
    }
}
