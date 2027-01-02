//! What Modrinth says about installed content, saved so people still have its names offline.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::future::Future;
use std::marker::PhantomData;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rsfx::persistence::{Persistable, Persistence, PrimaryKey};
use rsfx::sql_sqlite::SqliteClient;
use rsfx::{Never, clock};
use serde::Serialize;
use serde::de::DeserializeOwned;

use super::list::{ResolvedMetadata, resolve_owner};
use crate::modrinth::Modrinth;
use crate::saved::{Dated, Freshness, Saved};
use ::instances::changes;

rsfx::import!({
    Organization, Project, TeamMember, Version, VersionV3
} from "@amberite/contracts/modrinth");
rsfx::import!({ ContentItemOwner } from "@amberite/contracts/engine");

const STORE: &str = "modrinth_installed";
const FRESH_FOR: Duration = Duration::from_secs(24 * 60 * 60);
/// As long as which version each file is.
const KEPT_FOR: Duration = Duration::from_secs(37 * 24 * 60 * 60);
/// That Modrinth has no such thing can change with who is signed in.
const MISSING_KEPT_FOR: Duration = Duration::from_secs(5 * 60);
/// Until names that could not be asked for are asked for again, while a list is open.
const RETRY_AFTER: Duration = Duration::from_secs(60);

/// The `T` that Modrinth has under an id.
struct ById<T> {
    kind: &'static str,
    id: String,
    answer: PhantomData<fn() -> T>,
}

impl<T> Clone for ById<T> {
    fn clone(&self) -> Self {
        Self {
            id: self.id.clone(),
            ..*self
        }
    }
}

impl<T> PrimaryKey for ById<T> {
    fn primary_key(&self) -> String {
        format!("{}:{}", self.kind, self.id)
    }
}

impl<T> Persistable for ById<T>
where
    T: Serialize + DeserializeOwned,
{
    /// `None` when Modrinth has no such thing.
    type Success = Dated<Option<T>>;
    type Error = Never;
}

/// The saved answers of one kind.
struct Answers<T: Serialize + DeserializeOwned> {
    kind: &'static str,
    saved: Saved<ById<T>, Option<T>>,
}

impl<T> Answers<T>
where
    T: Clone + Serialize + DeserializeOwned + Send + Sync + 'static,
{
    /// `ask` gets what Modrinth has among some ids, and `id_of` tells which is which.
    fn new<Fut>(
        saved: &Persistence,
        kind: &'static str,
        id_of: fn(&T) -> Option<&str>,
        ask: impl Fn(Vec<String>) -> Fut + Send + Sync + 'static,
    ) -> Self
    where
        Fut: Future<Output = crate::Result<Vec<T>>> + Send + 'static,
    {
        let saved = Saved::new(
            saved,
            STORE,
            FRESH_FOR,
            |answer: &Option<T>| {
                Some(answer.as_ref().map_or(MISSING_KEPT_FOR, |_| KEPT_FOR))
            },
            move |keys: Vec<ById<T>>| {
                let found =
                    ask(keys.iter().map(|key| key.id.clone()).collect());
                async move {
                    let mut found: HashMap<String, T> = found
                        .await?
                        .into_iter()
                        .filter_map(|answer| {
                            Some((id_of(&answer)?.to_owned(), answer))
                        })
                        .collect();
                    Ok(keys.iter().map(|key| found.remove(&key.id)).collect())
                }
            },
        );
        Self { kind, saved }
    }

    /// Each id once, always in the same order, so two answers compare.
    fn keys<'a>(&self, ids: impl IntoIterator<Item = &'a str>) -> Vec<ById<T>> {
        let ids: BTreeSet<_> = ids.into_iter().collect();
        ids.into_iter()
            .map(|id| ById {
                kind: self.kind,
                id: id.to_owned(),
                answer: PhantomData,
            })
            .collect()
    }

    /// What Modrinth has among `ids`, as far as `from` can tell.
    async fn get<'a>(
        &self,
        ids: impl IntoIterator<Item = &'a str>,
        from: Source<'_>,
    ) -> crate::Result<Vec<T>> {
        let keys = self.keys(ids);
        let answers = match from {
            Source::Saved => self.saved.stored(&keys).await?,
            Source::Modrinth => self.saved.get(keys, Freshness::Any).await?,
            Source::Fresh { lacking } => {
                match self.saved.get(keys.clone(), Freshness::Fresh).await {
                    Ok(answers) => answers,
                    Err(error) => {
                        tracing::warn!(
                            "Could not ask for a {} of installed content: {error:#}",
                            self.kind
                        );
                        let saved = self.saved.stored(&keys).await?;
                        if saved.iter().any(Option::is_none) {
                            lacking.store(true, Ordering::Relaxed);
                        }
                        saved
                    }
                }
            }
        };
        Ok(answers.into_iter().flatten().flatten().collect())
    }

    /// The answer for `id`. Fails when none is saved and Modrinth cannot be reached.
    async fn one(&self, id: &str) -> crate::Result<Option<T>> {
        let keys = self.keys([id]);
        let saved = self.saved.stored(&keys).await?;
        let freshness = if saved.iter().any(Option::is_some) {
            Freshness::Any
        } else {
            Freshness::Fresh
        };
        let answers = self.saved.get(keys, freshness).await?;
        Ok(answers.into_iter().flatten().flatten().next())
    }
}

/// Where an answer may come from.
#[derive(Clone, Copy)]
enum Source<'a> {
    /// Only what is saved, so it comes at once.
    Saved,
    /// Also Modrinth, for what is not saved.
    Modrinth,
    /// Also Modrinth, for what is not saved or old. What is saved when it cannot be reached, and
    /// then `lacking` tells whether that leaves something out.
    Fresh { lacking: &'a AtomicBool },
}

/// Modrinth's answers about installed content. An old one still answers, and is asked for again
/// behind it. Never for what is only looked at: the `modrinth` store has that, for 5 minutes.
pub(crate) struct Installed {
    projects: Answers<Project>,
    versions: Answers<Version>,
    versions_v3: Answers<VersionV3>,
    teams: Answers<Vec<TeamMember>>,
    organizations: Answers<Organization>,
    /// What to ask for once the running refresh ends. `None` when none runs.
    next: Mutex<Option<Ids>>,
    /// Whether the open lists are going to read again for names they lack.
    retrying: AtomicBool,
    pool: SqliteClient,
}

#[derive(Default)]
struct Ids {
    projects: HashSet<String>,
    versions: HashSet<String>,
}

/// Asks `modrinth` with `$call` for some ids.
macro_rules! ask {
    ($modrinth:ident.$call:ident) => {{
        let modrinth = $modrinth.clone();
        move |ids: Vec<String>| {
            let modrinth = modrinth.clone();
            async move {
                let ids: Vec<_> = ids.iter().map(String::as_str).collect();
                modrinth.$call(&ids).await
            }
        }
    }};
}

impl Installed {
    pub(crate) fn new(
        saved: &Persistence,
        modrinth: &Modrinth,
        pool: SqliteClient,
    ) -> Arc<Self> {
        let projects = {
            let ask = ask!(modrinth.projects);
            move |ids| {
                let found = ask(ids);
                async move { Ok(found.await?.into_iter().map(small).collect()) }
            }
        };
        let versions = {
            let ask = ask!(modrinth.versions);
            move |ids| {
                let found = ask(ids);
                async move {
                    let mut versions = found.await?;
                    for version in &mut versions {
                        version.changelog = None;
                    }
                    Ok(versions)
                }
            }
        };
        Arc::new(Self {
            projects: Answers::new(
                saved,
                "project",
                |project| Some(&project.id),
                projects,
            ),
            versions: Answers::new(
                saved,
                "version",
                |version| Some(&version.id),
                versions,
            ),
            versions_v3: Answers::new(
                saved,
                "version_v3",
                |version| Some(&version.id),
                ask!(modrinth.versions_v3),
            ),
            teams: Answers::new(
                saved,
                "team",
                |team| Some(&team.first()?.team_id),
                ask!(modrinth.teams),
            ),
            organizations: Answers::new(
                saved,
                "organization",
                |organization| Some(&organization.id),
                ask!(modrinth.organizations),
            ),
            next: Mutex::default(),
            retrying: AtomicBool::new(false),
            pool,
        })
    }

    pub(super) async fn project(
        &self,
        id: &str,
    ) -> crate::Result<Option<Project>> {
        self.projects.one(id).await
    }

    pub(super) async fn version(
        &self,
        id: &str,
    ) -> crate::Result<Option<Version>> {
        self.versions.one(id).await
    }

    /// These versions, without those Modrinth does not have or could not be asked about.
    pub(super) async fn versions<'a>(
        &self,
        ids: impl IntoIterator<Item = &'a str>,
    ) -> crate::Result<Vec<Version>> {
        self.versions.get(ids, Source::Modrinth).await
    }

    pub(super) async fn owner(
        &self,
        project: &Project,
    ) -> crate::Result<Option<ContentItemOwner>> {
        let (teams, organizations) = self
            .owners(std::slice::from_ref(project), Source::Modrinth)
            .await?;
        Ok(resolve_owner(project, &teams, &organizations))
    }

    /// What is known of these projects and versions, asking for what is not saved yet.
    pub(super) async fn metadata(
        &self,
        projects: &HashSet<String>,
        versions: &HashSet<String>,
    ) -> crate::Result<ResolvedMetadata> {
        self.ask(projects, versions, Source::Modrinth).await
    }

    /// What is saved of these projects and versions. Never waits for Modrinth: what is old or not
    /// saved yet is asked for behind it, and a new answer tells the content lists to read again.
    pub(super) async fn saved_metadata(
        self: &Arc<Self>,
        projects: HashSet<String>,
        versions: HashSet<String>,
    ) -> crate::Result<ResolvedMetadata> {
        let saved = self.get(&projects, &versions, Source::Saved).await?;
        self.refresh(Ids { projects, versions });
        Ok(saved)
    }

    /// Asks for what is old or missing behind the caller. One at a time: each file an install adds
    /// lists the content again.
    fn refresh(self: &Arc<Self>, ids: Ids) {
        let mut next = self.next.lock().unwrap();
        if let Some(next) = &mut *next {
            next.projects.extend(ids.projects);
            next.versions.extend(ids.versions);
            return;
        }
        *next = Some(ids);
        drop(next);
        let installed = Arc::clone(self);
        tokio::spawn(async move {
            while let Some(ids) = installed.take_next() {
                let lacking = AtomicBool::new(false);
                let from = Source::Fresh { lacking: &lacking };
                let asked =
                    installed.ask(&ids.projects, &ids.versions, from).await;
                if let Err(error) = asked {
                    tracing::warn!(
                        "Could not save the names of installed content: {error:#}"
                    );
                }
                if lacking.into_inner() {
                    installed.retry();
                }
            }
        });
    }

    /// Has the open lists read again in a while, which asks for what they lack. With none open,
    /// that is the end of it.
    fn retry(self: &Arc<Self>) {
        if self.retrying.swap(true, Ordering::Relaxed) {
            return;
        }
        let installed = Arc::downgrade(self);
        tokio::spawn(async move {
            clock::sleep(RETRY_AFTER).await;
            if let Some(installed) = installed.upgrade() {
                installed.retrying.store(false, Ordering::Relaxed);
                changes::content_names(&installed.pool);
            }
        });
    }

    /// Like [`get`](Self::get), and a new answer tells the content lists to read again.
    async fn ask(
        &self,
        projects: &HashSet<String>,
        versions: &HashSet<String>,
        from: Source<'_>,
    ) -> crate::Result<ResolvedMetadata> {
        let before = self.get(projects, versions, Source::Saved).await?;
        let after = self.get(projects, versions, from).await?;
        if after != before {
            changes::content_names(&self.pool);
        }
        Ok(after)
    }

    /// What was asked for since the last call. Nothing ends the refresh.
    fn take_next(&self) -> Option<Ids> {
        let mut next = self.next.lock().unwrap();
        let ids = next.take().filter(|ids| {
            !ids.projects.is_empty() || !ids.versions.is_empty()
        })?;
        *next = Some(Ids::default());
        Some(ids)
    }

    async fn get(
        &self,
        projects: &HashSet<String>,
        versions: &HashSet<String>,
        from: Source<'_>,
    ) -> crate::Result<ResolvedMetadata> {
        let versions = || versions.iter().map(String::as_str);
        let (projects, versions, versions_v3) = tokio::try_join!(
            self.projects.get(projects.iter().map(String::as_str), from),
            self.versions.get(versions(), from),
            self.versions_v3.get(versions(), from),
        )?;
        let (teams, organizations) = self.owners(&projects, from).await?;
        Ok(ResolvedMetadata {
            projects,
            versions,
            versions_v3,
            teams,
            organizations,
        })
    }

    /// The teams of `projects`, and the organizations of those that have one.
    async fn owners(
        &self,
        projects: &[Project],
        from: Source<'_>,
    ) -> crate::Result<(Vec<Vec<TeamMember>>, Vec<Organization>)> {
        let organization =
            |project: &Project| project.organization.clone().flatten();
        let teams = projects
            .iter()
            .filter(|project| organization(project).is_none())
            .map(|project| project.team.as_str());
        let organizations: Vec<_> =
            projects.iter().filter_map(organization).collect();
        tokio::try_join!(
            self.teams.get(teams, from),
            self.organizations
                .get(organizations.iter().map(String::as_str), from),
        )
    }

    /// Forgets every answer.
    pub(crate) async fn clear(&self) -> crate::Result<()> {
        // They share one store.
        self.projects.saved.clear().await
    }
}

/// Without its page, which nothing installed shows and which is most of its size.
fn small(project: Project) -> Project {
    Project {
        body: String::new(),
        gallery: Vec::new(),
        versions: Vec::new(),
        ..project
    }
}
