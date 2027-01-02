//! Modrinth's API, for what the engine does itself: installs, updates and the content list. Every
//! answer stays 5 minutes in the `modrinth` store. On the App that store is the page's
//! `TauriPersistence`, so a project either side looked up answers the other.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::{DateTime, Utc};
use futures::{StreamExt, TryStreamExt};
use rsfx::http::http::HeaderValue;
use rsfx::http::http::StatusCode;
use rsfx::http::http::header::{AUTHORIZATION, USER_AGENT};
use rsfx::http::{HttpClient, RetryTransient, WithRateLimiter};
use rsfx::http_api::{ClientError, HttpApiClient};
use rsfx::persistence::{
    BackingPersistence, Persistable, PersistableExit, Persistence, PrimaryKey,
    RateLimiter,
};
use rsfx::request_resolver::persisted;
use rsfx::schedule::Schedule;
use rsfx::schema::JsonString;
use rsfx::{Exit, Never};
use serde::{Deserialize, Serialize};

use crate::saved::{Dated, Freshness, Saved};
use crate::state::Sessions;
use ::instances::{ContentProblem, ReleaseChannel};

rsfx::import!({
    Environment, HashAlgorithm, ModrinthApi, Organization, Project, ProjectNotFound, TeamMember,
    Version, VersionNotFound, VersionType, VersionV3,
} from "@amberite/contracts/modrinth");

use modrinth_api::{organizations, projects, users, versions, versions_v3};

const STORE: &str = "modrinth";
const TIME_TO_LIVE: Duration = Duration::from_secs(5 * 60);
/// Modrinth's limit on the ids of one `?ids=` call.
const IDS_PER_CALL: usize = 800;
/// Which version a file is hardly ever changes, so people still have it after weeks offline.
const FILES_FRESH_FOR: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const FILES_KEPT_FOR: Duration = Duration::from_secs(37 * 24 * 60 * 60);

/// Modrinth's API through the `modrinth` store. Clones share the store and the rate limit.
#[derive(Clone)]
pub struct Modrinth {
    persistence: Persistence,
    api: modrinth_api::Client,
    files: Arc<Saved<FileVersion, Option<ModrinthFile>>>,
    fresh: bool,
}

impl Modrinth {
    /// Asks Modrinth at `MODRINTH_API_URL`, or at `api` (a test's fake) when given. Which version
    /// each file is stays in `saved`, the engine's own database.
    pub(crate) fn new(
        persistence: BackingPersistence,
        saved: &Persistence,
        sessions: Sessions,
        api: Option<&str>,
    ) -> Self {
        let api = client(sessions, api.unwrap_or(env!("MODRINTH_API_URL")));
        let files = Saved::new(
            saved,
            "modrinth_files",
            FILES_FRESH_FOR,
            |_| Some(FILES_KEPT_FOR),
            {
                let api = api.clone();
                move |files| versions_of_files(api.clone(), files)
            },
        );
        Self {
            persistence: Persistence::new(persistence),
            api,
            files: Arc::new(files),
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

    /// The projects Modrinth has among `ids` (ids or slugs): `getProjects`.
    pub async fn projects(&self, ids: &[&str]) -> crate::Result<Vec<Project>> {
        self.found(
            ids.iter().map(|&id| GetProject { id: id.to_owned() }),
            |batch| async move {
                let found = by_ids(
                    &batch,
                    |ids| {
                        self.api
                            .projects
                            .get_projects(projects::GetProjectsQuery { ids })
                    },
                    |key, project: &Project| {
                        project.id == key.id
                            || project.slug.clone().flatten().is_some_and(
                                |slug| slug.eq_ignore_ascii_case(&key.id),
                            )
                    },
                )
                .await?;
                Ok(found
                    .into_iter()
                    .map(|project| {
                        project.map_or(
                            Exit::fail(ProjectNotFound {}),
                            Exit::succeed,
                        )
                    })
                    .collect())
            },
        )
        .await
    }

    pub async fn version(&self, id: &str) -> crate::Result<Option<Version>> {
        Ok(self.versions(&[id]).await?.into_iter().next())
    }

    /// The version each file with one of these SHA-1s is, without the files Modrinth does not have.
    /// With [`Freshness::Any`] also without those it could not be asked about.
    pub(crate) async fn files(
        &self,
        sha1s: &[&str],
        freshness: Freshness,
    ) -> crate::Result<HashMap<String, ModrinthFile>> {
        let files = FileVersion::each(sha1s);
        let versions = self.files.get(files.clone(), freshness).await?;
        Ok(known(files, versions))
    }

    /// As [`files`](Self::files), from what is saved and without asking Modrinth.
    pub(crate) async fn stored_files(
        &self,
        sha1s: &[&str],
    ) -> crate::Result<HashMap<String, ModrinthFile>> {
        let files = FileVersion::each(sha1s);
        let versions = self.files.stored(&files).await?;
        Ok(known(files, versions))
    }

    /// Forgets which version each file is.
    pub(crate) async fn clear_files(&self) -> crate::Result<()> {
        self.files.clear().await
    }

    /// Which of the files with these SHA-512s Modrinth has right now, never from the store.
    pub(crate) async fn published_files(
        &self,
        sha512: &[String],
    ) -> crate::Result<Vec<String>> {
        let mut published = Vec::new();
        for hashes in sha512.chunks(IDS_PER_CALL) {
            let versions = self
                .api
                .versions
                .get_versions_from_hashes(
                    versions::GetVersionsFromHashesPayload {
                        hashes: hashes.to_vec(),
                        algorithm: HashAlgorithm::Sha512,
                    },
                )
                .await?;
            published.extend(versions.into_iter().filter_map(
                |(hash, version)| {
                    version
                        .files
                        .iter()
                        .any(|file| file.hashes.get("sha512") == Some(&hash))
                        .then_some(hash)
                },
            ));
        }
        Ok(published)
    }

    /// `getVersions`.
    pub async fn versions(&self, ids: &[&str]) -> crate::Result<Vec<Version>> {
        self.found(
            ids.iter().map(|&id| GetVersion { id: id.to_owned() }),
            |batch| async move {
                let found = by_ids(
                    &batch,
                    |ids| {
                        let query = versions::GetVersionsQuery {
                            ids,
                            include_changelog: None,
                        };
                        self.api.versions.get_versions(query)
                    },
                    |key, version: &Version| version.id == key.id,
                )
                .await?;
                Ok(found
                    .into_iter()
                    .map(|version| {
                        version.map_or(
                            Exit::fail(VersionNotFound {}),
                            Exit::succeed,
                        )
                    })
                    .collect())
            },
        )
        .await
    }

    /// Versions as v3 has them, with the sides each one runs on: `versionsV3.getVersions`.
    pub async fn versions_v3(
        &self,
        ids: &[&str],
    ) -> crate::Result<Vec<VersionV3>> {
        self.found(
            ids.iter().map(|&id| GetVersionV3 { id: id.to_owned() }),
            |batch| async move {
                let found = by_ids(
                    &batch,
                    |ids| {
                        let query = versions_v3::GetVersionsQuery { ids };
                        self.api.versions_v3.get_versions(query)
                    },
                    |key, version: &VersionV3| version.id == key.id,
                )
                .await?;
                Ok(found
                    .into_iter()
                    .map(|version| {
                        version.map_or(
                            Exit::fail(VersionNotFound {}),
                            Exit::succeed,
                        )
                    })
                    .collect())
            },
        )
        .await
    }

    /// A project's versions, without changelogs: `getProjectVersions`.
    /// A project Modrinth does not know fails with [`ContentProblem::ProjectMissing`].
    pub async fn project_versions(
        &self,
        id: &str,
    ) -> crate::Result<Vec<Version>> {
        let exits = self
            .run(
                vec![GetProjectVersions { id: id.to_owned() }],
                |batch| async move {
                    let mut exits = Vec::new();
                    for key in batch {
                        let versions = self
                            .api
                            .projects
                            .get_project_versions(
                                projects::GetProjectVersionsParams {
                                    id: key.id,
                                },
                                projects::GetProjectVersionsQuery {
                                    loaders: None,
                                    game_versions: None,
                                    include_changelog: Some(false),
                                },
                            )
                            .await;
                        exits.push(match versions {
                            Ok(versions) => Exit::succeed(versions),
                            Err(error) => Exit::fail(error.failure()?),
                        });
                    }
                    Ok(exits)
                },
            )
            .await?;
        match exits.into_iter().next().map(Exit::into_result) {
            Some(Ok(versions)) => Ok(versions),
            _ => Err(ContentProblem::ProjectMissing.into()),
        }
    }

    /// A team's members; empty for a team Modrinth does not know.
    pub async fn team(&self, id: &str) -> crate::Result<Vec<TeamMember>> {
        Ok(self.teams(&[id]).await?.into_iter().flatten().collect())
    }

    /// The members of each team Modrinth knows among `ids`: `getTeams`.
    pub async fn teams(
        &self,
        ids: &[&str],
    ) -> crate::Result<Vec<Vec<TeamMember>>> {
        let teams = self
            .found(
                ids.iter().map(|&id| GetTeam { id: id.to_owned() }),
                |batch| async move {
                    let found = by_ids(
                        &batch,
                        |ids| {
                            let query = users::GetTeamsQuery { ids };
                            self.api.users.get_teams(query)
                        },
                        |key, team: &Vec<TeamMember>| {
                            team.first()
                                .is_some_and(|member| member.team_id == key.id)
                        },
                    )
                    .await?;
                    Ok(found
                        .into_iter()
                        .map(|team| Exit::succeed(team.unwrap_or_default()))
                        .collect())
                },
            )
            .await?;
        Ok(teams.into_iter().filter(|team| !team.is_empty()).collect())
    }

    pub async fn organization(
        &self,
        id: &str,
    ) -> crate::Result<Option<Organization>> {
        Ok(self.organizations(&[id]).await?.into_iter().next())
    }

    /// Organizations by id or slug: `organizations.getOrganizations`.
    pub async fn organizations(
        &self,
        ids: &[&str],
    ) -> crate::Result<Vec<Organization>> {
        let found = self
            .found(
                ids.iter().map(|&id| GetOrganization { id: id.to_owned() }),
                |batch| async move {
                    let found = by_ids(
                        &batch,
                        |ids| {
                            let query =
                                organizations::GetOrganizationsQuery { ids };
                            self.api.organizations.get_organizations(query)
                        },
                        |key, organization: &Organization| {
                            organization.id == key.id
                                || organization
                                    .slug
                                    .eq_ignore_ascii_case(&key.id)
                        },
                    )
                    .await?;
                    Ok(found.into_iter().map(Exit::succeed).collect())
                },
            )
            .await?;
        Ok(found.into_iter().flatten().collect())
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
    pub async fn stored_updates(
        &self,
        files: &[FileUpdates],
    ) -> crate::Result<HashMap<String, Vec<Version>>> {
        let store = self.persistence.make::<FileUpdates>(STORE, time_to_live);
        let exits = store.get_many(files).await?;
        Ok(files
            .iter()
            .zip(exits)
            .filter_map(|(file, exit)| match exit? {
                Exit::Success { value } if !value.is_empty() => {
                    Some((file.hash.clone(), value))
                }
                _ => None,
            })
            .collect())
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
            for key in &keys {
                store.remove(key).await?;
            }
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

    /// `getLatestVersionsFromHashes` for files that share loaders, channel and game version,
    /// falling back to less stable version types for the files still without an answer.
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
            for version_types in version_type_fallbacks(channel) {
                if remaining.is_empty() {
                    break;
                }
                let payload = versions::GetLatestVersionsFromHashesPayload {
                    hashes: remaining
                        .iter()
                        .map(|&hash| hash.to_owned())
                        .collect(),
                    algorithm: HashAlgorithm::Sha1,
                    loaders: Some(loaders.to_vec()),
                    game_versions: Some(if game_version.is_empty() {
                        Vec::new()
                    } else {
                        vec![game_version.to_owned()]
                    }),
                    version_types: Some(version_types),
                };
                let mut answers = self
                    .api
                    .versions
                    .get_latest_versions_from_hashes(payload)
                    .await?;
                remaining.retain(|hash| {
                    let Some(versions) = answers.remove(*hash) else {
                        return true;
                    };
                    // Modrinth may answer with the installed file itself, under another version.
                    let newer = versions
                        .into_iter()
                        .filter(|version| primary_sha1(version) != Some(*hash))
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
}

/// Which version a file is.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ModrinthFile {
    pub project_id: String,
    pub version_id: String,
}

impl From<Version> for ModrinthFile {
    fn from(version: Version) -> Self {
        Self {
            project_id: version.project_id,
            version_id: version.id,
        }
    }
}

/// Asks which version the file with this SHA-1 is: `None` when Modrinth does not have it.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct FileVersion(String);

impl FileVersion {
    /// Each of `sha1s` once.
    fn each(sha1s: &[&str]) -> Vec<Self> {
        let sha1s: HashSet<_> = sha1s.iter().collect();
        sha1s
            .into_iter()
            .map(|sha1| Self(sha1.to_string()))
            .collect()
    }
}

impl PrimaryKey for FileVersion {
    fn primary_key(&self) -> String {
        self.0.clone()
    }
}

impl Persistable for FileVersion {
    type Success = Dated<Option<ModrinthFile>>;
    type Error = Never;
}

fn known(
    files: Vec<FileVersion>,
    versions: Vec<Option<Option<ModrinthFile>>>,
) -> HashMap<String, ModrinthFile> {
    files
        .into_iter()
        .zip(versions)
        .filter_map(|(file, version)| Some((file.0, version??)))
        .collect()
}

/// `getVersionsFromHashes`, or one call per file when Modrinth's firewall refuses that one.
async fn versions_of_files(
    api: modrinth_api::Client,
    files: Vec<FileVersion>,
) -> crate::Result<Vec<Option<ModrinthFile>>> {
    let mut known = Vec::with_capacity(files.len());
    for files in files.chunks(IDS_PER_CALL) {
        let answer = api
            .versions
            .get_versions_from_hashes(versions::GetVersionsFromHashesPayload {
                hashes: files.iter().map(|file| file.0.clone()).collect(),
                algorithm: HashAlgorithm::Sha1,
            })
            .await;
        match answer {
            Ok(mut versions) => known.extend(
                files
                    .iter()
                    .map(|file| versions.remove(&file.0).map(Into::into)),
            ),
            Err(ClientError::UnexpectedStatus { status, body })
                if status == StatusCode::FORBIDDEN && !is_json(&body) =>
            {
                let one_by_one: Vec<_> = futures::stream::iter(files.to_vec())
                    .map(|file| version_of_file(&api, file))
                    .buffered(4)
                    .try_collect()
                    .await?;
                known.extend(one_by_one);
            }
            Err(error) => return Err(error.into()),
        }
    }
    Ok(known)
}

/// Modrinth's API explains its own refusals in JSON. Its firewall answers a page.
fn is_json(body: &[u8]) -> bool {
    serde_json::from_slice::<serde::de::IgnoredAny>(body).is_ok()
}

async fn version_of_file(
    api: &modrinth_api::Client,
    file: FileVersion,
) -> crate::Result<Option<ModrinthFile>> {
    let version = api
        .versions
        .get_version_from_hash(
            versions::GetVersionFromHashParams { hash: file.0 },
            versions::GetVersionFromHashQuery {
                algorithm: HashAlgorithm::Sha1,
            },
        )
        .await;
    match version {
        Ok(version) => Ok(Some(version.into())),
        Err(error) => {
            error.failure()?;
            Ok(None)
        }
    }
}

/// One `?ids=` call per [`IDS_PER_CALL`] keys: what `matches` each key, if anything.
async fn by_ids<K: Lookup, T: Clone, Fut>(
    keys: &[K],
    fetch: impl Fn(JsonString<Vec<String>>) -> Fut,
    matches: impl Fn(&K, &T) -> bool,
) -> crate::Result<Vec<Option<T>>>
where
    Fut: Future<Output = Result<Vec<T>, ClientError<Never>>>,
{
    let mut found = Vec::new();
    for chunk in keys.chunks(IDS_PER_CALL) {
        let ids = chunk.iter().map(|key| key.id().to_owned()).collect();
        found.extend(fetch(JsonString(ids)).await?);
    }
    Ok(keys
        .iter()
        .map(|key| found.iter().find(|value| matches(key, value)).cloned())
        .collect())
}

/// The version types to ask for on `channel`, most stable first.
fn version_type_fallbacks(channel: ReleaseChannel) -> Vec<Vec<VersionType>> {
    use VersionType::{Alpha, Beta, Release};
    match channel {
        ReleaseChannel::Release => vec![vec![Release], vec![Beta], vec![Alpha]],
        ReleaseChannel::Beta => vec![vec![Release, Beta], vec![Alpha]],
        ReleaseChannel::Alpha => vec![vec![Release, Beta, Alpha]],
    }
}

/// Modrinth's API with the page's user agent, rate limit and retries: see
/// `@amberite/client-runtime/modrinth`.
fn client(sessions: Sessions, api: &str) -> modrinth_api::Client {
    let http = HttpClient::new()
        .map_request(move |mut request| {
            // Private and draft projects answer only their owners.
            let token = sessions.modrinth_token(&request.uri().to_string());
            let headers = request.headers_mut();
            if let Ok(agent) =
                HeaderValue::from_str(&crate::launcher_user_agent())
            {
                headers.insert(USER_AGENT, agent);
            }
            if let Some(token) =
                token.and_then(|token| HeaderValue::from_str(&token).ok())
            {
                headers.insert(AUTHORIZATION, token);
            }
            request
        })
        .timeout(Duration::from_secs(30))
        .read_body(Duration::from_secs(30))
        .with_rate_limiter(WithRateLimiter {
            limiter: RateLimiter::memory(),
            key: "modrinth".to_owned(),
            limit: 300,
            window: Duration::from_secs(60),
            times: None,
        })
        .retry_transient(RetryTransient {
            times: Some(3),
            schedule: Schedule::exponential(Duration::from_millis(250)),
        });
    // The contract's paths carry the API version.
    let origin = api.trim_end_matches('/').trim_end_matches("/v2");
    ModrinthApi::client(HttpApiClient::with_http_client(origin, http))
}

/// The sha1 of a version's primary file, or of its first when none is marked.
pub fn primary_sha1(version: &Version) -> Option<&str> {
    version
        .files
        .iter()
        .find(|file| file.primary)
        .or_else(|| version.files.first())
        .and_then(|file| file.hashes.get("sha1"))
        .map(String::as_str)
}

/// The channel a version was published on.
pub fn release_channel(version_type: &VersionType) -> ReleaseChannel {
    match version_type {
        VersionType::Release => ReleaseChannel::Release,
        VersionType::Beta => ReleaseChannel::Beta,
        VersionType::Alpha => ReleaseChannel::Alpha,
    }
}

/// When a version was published; the earliest time for a date Modrinth sent malformed.
pub fn published(version: &Version) -> DateTime<Utc> {
    version.date_published.parse().unwrap_or_default()
}

/// Where a version runs, as v3 says.
pub fn environment(version: &VersionV3) -> Option<Environment> {
    version
        .minecraft_mod
        .clone()
        .flatten()?
        .environment
        .flatten()
}

/// The owner's team member: v2 names the owner by role.
pub fn team_owner(team: &[TeamMember]) -> Option<&TeamMember> {
    team.iter().find(|member| member.role == "Owner")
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
trait Lookup {
    fn id(&self) -> &str;
}

/// A request for one value, keyed `<Tag>:<key(id)>`.
macro_rules! lookup {
    ($name:ident, $success:ty, $error:ty, $key:expr) => {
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
        }
    };
}

// The page's `GetProject` in `@amberite/client-runtime/modrinth`: the same key and stored form.
// Modrinth matches slugs without regard to case.
lookup!(GetProject, Project, ProjectNotFound, str::to_lowercase);
lookup!(GetVersion, Version, VersionNotFound, str::to_owned);
lookup!(GetVersionV3, VersionV3, VersionNotFound, str::to_owned);
lookup!(GetTeam, Vec<TeamMember>, Never, str::to_owned);
lookup!(
    GetOrganization,
    Option<Organization>,
    Never,
    str::to_lowercase
);
lookup!(
    GetProjectVersions,
    Vec<Version>,
    ProjectNotFound,
    str::to_lowercase
);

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
    type Error = Never;
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;
    use crate::rpc::tests::FakeModrinth;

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
            let stored = case.stored.clone();
            page.make(STORE).set(&case.key, stored, None).await.unwrap();
            let modrinth = Modrinth::new(
                page.clone(),
                &Persistence::new(page),
                Sessions::new(None),
                None,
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
                .await
                .unwrap();
            let written = rust.make(STORE).get(&case.key).await.unwrap();
            assert_eq!(written, Some(case.stored));
        }
    }

    #[tokio::test]
    async fn a_file_is_looked_up_once_also_behind_the_firewall() {
        let fake = FakeModrinth::default();
        fake.answer("/v2/version_files", 403, "<html>Blocked</html>");
        let version = json!({
            "id": "v", "project_id": "p", "author_id": "a", "name": "V",
            "version_number": "1.0.0", "version_type": "release", "status": "listed",
            "featured": false, "date_published": "2026-01-01T00:00:00Z", "downloads": 0,
            "loaders": ["fabric"], "game_versions": ["1.21.1"], "dependencies": [],
            "files": [],
        });
        fake.answer("/v2/version_file/known", 200, version);
        fake.answer("/v2/version_file/unknown", 404, "{}");
        let store = BackingPersistence::memory();
        let modrinth = Modrinth::new(
            store.clone(),
            &Persistence::new(store),
            Sessions::new(None),
            Some(&fake.serve().await),
        );
        for _ in 0..2 {
            let files = modrinth
                .files(&["known", "unknown"], Freshness::Fresh)
                .await
                .unwrap();
            assert_eq!(files.keys().collect::<Vec<_>>(), ["known"]);
            assert_eq!(files["known"].version_id, "v");
            // Both answers are saved, so nothing asks again.
            fake.answer("/v2/version_files", 400, "{}");
        }
    }
}
