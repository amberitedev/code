//! The engine's install facts: which file each hash is, which Modrinth version each file is,
//! what a modpack version holds, and the launcher metadata an offline launch needs. Modrinth's
//! own data lives in [`Modrinth`](crate::modrinth::Modrinth)'s store instead.
use crate::ErrorKind;
use crate::state::{
    EmbeddedContentMetadata, ModLoader, ProjectType, Sessions,
    SharedInstanceRole,
};
use crate::util::fetch::{FetchSemaphore, fetch_json};
use anyhow::{Context, bail};
use chrono::Utc;
use dashmap::DashSet;
use reqwest::Method;
use rsfx::sql_sqlite::SqliteClient;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::fmt::Display;
use std::hash::Hash;
use std::path::Path;

const DEFAULT_ID: &str = "0";

const EXPIRED_CACHE_RETENTION_SECS: i64 = 7 * 24 * 60 * 60;

#[derive(Serialize, Deserialize, Copy, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CacheValueType {
    File,
    LoaderManifest,
    MinecraftManifest,
    FileHash,
    ModpackFiles,
    EmbeddedContentMetadata,
    /// Shared instances the user can access, for showing uninstalled ones in the library
    SharedInstanceLibrary,
}

impl CacheValueType {
    pub fn as_str(&self) -> &'static str {
        match self {
            CacheValueType::File => "file",
            CacheValueType::LoaderManifest => "loader_manifest",
            CacheValueType::MinecraftManifest => "minecraft_manifest",
            CacheValueType::FileHash => "file_hash",
            CacheValueType::ModpackFiles => "modpack_files",
            CacheValueType::EmbeddedContentMetadata => {
                "embedded_content_metadata"
            }
            CacheValueType::SharedInstanceLibrary => "shared_instance_library",
        }
    }

    pub fn from_string(val: &str) -> CacheValueType {
        match val {
            "loader_manifest" => CacheValueType::LoaderManifest,
            "minecraft_manifest" => CacheValueType::MinecraftManifest,
            "file_hash" => CacheValueType::FileHash,
            "modpack_files" => CacheValueType::ModpackFiles,
            "embedded_content_metadata" => {
                CacheValueType::EmbeddedContentMetadata
            }
            "shared_instance_library" => CacheValueType::SharedInstanceLibrary,
            _ => CacheValueType::File,
        }
    }

    /// Returns the expiry time for entries of this type of cache item, in seconds.
    pub fn expiry(&self) -> i64 {
        match self {
            CacheValueType::File => 30 * 24 * 60 * 60, // 30 days
            CacheValueType::FileHash => 30 * 24 * 60 * 60, // 30 days
            // ModpackFiles never expire - version_id is immutable so hashes never change
            CacheValueType::ModpackFiles
            | CacheValueType::EmbeddedContentMetadata
            | CacheValueType::SharedInstanceLibrary => {
                100 * 365 * 24 * 60 * 60 // 100 years (effectively never)
            }
            _ => 30 * 60, // 30 minutes
        }
    }

    pub fn get_empty_entry(self, key: String) -> CachedEntry {
        CachedEntry {
            id: key,
            alias: None,
            expires: Utc::now().timestamp() + self.expiry(),
            type_: self,
            data: None,
        }
    }

    pub fn case_sensitive_alias(&self) -> Option<bool> {
        match self {
            CacheValueType::FileHash => Some(true),
            _ => None,
        }
    }
}

/// Cached modpack file hashes for filtering content
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CachedModpackFiles {
    pub version_id: String,
    pub file_hashes: Vec<String>,
    #[serde(default)]
    pub project_ids: Vec<String>,
    #[serde(default)]
    pub paths: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CachedSharedInstanceLibrary {
    pub user_id: String,
    pub instances: Vec<CachedSharedInstanceSummary>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct CachedSharedInstanceSummary {
    pub shared_instance_id: String,
    pub role: SharedInstanceRole,
    pub manager_id: Option<String>,
    pub name: String,
    pub icon_url: Option<String>,
    pub game_version: String,
    pub loader: ModLoader,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CachedEmbeddedContentMetadata {
    pub cache_key: String,
    pub hash: String,
    pub metadata: Option<EmbeddedContentMetadata>,
}

// De/serialization strategy:
// - on serialize:
//   - in the `cache` table, save the `data_type` (variant of this value) alongside
//     the data
//   - data column contains the serialized form of the INNER value (i.e. for a
//     `CacheValue::File`, we serialize it as a `CachedFile`, NOT as a `CacheValue`)
//   - this way, we do not tag the data using serde in any way
// - on deserialize:
//   - use the `data_type` to figure out what type of value to deser as
//   - then wrap that in a `CacheValue`
//
// do NOT use `#[serde(untagged)]` here, since then a value of one variant can be
// deser'd as a value of another variant, if it comes before it in the enum
// definition list.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[allow(clippy::large_enum_variant)]
pub enum CacheValue {
    File(CachedFile),
    LoaderManifest(CachedLoaderManifest),
    MinecraftManifest(minecraft_meta_manifest::minecraft::Catalog),
    FileHash(CachedFileHash),
    ModpackFiles(CachedModpackFiles),
    EmbeddedContentMetadata(CachedEmbeddedContentMetadata),
    SharedInstanceLibrary(CachedSharedInstanceLibrary),
}

pub use contracts::ReleaseChannel;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CachedFileHash {
    pub path: String,
    pub size: u64,
    #[serde(default)]
    pub modified_at_ns: u64,
    pub hash: String,
    pub project_type: Option<ProjectType>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub version_id: Option<String>,
}

#[derive(Clone, Copy, Debug)]
pub struct KnownModrinthFile<'a> {
    pub project_id: &'a str,
    pub version_id: &'a str,
}

/// Returns the file's modification time as signed nanoseconds since the Unix
/// epoch, reinterpreted as `u64` so pre-1970 timestamps stay distinct from one
/// another and cast back to the correct negative `i64`.
pub(crate) fn file_modified_at_ns(
    metadata: &std::fs::Metadata,
) -> std::io::Result<u64> {
    let signed_ns = match metadata
        .modified()?
        .duration_since(std::time::UNIX_EPOCH)
    {
        Ok(since_epoch) => {
            i64::try_from(since_epoch.as_nanos()).unwrap_or(i64::MAX)
        }
        Err(before_epoch) => i64::try_from(before_epoch.duration().as_nanos())
            .map(|ns| -ns)
            .unwrap_or(i64::MIN),
    };

    Ok(signed_ns as u64)
}

pub(crate) fn file_hash_cache_key(
    size: u64,
    modified_at_ns: u64,
    path: &str,
) -> String {
    format!("v2-{size}-{modified_at_ns}-{path}")
}

fn file_hash_path_from_cache_key(key: &str) -> Option<&str> {
    let mut parts = key.splitn(4, '-');
    (parts.next()? == "v2").then_some(())?;
    parts.next()?.parse::<u64>().ok()?;
    parts.next()?.parse::<u64>().ok()?;
    let path = parts.next()?;
    (!path.is_empty()).then_some(path)
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CachedLoaderManifest {
    pub loader: String,
    pub manifest: minecraft_meta_manifest::fabriclike::Manifest,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CachedFile {
    pub hash: String,
    pub project_id: String,
    pub version_id: String,
}

impl CacheValue {
    pub fn get_entry(self) -> CachedEntry {
        CachedEntry {
            id: self.get_key(),
            alias: self.get_alias(),
            type_: self.get_type(),
            expires: Utc::now().timestamp() + self.get_type().expiry(),
            data: Some(self),
        }
    }

    pub fn get_type(&self) -> CacheValueType {
        match self {
            CacheValue::File(_) => CacheValueType::File,
            CacheValue::LoaderManifest(_) => CacheValueType::LoaderManifest,
            CacheValue::MinecraftManifest(_) => {
                CacheValueType::MinecraftManifest
            }
            CacheValue::FileHash(_) => CacheValueType::FileHash,
            CacheValue::ModpackFiles(_) => CacheValueType::ModpackFiles,
            CacheValue::EmbeddedContentMetadata(_) => {
                CacheValueType::EmbeddedContentMetadata
            }
            CacheValue::SharedInstanceLibrary(_) => {
                CacheValueType::SharedInstanceLibrary
            }
        }
    }

    fn get_key(&self) -> String {
        match self {
            CacheValue::File(file) => file.hash.clone(),
            CacheValue::LoaderManifest(loader) => loader.loader.clone(),
            CacheValue::MinecraftManifest(_) => DEFAULT_ID.to_string(),
            CacheValue::FileHash(hash) => file_hash_cache_key(
                hash.size,
                hash.modified_at_ns,
                hash.path.trim_end_matches(".disabled"),
            ),
            CacheValue::ModpackFiles(files) => files.version_id.clone(),
            CacheValue::EmbeddedContentMetadata(metadata) => {
                metadata.cache_key.clone()
            }
            CacheValue::SharedInstanceLibrary(library) => {
                library.user_id.clone()
            }
        }
    }

    fn get_alias(&self) -> Option<String> {
        match self {
            CacheValue::FileHash(_) => {
                Some(format!("{}.disabled", self.get_key()))
            }
            _ => None,
        }
    }

    fn to_json_value(&self) -> crate::Result<serde_json::Value> {
        let value = match self {
            CacheValue::File(file) => serde_json::to_value(file),
            CacheValue::LoaderManifest(loader) => serde_json::to_value(loader),
            CacheValue::MinecraftManifest(manifest) => {
                serde_json::to_value(manifest)
            }
            CacheValue::FileHash(hash) => serde_json::to_value(hash),
            CacheValue::ModpackFiles(files) => serde_json::to_value(files),
            CacheValue::EmbeddedContentMetadata(metadata) => {
                serde_json::to_value(metadata)
            }
            CacheValue::SharedInstanceLibrary(library) => {
                serde_json::to_value(library)
            }
        }
        .context("failed to serialize cache value")?;

        Ok(value)
    }
}

#[derive(
    Deserialize, Serialize, PartialEq, Eq, Debug, Copy, Clone, Default,
)]
#[serde(rename_all = "snake_case")]
pub enum CacheBehaviour {
    /// Serve expired data. If fetch fails / launcher is offline, errors are ignored
    /// and expired data is served
    #[default]
    StaleWhileRevalidateSkipOffline,
    // Serve expired data, revalidate in background
    StaleWhileRevalidate,
    // Must revalidate if data is expired
    MustRevalidate,
    // Ignore cache- always fetch updated data from origin
    Bypass,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedEntry {
    id: String,
    alias: Option<String>,
    #[serde(rename = "data_type")]
    pub type_: CacheValueType,
    data: Option<CacheValue>,
    pub expires: i64,
}

macro_rules! impl_cache_methods {
    ($(($variant:ident, $type:ty)),*) => {
        impl CachedEntry {
            $(
                paste::paste! {
                    #[tracing::instrument(skip(pool, fetch_semaphore, sessions))]
                    pub async fn [<get_ $variant:snake>](
                        id: &str,
                        cache_behaviour: Option<CacheBehaviour>,
                        pool: &SqliteClient,
                        fetch_semaphore: &FetchSemaphore,
                        sessions: &Sessions,
                    ) -> crate::Result<Option<$type>>
                    {
                        Ok(Self::[<get_ $variant:snake _many>](&[id], cache_behaviour, pool, fetch_semaphore, sessions).await?.into_iter().next())
                    }

                    #[tracing::instrument(skip(pool, fetch_semaphore, sessions))]
                    pub async fn [<get_ $variant:snake _many>](
                        ids: &[&str],
                        cache_behaviour: Option<CacheBehaviour>,
                        pool: &SqliteClient,
                        fetch_semaphore: &FetchSemaphore,
                        sessions: &Sessions,
                    ) -> crate::Result<Vec<$type>>
                    {
                        let entry =
                            CachedEntry::get_many(CacheValueType::$variant, ids, None, cache_behaviour, pool, fetch_semaphore, sessions).await?;

                        Ok(entry.into_iter().filter_map(|x| if let Some(CacheValue::$variant(value)) = x.data {
                            Some(value)
                        } else {
                            None
                        }).collect())
                    }

                    #[tracing::instrument(skip(pool))]
                    pub async fn [<get_cached_ $variant:snake _many>](
                        ids: &[&str],
                        pool: &SqliteClient,
                    ) -> crate::Result<Vec<$type>>
                    {
                        let entry =
                            CachedEntry::get_cached_many(CacheValueType::$variant, ids, pool).await?;

                        Ok(entry.into_iter().filter_map(|x| if let Some(CacheValue::$variant(value)) = x.data {
                            Some(value)
                        } else {
                            None
                        }).collect())
                    }
                }
            )*
        }
    }
}

macro_rules! impl_cache_method_singular {
    ($(($variant:ident, $type:ty)),*) => {
        impl CachedEntry {
            $(
                paste::paste! {
                    #[tracing::instrument(skip(pool, fetch_semaphore, sessions))]
                    pub async fn [<get_ $variant:snake>] (
                        cache_behaviour: Option<CacheBehaviour>,
                        pool: &SqliteClient,
                        fetch_semaphore: &FetchSemaphore,
                        sessions: &Sessions,
                    ) -> crate::Result<Option<$type>>
                    {
                        let entry =
                            CachedEntry::get(CacheValueType::$variant, DEFAULT_ID, cache_behaviour, pool, fetch_semaphore, sessions).await?;

                        if let Some(CacheValue::$variant(value)) = entry.map(|x| x.data).flatten() {
                            Ok(Some(value))
                        } else {
                            Ok(None)
                        }
                    }
                }
            )*
        }
    }
}

impl_cache_methods!(
    (File, CachedFile),
    (LoaderManifest, CachedLoaderManifest),
    (EmbeddedContentMetadata, CachedEmbeddedContentMetadata)
);

impl_cache_method_singular!((
    MinecraftManifest,
    minecraft_meta_manifest::minecraft::Catalog
));

impl CachedEntry {
    #[tracing::instrument(skip(pool, fetch_semaphore, sessions))]
    pub async fn get(
        type_: CacheValueType,
        key: &str,
        cache_behaviour: Option<CacheBehaviour>,
        pool: &SqliteClient,
        fetch_semaphore: &FetchSemaphore,
        sessions: &Sessions,
    ) -> crate::Result<Option<Self>> {
        Ok(Self::get_many(
            type_,
            &[key],
            None,
            cache_behaviour,
            pool,
            fetch_semaphore,
            sessions,
        )
        .await?
        .into_iter()
        .next())
    }

    /// Hash keys are paths relative to `instances_dir`.
    #[tracing::instrument(skip(pool, fetch_semaphore, sessions))]
    pub async fn get_file_hash_many(
        keys: &[&str],
        instances_dir: &Path,
        cache_behaviour: Option<CacheBehaviour>,
        pool: &SqliteClient,
        fetch_semaphore: &FetchSemaphore,
        sessions: &Sessions,
    ) -> crate::Result<Vec<CachedFileHash>> {
        let entries = Self::get_many(
            CacheValueType::FileHash,
            keys,
            Some(instances_dir),
            cache_behaviour,
            pool,
            fetch_semaphore,
            sessions,
        )
        .await?;
        Ok(entries
            .into_iter()
            .filter_map(|entry| match entry.data {
                Some(CacheValue::FileHash(hash)) => Some(hash),
                _ => None,
            })
            .collect())
    }

    /// `instances_dir` is needed only for `FileHash`.
    #[tracing::instrument(skip(pool, fetch_semaphore, sessions))]
    pub async fn get_many(
        type_: CacheValueType,
        keys: &[&str],
        instances_dir: Option<&Path>,
        cache_behaviour: Option<CacheBehaviour>,
        pool: &SqliteClient,
        fetch_semaphore: &FetchSemaphore,
        sessions: &Sessions,
    ) -> crate::Result<Vec<Self>> {
        Self::get_many_inner(
            type_,
            keys,
            cache_behaviour,
            pool,
            Some((instances_dir, fetch_semaphore, sessions)),
        )
        .await
    }

    #[tracing::instrument(skip(pool))]
    pub async fn get_cached_many(
        type_: CacheValueType,
        keys: &[&str],
        pool: &SqliteClient,
    ) -> crate::Result<Vec<Self>> {
        Self::get_many_inner(type_, keys, None, pool, None).await
    }

    /// Without `fetch`, answers only from what is cached.
    async fn get_many_inner(
        type_: CacheValueType,
        keys: &[&str],
        cache_behaviour: Option<CacheBehaviour>,
        pool: &SqliteClient,
        fetch: Option<(Option<&Path>, &FetchSemaphore, &Sessions)>,
    ) -> crate::Result<Vec<Self>> {
        if keys.is_empty() {
            return Ok(Vec::new());
        }

        let cache_behaviour = cache_behaviour.unwrap_or_default();

        let remaining_keys = DashSet::new();
        for key in keys {
            remaining_keys.insert(*key);
        }

        let mut return_vals = Vec::new();
        let expired_keys = DashSet::new();

        if cache_behaviour != CacheBehaviour::Bypass {
            let type_str = type_.as_str();
            let serialized_keys = serde_json::to_string(&keys)?;
            let alias_keys = if type_.case_sensitive_alias().unwrap_or(true) {
                serialized_keys.clone()
            } else {
                serde_json::to_string(
                    &keys.iter().map(|x| x.to_lowercase()).collect::<Vec<_>>(),
                )?
            };

            // unsupported type NULL of column #3 ("data"), so cannot be compile time type checked
            // https://github.com/launchbadge/sqlx/issues/1979
            let query = sqlx::query!(
                r#"
                SELECT id, data_type, json(data) as "data?: serde_json::Value", alias, expires
                FROM cache
                WHERE rowid IN (
                    SELECT rowid FROM cache
                    WHERE data_type = $1 AND id IN (SELECT value FROM json_each($2))
                    UNION
                    SELECT rowid FROM cache
                    WHERE data_type = $1 AND alias IN (SELECT value FROM json_each($3))
                )
                "#,
                type_str,
                serialized_keys,
                alias_keys
            )
            .fetch_all(pool)
            .await?;

            let now = Utc::now().timestamp();
            for row in query {
                let parsed_data = if let Some(data) = row.data {
                    Some(Self::deserialize_cache_value(type_, data, &row.id)?)
                } else {
                    None
                };

                if row.expires <= now {
                    if cache_behaviour == CacheBehaviour::MustRevalidate {
                        continue;
                    } else {
                        expired_keys.insert(row.id.clone());
                    }
                }

                let row_id = row.id.clone();
                let row_alias = row.alias.clone();
                let remove_matching_key = |x: &&str| {
                    x != &&*row_id
                        && !row_alias.as_ref().is_some_and(|y| {
                            if type_.case_sensitive_alias().unwrap_or(true) {
                                x == y
                            } else {
                                y.to_lowercase() == x.to_lowercase()
                            }
                        })
                };

                if let Some(data) = parsed_data {
                    if data.get_type() != type_ {
                        bail!(
                            "cache type mismatch for id {} (expected {:?}, got {:?})",
                            row.id,
                            type_,
                            data.get_type()
                        );
                    }

                    remaining_keys.retain(remove_matching_key);

                    return_vals.push(Self {
                        id: row.id,
                        alias: row.alias,
                        type_: CacheValueType::from_string(&row.data_type),
                        data: Some(data),
                        expires: row.expires,
                    });
                } else {
                    remaining_keys.retain(remove_matching_key);
                }
            }
        }

        if let Some((instances_dir, fetch_semaphore, sessions)) = fetch
            && !remaining_keys.is_empty()
        {
            let res = Self::fetch_many(
                type_,
                remaining_keys.clone(),
                instances_dir,
                fetch_semaphore,
                sessions,
            )
            .await;

            if res.is_err()
                && cache_behaviour
                    == CacheBehaviour::StaleWhileRevalidateSkipOffline
            {
                for key in remaining_keys {
                    expired_keys.insert(key.to_string());
                }
            } else {
                let values = res?;

                Self::upsert_many(values.iter().map(|x| &x.0), pool).await?;

                if !values.is_empty() {
                    return_vals.append(
                        &mut values
                            .into_iter()
                            .filter(|(_, include)| *include)
                            .map(|x| x.0)
                            .collect::<Vec<_>>(),
                    );
                }
            }
        }

        if let Some((instances_dir, fetch_semaphore, sessions)) = fetch
            && !expired_keys.is_empty()
            && (cache_behaviour == CacheBehaviour::StaleWhileRevalidate
                || cache_behaviour
                    == CacheBehaviour::StaleWhileRevalidateSkipOffline)
        {
            let pool = pool.clone();
            let fetch_semaphore = fetch_semaphore.clone();
            let sessions = sessions.clone();
            let instances_dir = instances_dir.map(Path::to_path_buf);
            tokio::task::spawn(async move {
                let values = Self::fetch_many(
                    type_,
                    expired_keys,
                    instances_dir.as_deref(),
                    &fetch_semaphore,
                    &sessions,
                )
                .await?
                .into_iter()
                .map(|x| x.0)
                .collect::<Vec<_>>();

                if !values.is_empty() {
                    Self::upsert_many(&values, &pool).await?;
                }

                Ok::<(), crate::Error>(())
            });
        }

        Ok(return_vals)
    }

    async fn fetch_many(
        type_: CacheValueType,
        keys: DashSet<impl Display + Eq + Hash + Serialize>,
        instances_dir: Option<&Path>,
        fetch_semaphore: &FetchSemaphore,
        sessions: &Sessions,
    ) -> crate::Result<Vec<(Self, bool)>> {
        macro_rules! fetch_original_value {
            ($type:ident, $api_url:expr, $url_suffix:expr, $uri_path:expr, $cache_variant:path) => {{
                vec![(
                    $cache_variant(
                        fetch_json(
                            Method::GET,
                            &*format!("{}{}", $api_url, $url_suffix),
                            None,
                            None,
                            $uri_path,
                            &fetch_semaphore,
                            sessions,
                        )
                        .await?,
                    )
                    .get_entry(),
                    true,
                )]
            }};
        }

        Ok(match type_ {
            CacheValueType::File => {
                let hashes =
                    keys.iter().map(|key| key.to_string()).collect::<Vec<_>>();
                let mut versions =
                    crate::self_hosted::public_content::versions_by_hash(
                        &hashes,
                        fetch_semaphore,
                        sessions,
                    )
                    .await?;

                let mut vals = Vec::new();

                for key in keys {
                    let hash = key.to_string();

                    if let Some(version) = versions.remove(&hash) {
                        vals.push((
                            CacheValue::File(CachedFile {
                                hash,
                                version_id: version.id,
                                project_id: version.project_id,
                            })
                            .get_entry(),
                            true,
                        ))
                    } else {
                        vals.push((
                            Self {
                                id: hash,
                                alias: None,
                                type_: CacheValueType::File,
                                data: None,
                                expires: Utc::now().timestamp()
                                    + CacheValueType::File.expiry(),
                            },
                            true,
                        ))
                    };
                }

                vals
            }
            CacheValueType::LoaderManifest => {
                let fetch_urls = keys
                    .iter()
                    .map(|x| {
                        let metadata =
                            crate::launcher::profile::loader_manifest_metadata_from_cache_key(
                                &x.key().to_string(),
                            );

                        (
                            metadata.cache_key,
                            metadata.loader,
                            format!(
                                "{}{}",
                                env!("MODRINTH_LAUNCHER_META_URL"),
                                metadata.path,
                            ),
                        )
                    })
                    .collect::<Vec<_>>();

                futures::future::try_join_all(fetch_urls.iter().map(
                    |(_, _, url)| {
                        fetch_json(
                            Method::GET,
                            url,
                            None,
                            None,
                            None,
                            fetch_semaphore,
                            sessions,
                        )
                    },
                ))
                .await?
                .into_iter()
                .enumerate()
                .map(|(index, metadata)| {
                    let mut entry =
                        CacheValue::LoaderManifest(CachedLoaderManifest {
                            loader: fetch_urls[index].1.to_string(),
                            manifest: metadata,
                        })
                        .get_entry();
                    entry.id.clone_from(&fetch_urls[index].0);

                    (entry, true)
                })
                .collect()
            }
            CacheValueType::MinecraftManifest => {
                fetch_original_value!(
                    MinecraftManifest,
                    env!("MODRINTH_LAUNCHER_META_URL"),
                    format!(
                        "minecraft/v{}/manifest.json",
                        minecraft_meta_manifest::minecraft::CURRENT_FORMAT_VERSION
                    ),
                    None,
                    CacheValue::MinecraftManifest
                )
            }
            CacheValueType::FileHash => {
                let instances_dir =
                    instances_dir.ok_or(ErrorKind::InputError(
                        "file hashes are read with get_file_hash_many"
                            .to_string(),
                    ))?;

                async fn hash_file(
                    instances_dir: &Path,
                    key: String,
                ) -> crate::Result<(CachedEntry, bool)> {
                    let path = file_hash_path_from_cache_key(&key).ok_or(
                        ErrorKind::InputError(format!(
                            "invalid file hash cache key {key}"
                        )),
                    )?;

                    let full_path = instances_dir.join(path);

                    let mut file = tokio::fs::File::open(&full_path).await?;
                    let metadata = file.metadata().await?;
                    let size = metadata.len();
                    let modified_at_ns = file_modified_at_ns(&metadata)?;

                    let mut hasher = sha1_smol::Sha1::new();

                    let mut buffer = vec![0u8; 262144]; // 256KiB
                    loop {
                        use tokio::io::AsyncReadExt;
                        let bytes_read = file.read(&mut buffer).await?;
                        if bytes_read == 0 {
                            break;
                        }
                        hasher.update(&buffer[..bytes_read]);
                    }

                    let hash = hasher.digest().to_string();

                    Ok((
                        CacheValue::FileHash(CachedFileHash {
                            path: path.to_string(),
                            size,
                            modified_at_ns,
                            hash,
                            project_type: ProjectType::get_from_parent_folder(
                                &full_path,
                            ),
                            project_id: None,
                            version_id: None,
                        })
                        .get_entry(),
                        true,
                    ))
                }

                use futures::stream::StreamExt;
                let results: Vec<_> = futures::stream::iter(keys)
                    .map(|x| hash_file(instances_dir, x.to_string()))
                    .buffer_unordered(64) // hash 64 files at once
                    .collect::<Vec<_>>()
                    .await
                    .into_iter()
                    .filter_map(|x| x.ok())
                    .collect();

                results
            }
            // Written where they are learned, never fetched.
            CacheValueType::ModpackFiles
            | CacheValueType::EmbeddedContentMetadata
            | CacheValueType::SharedInstanceLibrary => vec![],
        })
    }

    fn deserialize_cache_value(
        type_: CacheValueType,
        data: serde_json::Value,
        id: &str,
    ) -> crate::Result<CacheValue> {
        fn parse<T: DeserializeOwned>(
            data: serde_json::Value,
            id: &str,
            label: &str,
        ) -> crate::Result<T> {
            T::deserialize(&data).with_context(|| {
                format!(
                    "failed to deserialize cache {label} for id {id}\n\ndata:\n{}",
                    serde_json::to_string_pretty(&data).unwrap(),
                )
            })
        }

        let value = match type_ {
            CacheValueType::File => CacheValue::File(parse(data, id, "file")?),
            CacheValueType::LoaderManifest => {
                CacheValue::LoaderManifest(parse(data, id, "loader_manifest")?)
            }
            CacheValueType::MinecraftManifest => CacheValue::MinecraftManifest(
                parse(data, id, "minecraft_manifest")?,
            ),
            CacheValueType::FileHash => {
                CacheValue::FileHash(parse(data, id, "file_hash")?)
            }
            CacheValueType::ModpackFiles => {
                CacheValue::ModpackFiles(parse(data, id, "modpack_files")?)
            }
            CacheValueType::EmbeddedContentMetadata => {
                CacheValue::EmbeddedContentMetadata(parse(
                    data,
                    id,
                    "embedded_content_metadata",
                )?)
            }
            CacheValueType::SharedInstanceLibrary => {
                CacheValue::SharedInstanceLibrary(parse(
                    data,
                    id,
                    "shared_instance_library",
                )?)
            }
        };

        Ok(value)
    }

    pub(crate) async fn upsert_many<'a>(
        items: impl IntoIterator<Item = &'a Self>,
        exec: impl sqlx::Executor<'_, Database = sqlx::Sqlite>,
    ) -> crate::Result<()> {
        let items = items
            .into_iter()
            .map(|item| {
                let data = item
                    .data
                    .as_ref()
                    .map(|value| value.to_json_value())
                    .transpose()?;

                Ok(serde_json::json!({
                    "id": item.id,
                    "data_type": item.type_.as_str(),
                    "alias": item.alias,
                    "data": data,
                    "expires": item.expires,
                }))
            })
            .collect::<crate::Result<Vec<_>>>()?;
        let items = serde_json::to_string(&items)?;

        sqlx::query!(
            "
            INSERT OR REPLACE INTO cache (id, data_type, alias, data, expires)
                SELECT
                    json_extract(value, '$.id') AS id,
                    json_extract(value, '$.data_type') AS data_type,
                    json_extract(value, '$.alias') AS alias,
                    json_extract(value, '$.data') AS data,
                    json_extract(value, '$.expires') AS expires
                FROM
                    json_each($1)
            ",
            items,
        )
        .execute(exec)
        .await?;

        Ok(())
    }

    /// Deletes per-item API entries that expired more than [`EXPIRED_CACHE_RETENTION_SECS`] ago.
    ///
    /// Recently expired entries stay so they can still be served offline or while revalidating.
    ///
    /// Only types keyed per item are purged, since they grow without bound as projects are
    /// browsed. Singleton types (manifests, categories, loaders, game versions, report types,
    /// donation platforms) hold a fixed handful of rows, so purging them frees nothing and
    /// drops their offline fallback. `ModpackFiles` and `EmbeddedContentMetadata` are
    /// effectively permanent by design and are left alone.
    pub(crate) async fn purge_long_expired(
        exec: impl sqlx::Executor<'_, Database = sqlx::Sqlite>,
    ) -> crate::Result<u64> {
        let cache_types = serde_json::to_string(
            &[CacheValueType::File, CacheValueType::FileHash]
                .map(|cache_type| cache_type.as_str()),
        )?;
        let cutoff = Utc::now().timestamp() - EXPIRED_CACHE_RETENTION_SECS;

        let result = sqlx::query!(
            "
            DELETE FROM cache
            WHERE expires < $1
                AND data_type IN (SELECT value FROM json_each($2))
            ",
            cutoff,
            cache_types,
        )
        .execute(exec)
        .await?;

        Ok(result.rows_affected())
    }

    /// Store modpack file hashes in cache
    pub async fn cache_modpack_files(
        version_id: &str,
        file_hashes: Vec<String>,
        project_ids: Vec<String>,
        paths: Vec<String>,
        pool: &SqliteClient,
    ) -> crate::Result<()> {
        let data = CachedModpackFiles {
            version_id: version_id.to_string(),
            file_hashes,
            project_ids,
            paths,
        };

        let entry = CachedEntry {
            id: version_id.to_string(),
            alias: None,
            expires: Utc::now().timestamp()
                + CacheValueType::ModpackFiles.expiry(),
            type_: CacheValueType::ModpackFiles,
            data: Some(CacheValue::ModpackFiles(data)),
        };

        Self::upsert_many(&[entry], pool).await
    }

    /// Get modpack file hashes from cache
    pub async fn get_modpack_files(
        version_id: &str,
        pool: &SqliteClient,
        fetch_semaphore: &FetchSemaphore,
        sessions: &Sessions,
    ) -> crate::Result<Option<CachedModpackFiles>> {
        let entry = Self::get(
            CacheValueType::ModpackFiles,
            version_id,
            None,
            pool,
            fetch_semaphore,
            sessions,
        )
        .await?;

        if let Some(CachedEntry {
            data: Some(CacheValue::ModpackFiles(files)),
            ..
        }) = entry
        {
            return Ok(Some(files));
        }

        Ok(None)
    }

    pub async fn cache_shared_instance_library(
        user_id: &str,
        instances: Vec<CachedSharedInstanceSummary>,
        pool: &SqliteClient,
    ) -> crate::Result<()> {
        let entry = CachedEntry {
            id: user_id.to_string(),
            alias: None,
            expires: Utc::now().timestamp()
                + CacheValueType::SharedInstanceLibrary.expiry(),
            type_: CacheValueType::SharedInstanceLibrary,
            data: Some(CacheValue::SharedInstanceLibrary(
                CachedSharedInstanceLibrary {
                    user_id: user_id.to_string(),
                    instances,
                },
            )),
        };

        Self::upsert_many(&[entry], pool).await
    }

    pub async fn get_shared_instance_library(
        user_id: &str,
        pool: &SqliteClient,
        fetch_semaphore: &FetchSemaphore,
        sessions: &Sessions,
    ) -> crate::Result<Vec<CachedSharedInstanceSummary>> {
        let entry = Self::get(
            CacheValueType::SharedInstanceLibrary,
            user_id,
            None,
            pool,
            fetch_semaphore,
            sessions,
        )
        .await?;

        if let Some(CachedEntry {
            data: Some(CacheValue::SharedInstanceLibrary(library)),
            ..
        }) = entry
        {
            return Ok(library.instances);
        }

        Ok(Vec::new())
    }
}

pub async fn cache_file_hash_metadata(
    instance_id: &str,
    path: &str,
    size: u64,
    modified_at_ns: u64,
    hash: String,
    project_type: Option<ProjectType>,
    known_modrinth_file: Option<KnownModrinthFile<'_>>,
    exec: impl sqlx::Executor<'_, Database = sqlx::Sqlite>,
) -> crate::Result<()> {
    let (project_id, version_id) =
        known_modrinth_file.map_or((None, None), |metadata| {
            (
                Some(metadata.project_id.to_string()),
                Some(metadata.version_id.to_string()),
            )
        });

    // Streamed extraction already computed these values, so avoid buffering the file just to cache them.
    CachedEntry::upsert_many(
        &[CacheValue::FileHash(CachedFileHash {
            path: format!("{instance_id}/{path}"),
            size,
            modified_at_ns,
            hash,
            project_type,
            project_id,
            version_id,
        })
        .get_entry()],
        exec,
    )
    .await?;

    Ok(())
}
