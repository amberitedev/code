use std::time::Duration;

use copal_install::loaders::loader_manifest_metadata;
pub use copal_install::meta::fabriclike::Manifest;
use copal_install::meta::minecraft::CURRENT_FORMAT_VERSION;
pub use copal_install::meta::minecraft::Catalog as VersionManifest;
use reqwest::Method;
use rsfx::Never;
use rsfx::persistence::{Persistable, Persistence, PrimaryKey};
use serde::de::DeserializeOwned;

use crate::ErrorKind;
use crate::saved::{Dated, Freshness, Saved};
use crate::state::Sessions;
use crate::util::fetch::{FetchSemaphore, fetch_json};

const FRESH_FOR: Duration = Duration::from_secs(30 * 60);

/// Which versions of Minecraft and of each mod loader there are. Never deleted, because a game
/// needs them to start offline.
pub(crate) struct GameVersions {
    minecraft: Saved<MinecraftVersions, VersionManifest>,
    loaders: Saved<LoaderVersions, Manifest>,
}

impl GameVersions {
    pub fn new(
        persistence: &Persistence,
        semaphore: FetchSemaphore,
        sessions: Sessions,
    ) -> Self {
        Self {
            minecraft: list(
                persistence,
                "minecraft_versions",
                semaphore.clone(),
                sessions.clone(),
            ),
            loaders: list(persistence, "loader_versions", semaphore, sessions),
        }
    }

    #[cfg(any(test, feature = "testing"))]
    pub async fn save_minecraft(&self, versions: VersionManifest) {
        self.minecraft.save(MinecraftVersions, versions).await;
    }

    /// Saves them for an engine that opens `db` after this. One that is open already asks for the
    /// real ones in the background, and would put those over them.
    #[cfg(test)]
    pub async fn save_minecraft_in(
        db: &rsfx::sql_sqlite::SqliteClient,
        versions: VersionManifest,
    ) {
        Self::in_db(db).await.save_minecraft(versions).await;
    }

    /// [`Self::save_minecraft_in`] for a mod loader.
    #[cfg(test)]
    pub async fn save_loader_in(
        db: &rsfx::sql_sqlite::SqliteClient,
        loader: &str,
        versions: Manifest,
    ) {
        let key = LoaderVersions {
            loader: loader.to_owned(),
        };
        Self::in_db(db).await.loaders.save(key, versions).await;
    }

    #[cfg(test)]
    async fn in_db(db: &rsfx::sql_sqlite::SqliteClient) -> Self {
        let store = rsfx::persistence::BackingPersistence::sql(db.clone());
        Self::new(
            &Persistence::new(store.await.unwrap()),
            FetchSemaphore(std::sync::Arc::new(tokio::sync::Semaphore::new(1))),
            Sessions::new(None),
        )
    }

    pub async fn minecraft(
        &self,
        freshness: Freshness,
    ) -> crate::Result<VersionManifest> {
        let found = self.minecraft.get(vec![MinecraftVersions], freshness);
        found.await?.into_iter().next().flatten().ok_or_else(|| {
            ErrorKind::NoValueFor("minecraft versions".to_string()).into()
        })
    }

    pub async fn loader(
        &self,
        loader: &str,
        freshness: Freshness,
    ) -> crate::Result<Manifest> {
        let key = LoaderVersions {
            loader: loader.to_string(),
        };
        let found = self.loaders.get(vec![key], freshness).await?;
        found.into_iter().next().flatten().ok_or_else(|| {
            ErrorKind::NoValueFor(format!("{loader} loader versions")).into()
        })
    }

    /// Forgets them all, so they are downloaded again.
    pub async fn clear(&self) -> crate::Result<()> {
        self.minecraft.clear().await?;
        self.loaders.clear().await
    }
}

/// A list on launcher-meta, at its `path`.
trait List: PrimaryKey {
    fn path(&self) -> String;
}

#[derive(Clone)]
struct MinecraftVersions;

impl PrimaryKey for MinecraftVersions {
    fn primary_key(&self) -> String {
        format!("v{CURRENT_FORMAT_VERSION}")
    }
}

impl Persistable for MinecraftVersions {
    type Success = Dated<VersionManifest>;
    type Error = Never;
}

impl List for MinecraftVersions {
    fn path(&self) -> String {
        format!("minecraft/v{CURRENT_FORMAT_VERSION}/manifest.json")
    }
}

#[derive(Clone)]
struct LoaderVersions {
    loader: String,
}

impl PrimaryKey for LoaderVersions {
    fn primary_key(&self) -> String {
        loader_manifest_metadata(&self.loader).cache_key
    }
}

impl Persistable for LoaderVersions {
    type Success = Dated<Manifest>;
    type Error = Never;
}

impl List for LoaderVersions {
    fn path(&self) -> String {
        loader_manifest_metadata(&self.loader).path
    }
}

fn list<K, T>(
    persistence: &Persistence,
    store_id: &str,
    semaphore: FetchSemaphore,
    sessions: Sessions,
) -> Saved<K, T>
where
    K: List
        + Persistable<Success = Dated<T>, Error = Never>
        + Clone
        + Send
        + Sync
        + 'static,
    T: Clone + serde::Serialize + DeserializeOwned + Send + Sync + 'static,
{
    Saved::new(
        persistence,
        store_id,
        FRESH_FOR,
        |_| None,
        move |lists| {
            let (semaphore, sessions) = (semaphore.clone(), sessions.clone());
            async move {
                futures::future::try_join_all(lists.iter().map(
                    async |list: &K| {
                        let url = format!(
                            "{}{}",
                            env!("MODRINTH_LAUNCHER_META_URL"),
                            list.path()
                        );
                        fetch_json(
                            Method::GET,
                            &url,
                            None,
                            None,
                            None,
                            &semaphore,
                            &sessions,
                        )
                        .await
                    },
                ))
                .await
            }
        },
    )
}
