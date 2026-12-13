//! Modrinth's API, for what the engine does itself: installs, updates and the content list. Every
//! answer stays 5 minutes in the `modrinth` store. On the App that store is the page's
//! `TauriPersistence`, so a project either side looked up answers the other.

use std::collections::HashMap;
use std::future::Future;
use std::sync::Mutex;
use std::time::Duration;

use chrono::{DateTime, Utc};
use reqwest::Method;
use rsfx::Exit;
use rsfx::persistence::{
    BackingPersistence, Persistable, PersistableExit, Persistence, PrimaryKey,
};
use rsfx::request_resolver::persisted;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::state::{ReleaseChannel, Sessions};
use crate::util::fetch::{FetchSemaphore, fetch_json};

// The page caches projects in the contract's own form; the rest only Rust stores.
rsfx::import!({
    Project as StoredProject, ProjectNotFound,
} from "@amberite/contracts/modrinth");

const STORE: &str = "modrinth";
const TIME_TO_LIVE: Duration = Duration::from_secs(5 * 60);
/// Modrinth's limit on the ids of one `?ids=` call.
const IDS_PER_CALL: usize = 800;

/// Modrinth's API through the `modrinth` store. Clones share the store.
#[derive(Clone)]
pub struct Modrinth {
    persistence: Persistence,
    semaphore: FetchSemaphore,
    sessions: Sessions,
    fresh: bool,
}

impl Modrinth {
    pub(crate) fn new(
        persistence: BackingPersistence,
        semaphore: FetchSemaphore,
        sessions: Sessions,
    ) -> Self {
        Self {
            persistence: Persistence::new(persistence),
            semaphore,
            sessions,
            fresh: false,
        }
    }

    /// Asks Modrinth again instead of answering from the store, and stores the new answers.
    pub fn fresh(&self) -> Self {
        Self {
            fresh: true,
            ..self.clone()
        }
    }

    /// [`fresh`](Self::fresh) when `fresh` is true.
    pub fn fresh_if(&self, fresh: bool) -> Self {
        Self {
            fresh: self.fresh || fresh,
            ..self.clone()
        }
    }

    /// A project by id or slug; `None` when Modrinth has none.
    pub async fn project(&self, id: &str) -> crate::Result<Option<Project>> {
        Ok(self.projects(&[id]).await?.into_iter().next())
    }

    /// The projects Modrinth has among `ids` (ids or slugs).
    pub async fn projects(&self, ids: &[&str]) -> crate::Result<Vec<Project>> {
        self.found(
            ids.iter().map(|&id| GetProject { id: id.to_owned() }),
            |batch| {
                self.by_ids(
                    env!("MODRINTH_API_URL"),
                    "projects",
                    batch,
                    |key, project: &StoredProject| {
                        project.id == key.id
                            || project.slug.clone().flatten().is_some_and(
                                |slug| {
                                    slug.to_lowercase() == key.id.to_lowercase()
                                },
                            )
                    },
                )
            },
        )
        .await?
        .into_iter()
        .map(|project| {
            Ok(serde_json::from_value(serde_json::to_value(project)?)?)
        })
        .collect()
    }

    pub async fn version(&self, id: &str) -> crate::Result<Option<Version>> {
        Ok(self.versions(&[id]).await?.into_iter().next())
    }

    pub async fn versions(&self, ids: &[&str]) -> crate::Result<Vec<Version>> {
        self.found(
            ids.iter().map(|&id| GetVersion { id: id.to_owned() }),
            |batch| {
                self.by_ids(
                    env!("MODRINTH_API_URL"),
                    "versions",
                    batch,
                    |key, version: &Version| version.id == key.id,
                )
            },
        )
        .await
    }

    /// Versions from Modrinth's v3 API, which says which sides each one runs on.
    pub async fn versions_v3(
        &self,
        ids: &[&str],
    ) -> crate::Result<Vec<VersionV3>> {
        self.found(
            ids.iter().map(|&id| GetVersionV3 { id: id.to_owned() }),
            |batch| {
                self.by_ids(
                    env!("MODRINTH_API_URL_V3"),
                    "versions",
                    batch,
                    |key, version: &VersionV3| version.id == key.id,
                )
            },
        )
        .await
    }

    /// A project's versions, without changelogs.
    pub async fn project_versions(
        &self,
        id: &str,
    ) -> crate::Result<Vec<Version>> {
        let found = self
            .found(
                [GetProjectVersions { id: id.to_owned() }],
                |batch| async move {
                    let mut exits = Vec::new();
                    for key in batch {
                        let url = format!(
                            "{}project/{}/version?include_changelog=false",
                            env!("MODRINTH_API_URL"),
                            key.id
                        );
                        exits.push(Exit::succeed(
                            self.fetch(
                                Method::GET,
                                &url,
                                None,
                                "/v2/project/:id/version",
                            )
                            .await?,
                        ));
                    }
                    Ok(exits)
                },
            )
            .await?;
        Ok(found.into_iter().flatten().collect())
    }

    pub async fn team(
        &self,
        id: &str,
    ) -> crate::Result<Option<Vec<TeamMember>>> {
        Ok(self.teams(&[id]).await?.into_iter().next())
    }

    pub async fn teams(
        &self,
        ids: &[&str],
    ) -> crate::Result<Vec<Vec<TeamMember>>> {
        self.found(
            ids.iter().map(|&id| GetTeam { id: id.to_owned() }),
            |batch| {
                self.by_ids(
                    env!("MODRINTH_API_URL_V3"),
                    "teams",
                    batch,
                    |key, team: &Vec<TeamMember>| {
                        team.first()
                            .is_some_and(|member| member.team_id == key.id)
                    },
                )
            },
        )
        .await
    }

    pub async fn organization(
        &self,
        id: &str,
    ) -> crate::Result<Option<Organization>> {
        Ok(self.organizations(&[id]).await?.into_iter().next())
    }

    /// Organizations by id or slug.
    pub async fn organizations(
        &self,
        ids: &[&str],
    ) -> crate::Result<Vec<Organization>> {
        self.found(
            ids.iter().map(|&id| GetOrganization { id: id.to_owned() }),
            |batch| {
                self.by_ids(
                    env!("MODRINTH_API_URL_V3"),
                    "organizations",
                    batch,
                    |key, organization: &Organization| {
                        organization.id == key.id
                            || organization.slug.to_lowercase()
                                == key.id.to_lowercase()
                    },
                )
            },
        )
        .await
    }

    /// The newer versions of each file in `files`, by the file's hash. A file Modrinth knows no
    /// update for is left out.
    pub async fn updates(
        &self,
        files: &[FileUpdates],
    ) -> crate::Result<HashMap<String, Vec<Version>>> {
        let exits = self
            .run(files.to_vec(), |batch| self.fetch_updates(batch))
            .await?;
        Ok(files
            .iter()
            .zip(exits)
            .filter_map(|(file, exit)| match exit {
                Exit::Success { value } if !value.is_empty() => {
                    Some((file.hash.clone(), value))
                }
                _ => None,
            })
            .collect())
    }

    /// What the store already holds of [`updates`](Self::updates), without asking Modrinth.
    pub fn stored_updates(
        &self,
        files: &[FileUpdates],
    ) -> HashMap<String, Vec<Version>> {
        let store = self.persistence.make::<FileUpdates>(STORE, time_to_live);
        files
            .iter()
            .filter_map(|file| match store.get(file)? {
                Exit::Success { value } if !value.is_empty() => {
                    Some((file.hash.clone(), value))
                }
                _ => None,
            })
            .collect()
    }

    /// The successes of `keys`, in order. A key Modrinth has nothing for is left out.
    async fn found<K, Fut>(
        &self,
        keys: impl IntoIterator<Item = K>,
        fetch: impl Fn(Vec<K>) -> Fut,
    ) -> crate::Result<Vec<K::Success>>
    where
        K: Persistable + Clone + 'static,
        Fut: Future<Output = crate::Result<Vec<PersistableExit<K>>>>,
    {
        let exits = self.run(keys.into_iter().collect(), fetch).await?;
        Ok(exits
            .into_iter()
            .filter_map(|exit| exit.into_result().ok())
            .collect())
    }

    /// Runs `keys` through the store. A failed fetch is stored for none of them and fails the
    /// whole call with its own error.
    async fn run<K, Fut>(
        &self,
        keys: Vec<K>,
        fetch: impl Fn(Vec<K>) -> Fut,
    ) -> crate::Result<Vec<PersistableExit<K>>>
    where
        K: Persistable + Clone + 'static,
        Fut: Future<Output = crate::Result<Vec<PersistableExit<K>>>>,
    {
        if keys.is_empty() {
            return Ok(Vec::new());
        }
        if self.fresh {
            let store = self.persistence.make::<K>(STORE, time_to_live);
            keys.iter().for_each(|key| store.remove(key));
        }
        let failure = Mutex::new(None);
        // Boxed: callers nest several of these, and unboxed they overflow a worker's stack.
        let exits = Box::pin(
            persisted(
                |batch: Vec<K>| {
                    let size = batch.len();
                    let fetched = fetch(batch);
                    let failure = &failure;
                    async move {
                        fetched.await.unwrap_or_else(|error| {
                            *failure
                                .lock()
                                .unwrap_or_else(|e| e.into_inner()) =
                                Some(error);
                            (0..size)
                                .map(|_| {
                                    Exit::die("Modrinth could not be reached")
                                })
                                .collect()
                        })
                    }
                },
                &self.persistence,
                STORE,
                time_to_live,
            )
            .run_all(keys),
        )
        .await;
        match failure.into_inner().unwrap_or_else(|e| e.into_inner()) {
            Some(error) => Err(error),
            None => Ok(exits),
        }
    }

    /// One `?ids=` call per [`IDS_PER_CALL`] keys, each key answered by the result `matches`
    /// picks, or as not found.
    async fn by_ids<K, T>(
        &self,
        api: &str,
        path: &'static str,
        keys: Vec<K>,
        matches: impl Fn(&K, &T) -> bool,
    ) -> crate::Result<Vec<Exit<T, K::Error>>>
    where
        K: Persistable<Success = T> + Lookup + 'static,
        T: DeserializeOwned + Clone,
    {
        let mut found = Vec::new();
        for chunk in keys.chunks(IDS_PER_CALL) {
            let ids = serde_json::to_string(
                &chunk.iter().map(Lookup::id).collect::<Vec<_>>(),
            )?;
            let url = format!(
                "{api}{path}?ids={}",
                url::form_urlencoded::byte_serialize(ids.as_bytes())
                    .collect::<String>()
            );
            found.extend(
                self.fetch::<Vec<T>>(Method::GET, &url, None, path).await?,
            );
        }
        Ok(keys
            .iter()
            .map(|key| {
                found.iter().find(|value| matches(key, value)).map_or_else(
                    || Exit::fail(K::not_found()),
                    |value| Exit::succeed(value.clone()),
                )
            })
            .collect())
    }

    /// Modrinth's `update_many` for files that share loaders, channel and game version, falling
    /// back to less stable version types for the files still without an answer.
    async fn fetch_updates(
        &self,
        files: Vec<FileUpdates>,
    ) -> crate::Result<Vec<PersistableExit<FileUpdates>>> {
        let mut found: HashMap<FileUpdates, Vec<Version>> = HashMap::new();
        let mut groups: HashMap<(&[String], ReleaseChannel, &str), Vec<&str>> =
            HashMap::new();
        for file in &files {
            groups
                .entry((&file.loaders, file.channel, &file.game_version))
                .or_default()
                .push(&file.hash);
        }
        for ((loaders, channel, game_version), hashes) in groups {
            let mut remaining = hashes;
            for version_types in channel.version_type_fallbacks() {
                if remaining.is_empty() {
                    break;
                }
                let mut answers = self
                    .fetch::<HashMap<String, Vec<Version>>>(
                        Method::POST,
                        concat!(
                            env!("MODRINTH_API_URL"),
                            "version_files/update_many"
                        ),
                        Some(serde_json::json!({
                            "algorithm": "sha1",
                            "hashes": &remaining,
                            "loaders": loaders,
                            "game_versions": if game_version.is_empty() {
                                Vec::new()
                            } else {
                                vec![game_version]
                            },
                            "version_types": version_types,
                        })),
                        "/v2/version_files/update_many",
                    )
                    .await?;
                remaining.retain(|hash| {
                    let Some(versions) = answers.remove(*hash) else {
                        return true;
                    };
                    // Modrinth may answer with the installed file itself, under another version.
                    let newer = versions
                        .into_iter()
                        .filter(|version| version.primary_sha1() != Some(*hash))
                        .collect();
                    found.insert(
                        FileUpdates {
                            hash: (*hash).to_owned(),
                            loaders: loaders.to_vec(),
                            channel,
                            game_version: game_version.to_owned(),
                        },
                        newer,
                    );
                    false
                });
            }
        }
        Ok(files
            .iter()
            .map(|file| Exit::succeed(found.remove(file).unwrap_or_default()))
            .collect())
    }

    async fn fetch<T: DeserializeOwned>(
        &self,
        method: Method,
        url: &str,
        body: Option<serde_json::Value>,
        route: &'static str,
    ) -> crate::Result<T> {
        fetch_json(
            method,
            url,
            None,
            body,
            Some(route),
            &self.semaphore,
            &self.sessions,
        )
        .await
    }
}

/// Network failures are never kept: the next call asks Modrinth again.
fn time_to_live<K>(exit: &PersistableExit<K>, _: &K) -> Option<Duration>
where
    K: Persistable,
{
    match exit {
        Exit::Failure { cause } if cause.has_dies() => Some(Duration::ZERO),
        _ => Some(TIME_TO_LIVE),
    }
}

/// A request looked up with Modrinth's `?ids=` calls.
trait Lookup: Persistable {
    fn id(&self) -> &str;
    fn not_found() -> Self::Error;
}

/// Not found, for requests only Rust stores.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "_tag")]
pub enum NotFound {
    NotFound,
}

/// A request for one value, keyed `<Tag>:<key(id)>`.
macro_rules! lookup {
    ($name:ident, $success:ty, $error:ty, $not_found:expr, $key:expr) => {
        #[derive(Clone, Debug)]
        struct $name {
            id: String,
        }

        impl PrimaryKey for $name {
            fn primary_key(&self) -> String {
                let key: fn(&str) -> String = $key;
                format!(concat!(stringify!($name), ":{}"), key(&self.id))
            }
        }

        impl Persistable for $name {
            type Success = $success;
            type Error = $error;
        }

        impl Lookup for $name {
            fn id(&self) -> &str {
                &self.id
            }

            fn not_found() -> $error {
                $not_found
            }
        }
    };
}

// The page's `GetProject` in `@amberite/client-runtime/modrinth`: the same key and stored form.
// Modrinth matches slugs without regard to case.
lookup!(
    GetProject,
    StoredProject,
    ProjectNotFound,
    ProjectNotFound {},
    str::to_lowercase
);
lookup!(
    GetVersion,
    Version,
    NotFound,
    NotFound::NotFound,
    str::to_owned
);
lookup!(
    GetVersionV3,
    VersionV3,
    NotFound,
    NotFound::NotFound,
    str::to_owned
);
lookup!(
    GetTeam,
    Vec<TeamMember>,
    NotFound,
    NotFound::NotFound,
    str::to_owned
);
lookup!(
    GetOrganization,
    Organization,
    NotFound,
    NotFound::NotFound,
    str::to_lowercase
);

#[derive(Clone, Debug)]
struct GetProjectVersions {
    id: String,
}

impl PrimaryKey for GetProjectVersions {
    fn primary_key(&self) -> String {
        format!("GetProjectVersions:{}", self.id.to_lowercase())
    }
}

impl Persistable for GetProjectVersions {
    type Success = Vec<Version>;
    type Error = NotFound;
}

/// Updates of the file with sha1 `hash`, for these loaders and game version, on `channel`.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct FileUpdates {
    pub hash: String,
    pub loaders: Vec<String>,
    pub channel: ReleaseChannel,
    /// Empty for any game version.
    pub game_version: String,
}

impl PrimaryKey for FileUpdates {
    fn primary_key(&self) -> String {
        format!(
            "FileUpdates:{}-{}-{}-{}",
            self.hash,
            self.loaders.join("+"),
            self.channel.key(),
            self.game_version
        )
    }
}

impl Persistable for FileUpdates {
    type Success = Vec<Version>;
    type Error = NotFound;
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "export-ts", ts(rename = "ModrinthProject"))]
pub struct Project {
    pub id: String,
    pub slug: Option<String>,
    pub project_type: String,
    pub team: String,
    pub organization: Option<String>,
    pub title: String,
    pub description: String,
    pub body: String,

    pub published: DateTime<Utc>,
    pub updated: DateTime<Utc>,
    pub approved: Option<DateTime<Utc>>,

    pub status: String,

    pub license: License,

    pub client_side: SideType,
    pub server_side: SideType,

    pub downloads: u32,
    pub followers: u32,

    pub categories: Vec<String>,
    pub additional_categories: Vec<String>,
    pub game_versions: Vec<String>,
    pub loaders: Vec<String>,

    pub versions: Vec<String>,

    pub icon_url: Option<String>,
    #[serde(default)]
    pub raw_icon_url: Option<String>,

    pub issues_url: Option<String>,
    pub source_url: Option<String>,
    pub wiki_url: Option<String>,
    pub discord_url: Option<String>,
    pub donation_urls: Option<Vec<DonationLink>>,
    pub gallery: Vec<GalleryItem>,
    pub color: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "export-ts", ts(rename = "ModrinthLicense"))]
pub struct License {
    pub id: String,
    pub name: String,
    pub url: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "export-ts", ts(rename = "ModrinthGalleryItem"))]
pub struct GalleryItem {
    pub url: String,
    pub raw_url: String,
    pub featured: bool,
    pub title: Option<String>,
    pub description: Option<String>,
    pub created: DateTime<Utc>,
    pub ordering: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "export-ts", ts(rename = "ModrinthDonationLink"))]
pub struct DonationLink {
    pub id: String,
    pub platform: String,
    pub url: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Eq, PartialEq)]
#[serde(rename_all = "kebab-case")]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "export-ts", ts(rename = "ModrinthSideType"))]
pub enum SideType {
    Required,
    Optional,
    Unsupported,
    Unknown,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "export-ts", ts(rename = "ModrinthVersion"))]
pub struct Version {
    pub id: String,
    pub project_id: String,
    pub author_id: String,

    pub featured: bool,

    pub name: String,
    pub version_number: String,
    #[serde(default)]
    pub changelog: Option<String>,
    pub changelog_url: Option<String>,

    pub date_published: DateTime<Utc>,
    pub downloads: u32,
    pub version_type: String,

    pub files: Vec<VersionFile>,
    pub dependencies: Vec<Dependency>,
    pub game_versions: Vec<String>,
    pub loaders: Vec<String>,
}

impl Version {
    /// The sha1 of the primary file, or of the first when none is marked.
    fn primary_sha1(&self) -> Option<&str> {
        self.files
            .iter()
            .find(|file| file.primary)
            .or_else(|| self.files.first())
            .and_then(|file| file.hashes.get("sha1"))
            .map(String::as_str)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct VersionV3 {
    pub id: String,
    pub files: Vec<VersionFile>,
    #[serde(default)]
    pub environment: Option<VersionEnvironment>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum VersionEnvironment {
    ClientAndServer,
    ClientOnly,
    ClientOnlyServerOptional,
    SingleplayerOnly,
    ServerOnly,
    ServerOnlyClientOptional,
    DedicatedServerOnly,
    ClientOrServer,
    ClientOrServerPrefersBoth,
    #[serde(other)]
    Unknown,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "export-ts", ts(rename = "ModrinthVersionFile"))]
pub struct VersionFile {
    pub hashes: HashMap<String, String>,
    pub url: String,
    pub filename: String,
    pub primary: bool,
    pub size: u32,
    pub file_type: Option<FileType>,
}

#[derive(Serialize, Deserialize, Copy, Clone, Debug)]
#[serde(rename_all = "kebab-case")]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "export-ts", ts(rename = "ModrinthFileType"))]
pub enum FileType {
    RequiredResourcePack,
    OptionalResourcePack,
    SourcesJar,
    DevJar,
    JavadocJar,
    Signature,
    #[serde(other)]
    Unknown,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "export-ts", ts(rename = "ModrinthDependency"))]
pub struct Dependency {
    pub version_id: Option<String>,
    pub project_id: Option<String>,
    pub file_name: Option<String>,
    pub dependency_type: DependencyType,
}

#[derive(Serialize, Deserialize, Copy, Clone, Debug)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "export-ts", ts(rename = "ModrinthDependencyType"))]
pub enum DependencyType {
    Required,
    Optional,
    Incompatible,
    Embedded,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct TeamMember {
    pub team_id: String,
    pub user: User,
    pub is_owner: bool,
    pub role: String,
    pub ordering: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct User {
    pub id: String,
    pub username: String,
    pub avatar_url: Option<String>,
    pub bio: Option<String>,
    pub created: DateTime<Utc>,
    pub role: String,
    #[serde(default)]
    pub badges: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Organization {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub team_id: String,
    pub description: String,
    pub icon_url: Option<String>,
    pub color: Option<u32>,
    pub members: Vec<TeamMember>,
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use serde_json::Value;
    use tokio::sync::Semaphore;

    use super::*;

    #[derive(Deserialize)]
    struct Case {
        lookup: String,
        key: String,
        stored: Value,
    }

    /// The page's entries, from `@amberite/client-runtime/modrinth`'s test of the same cases: Rust
    /// answers from them without asking Modrinth, and writes them back unchanged.
    #[tokio::test]
    async fn reads_and_writes_the_pages_project_entries() {
        let cases: Vec<Case> = serde_json::from_str(include_str!(
            "../../shared/cases/modrinth-cache.json"
        ))
        .unwrap();
        for case in cases {
            let page = BackingPersistence::memory();
            page.make(STORE).set(&case.key, case.stored.clone(), None);
            let modrinth = Modrinth::new(
                page,
                FetchSemaphore(Arc::new(Semaphore::new(1))),
                Sessions::new(None),
            );
            let found = modrinth.project(&case.lookup).await.unwrap();
            assert_eq!(found.is_some(), case.stored["_tag"] == "Success");

            let request = GetProject { id: case.lookup };
            assert_eq!(request.primary_key(), case.key);
            let exit: PersistableExit<GetProject> =
                serde_json::from_value(case.stored.clone()).unwrap();
            let rust = BackingPersistence::memory();
            Persistence::new(rust.clone())
                .make(STORE, time_to_live)
                .set(&request, &exit)
                .unwrap();
            assert_eq!(rust.make(STORE).get(&case.key), Some(case.stored));
        }
    }
}
