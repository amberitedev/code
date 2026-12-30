use super::Content;
use crate::ErrorKind;
use crate::install::{
    ContentUpdateSelection, InstallPhaseDetails, InstallPhaseId,
    InstallProgress, InstallProgressReporter, InstallProgressSecondary,
};
use crate::modrinth::published;
use crate::state::instances::{
    ContentEntry, ContentSet, ContentSourceKind, InstanceFile,
    adapters::sqlite::{content_rows, instance_rows},
};
use crate::state::{CacheBehaviour, CachedEntry, CachedFile};
use crate::util::fetch::DownloadReason;
use anyhow::bail;
use futures::stream::{self, StreamExt};
use rsfx::sql_sqlite::SqliteClient;
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use tokio::sync::Mutex;

use super::install::DownloadedProjectVersion;
use super::updates::ContentUpdate;

rsfx::import!({ Dependency, DependencyType, Version } from "@amberite/contracts/modrinth");

#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
pub(crate) struct BulkUpdatePlan {
    project_updates: Vec<PlannedProjectUpdate>,
    dependency_additions: Vec<PlannedDependencyInstall>,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
struct PlannedProjectUpdate {
    project_id: String,
    relative_path: String,
    current_version_id: String,
    update_version_id: String,
    file_size: u64,
    duplicate_paths: Vec<String>,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
struct PlannedDependencyInstall {
    version_id: String,
    parent_version_id: String,
    file_size: u64,
}

#[derive(Clone, Debug)]
enum PlannedDownload {
    ProjectUpdate(PlannedProjectUpdate),
    DependencyAddition(PlannedDependencyInstall),
}

impl PlannedDownload {
    fn file_size(&self) -> u64 {
        match self {
            Self::ProjectUpdate(update) => update.file_size,
            Self::DependencyAddition(dependency) => dependency.file_size,
        }
    }
}

enum DownloadedBulkProject {
    ProjectUpdate(PlannedProjectUpdate, DownloadedProjectVersion),
    DependencyAddition(DownloadedProjectVersion),
}

#[derive(Clone, Debug)]
struct InstalledProject {
    relative_path: String,
    project_id: Option<String>,
    version_id: Option<String>,
    source_kind: ContentSourceKind,
    enabled: bool,
}

#[derive(Clone, Debug)]
struct ResolvedDependency {
    project_id: String,
    version_id: String,
    parent_version_id: String,
    file_size: u64,
}

impl Content {
    pub(crate) async fn update_project(
        &self,
        instance_id: &str,
        project_path: &str,
    ) -> crate::Result<String> {
        let updates = self
            .check_content_updates(
                instance_id,
                Some(CacheBehaviour::MustRevalidate),
            )
            .await?;
        let update = updates
            .into_iter()
            .find(|update| update.relative_path == project_path)
            .ok_or(crate::state::ContentProblem::NoUpdate)?;

        self.apply_content_update(instance_id, project_path, &update)
            .await
    }

    async fn apply_content_update(
        &self,
        instance_id: &str,
        project_path: &str,
        update: &ContentUpdate,
    ) -> crate::Result<String> {
        let downloaded = self
            .download_project_version(
                instance_id,
                &update.update_version_id,
                DownloadReason::Update,
                Some(update.current_version_id.clone()),
            )
            .await?;

        validate_update_project(&downloaded, &update.project_id)?;

        let new_path = self
            .add_downloaded_project_version_with_enabled(
                instance_id,
                downloaded,
                ContentSourceKind::Local,
                None,
                Some(project_path),
            )
            .await?;

        if new_path != project_path {
            self.rename_project_companion_file(
                instance_id,
                project_path,
                &new_path,
            )
            .await?;
        }

        Ok(new_path)
    }

    pub(crate) async fn apply_bulk_update(
        &self,
        instance_id: &str,
        plan: BulkUpdatePlan,
        reporter: InstallProgressReporter,
    ) -> crate::Result<()> {
        let download_total =
            plan.project_updates.len() + plan.dependency_additions.len();
        let downloads = self
            .download_planned_projects(instance_id, &plan, &reporter)
            .await?;

        reporter
            .update(
                InstallPhaseId::Finalizing,
                None,
                InstallPhaseDetails::Empty,
            )
            .await?;
        for (index, download) in downloads.into_iter().enumerate() {
            reporter
                .update(
                    InstallPhaseId::Finalizing,
                    Some(InstallProgress {
                        current: index as u64,
                        total: download_total as u64,
                        secondary: None,
                    }),
                    InstallPhaseDetails::Empty,
                )
                .await?;
            match download {
                DownloadedBulkProject::ProjectUpdate(update, downloaded) => {
                    let mut enabled =
                        content_rows::get_instance_file_by_relative_path(
                            instance_id,
                            &update.relative_path,
                            &self.pool,
                        )
                        .await?
                        .is_none_or(|file| file.enabled);
                    for path in &update.duplicate_paths {
                        enabled |=
                            content_rows::get_instance_file_by_relative_path(
                                instance_id,
                                path,
                                &self.pool,
                            )
                            .await?
                            .is_some_and(|file| file.enabled);
                        self.remove_project(instance_id, path).await?;
                    }
                    let new_path = self
                        .add_downloaded_project_version_with_enabled(
                            instance_id,
                            downloaded,
                            ContentSourceKind::Local,
                            Some(enabled),
                            Some(&update.relative_path),
                        )
                        .await?;

                    if new_path != update.relative_path {
                        self.rename_project_companion_file(
                            instance_id,
                            &update.relative_path,
                            &new_path,
                        )
                        .await?;
                    }
                }
                DownloadedBulkProject::DependencyAddition(downloaded) => {
                    self.add_downloaded_project_version(
                        instance_id,
                        downloaded,
                        ContentSourceKind::Local,
                    )
                    .await?;
                }
            }
        }

        Ok(())
    }
}

const BULK_DOWNLOAD_CONCURRENCY: usize = 4;

struct BulkDownloadProgress {
    bytes: Vec<u64>,
    completed: u64,
    total_bytes: u64,
}

impl BulkDownloadProgress {
    async fn report(
        &self,
        reporter: &InstallProgressReporter,
    ) -> crate::Result<()> {
        reporter
            .update(
                InstallPhaseId::DownloadingContent,
                Some(InstallProgress {
                    current: self.completed,
                    total: self.bytes.len() as u64,
                    secondary: Some(InstallProgressSecondary {
                        current: self.bytes.iter().sum(),
                        total: self.total_bytes,
                    }),
                }),
                InstallPhaseDetails::Empty,
            )
            .await
    }
}

impl Content {
    async fn download_planned_projects(
        &self,
        instance_id: &str,
        plan: &BulkUpdatePlan,
        reporter: &InstallProgressReporter,
    ) -> crate::Result<Vec<DownloadedBulkProject>> {
        let planned = plan
            .project_updates
            .iter()
            .cloned()
            .map(PlannedDownload::ProjectUpdate)
            .chain(
                plan.dependency_additions
                    .iter()
                    .cloned()
                    .map(PlannedDownload::DependencyAddition),
            )
            .collect::<Vec<_>>();
        let progress = Arc::new(Mutex::new(BulkDownloadProgress {
            bytes: vec![0; planned.len()],
            completed: 0,
            total_bytes: planned.iter().map(PlannedDownload::file_size).sum(),
        }));
        progress.lock().await.report(reporter).await?;
        let mut downloads = stream::iter(planned.into_iter().enumerate())
            .map(|(index, download)| {
                let progress = progress.clone();
                let reporter = reporter.clone();
                async move {
                    let size = download.file_size();
                    let (version_id, reason, dependent_on) = match &download {
                        PlannedDownload::ProjectUpdate(update) => (
                            &update.update_version_id,
                            DownloadReason::Update,
                            update.current_version_id.clone(),
                        ),
                        PlannedDownload::DependencyAddition(dependency) => (
                            &dependency.version_id,
                            DownloadReason::Dependency,
                            dependency.parent_version_id.clone(),
                        ),
                    };
                    let progress_callback = progress.clone();
                    let reporter_callback = reporter.clone();
                    let mut on_progress = move |current: u64,
                                                _total: u64|
                          -> Pin<
                        Box<dyn Future<Output = crate::Result<()>> + Send>,
                    > {
                        let progress = progress_callback.clone();
                        let reporter = reporter_callback.clone();
                        Box::pin(async move {
                            let mut progress = progress.lock().await;
                            progress.bytes[index] =
                                progress.bytes[index].max(current.min(size));
                            progress.report(&reporter).await
                        })
                    };
                    let downloaded = self
                        .download_project_version_with_progress(
                            instance_id,
                            version_id,
                            reason,
                            Some(dependent_on),
                            Some(&mut on_progress),
                        )
                        .await?;
                    let downloaded = match download {
                        PlannedDownload::ProjectUpdate(update) => {
                            validate_update_project(
                                &downloaded,
                                &update.project_id,
                            )?;
                            DownloadedBulkProject::ProjectUpdate(
                                update, downloaded,
                            )
                        }
                        PlannedDownload::DependencyAddition(_) => {
                            DownloadedBulkProject::DependencyAddition(
                                downloaded,
                            )
                        }
                    };
                    let mut progress = progress.lock().await;
                    progress.bytes[index] = size;
                    progress.completed += 1;
                    progress.report(&reporter).await?;
                    Ok::<_, crate::Error>(downloaded)
                }
            })
            .buffer_unordered(BULK_DOWNLOAD_CONCURRENCY);
        let mut output = Vec::with_capacity(
            plan.project_updates.len() + plan.dependency_additions.len(),
        );
        while let Some(download) = downloads.next().await {
            output.push(download?);
        }
        Ok(output)
    }

    pub(crate) async fn plan_bulk_update(
        &self,
        instance_id: &str,
        selections: &[ContentUpdateSelection],
    ) -> crate::Result<BulkUpdatePlan> {
        let shared_instance_member =
            is_shared_instance_member(instance_id, &self.pool).await?;
        let updateable_paths = self
            .bulk_updateable_project_paths(instance_id, shared_instance_member)
            .await?;
        let content_set =
            content_rows::get_applied_content_set(instance_id, &self.pool)
                .await?
                .ok_or(ErrorKind::InputError(format!(
                    "instance {instance_id} has no applied content set"
                )))?;
        let installed =
            self.installed_projects(instance_id, &content_set).await?;
        let updateable_paths = if shared_instance_member {
            let managed_paths = installed
                .iter()
                .filter(|project| {
                    project.source_kind.is_shared_instance_managed()
                })
                .map(|project| project.relative_path.clone())
                .collect::<HashSet<_>>();

            updateable_paths
                .into_iter()
                .filter(|path| !managed_paths.contains(path))
                .collect::<HashSet<_>>()
        } else {
            updateable_paths
        };

        let mut paths = HashSet::new();
        let mut updates = Vec::with_capacity(selections.len());
        for selection in selections {
            if !updateable_paths.contains(&selection.project_path)
                || !paths.insert(&selection.project_path)
            {
                bail!(ErrorKind::InputError(
                    "selected content cannot be updated".to_string(),
                ));
            }
            let project = installed
                .iter()
                .find(|project| project.relative_path == selection.project_path)
                .ok_or(ErrorKind::InputError(
                    "selected content is no longer installed".to_string(),
                ))?;
            let project_id =
                project.project_id.clone().ok_or(ErrorKind::InputError(
                    "selected content has no Modrinth project".to_string(),
                ))?;
            let current_version_id =
                project.version_id.clone().ok_or(ErrorKind::InputError(
                    "selected content has no Modrinth version".to_string(),
                ))?;
            updates.push(ContentUpdate {
                project_id,
                relative_path: selection.project_path.clone(),
                current_version_id,
                update_version_id: selection.version_id.clone(),
            });
        }
        if updates.is_empty() {
            return Ok(BulkUpdatePlan {
                project_updates: Vec::new(),
                dependency_additions: Vec::new(),
            });
        }

        let installed_by_project = installed
            .iter()
            .filter_map(|project| {
                project
                    .project_id
                    .as_ref()
                    .map(|project_id| (project_id.clone(), project.clone()))
            })
            .collect::<HashMap<_, _>>();
        let updates_by_path = updates
            .iter()
            .map(|update| {
                (
                    update.relative_path.clone(),
                    update.update_version_id.clone(),
                )
            })
            .collect::<HashMap<_, _>>();
        let version_ids = installed
            .iter()
            .filter(|project| {
                updates_by_path.contains_key(&project.relative_path)
            })
            .filter_map(|project| project.version_id.clone())
            .chain(
                updates
                    .iter()
                    .map(|update| update.update_version_id.clone()),
            )
            .collect::<HashSet<_>>();
        let version_id_refs =
            version_ids.iter().map(|id| id.as_str()).collect::<Vec<_>>();
        let versions = self.modrinth.versions(&version_id_refs).await?;
        let versions_by_id = versions
            .into_iter()
            .map(|version| (version.id.clone(), version))
            .collect::<HashMap<_, _>>();
        for update in &updates {
            let version = versions_by_id.get(&update.update_version_id).ok_or(
                ErrorKind::InputError(
                    "update version no longer exists".to_string(),
                ),
            )?;
            if version.project_id != update.project_id {
                bail!(ErrorKind::InputError(
                    "cannot update content to a different Modrinth project"
                        .to_string(),
                ));
            }
        }
        let mut updates_by_project: HashMap<
            String,
            (ContentUpdate, Vec<String>),
        > = HashMap::new();
        let is_enabled = |path: &str| {
            installed
                .iter()
                .any(|project| project.relative_path == path && project.enabled)
        };
        for update in updates {
            if let Some((current, duplicate_paths)) =
                updates_by_project.get_mut(&update.project_id)
            {
                if published(&versions_by_id[&update.update_version_id])
                    > published(&versions_by_id[&current.update_version_id])
                {
                    current
                        .update_version_id
                        .clone_from(&update.update_version_id);
                }
                if is_enabled(&update.relative_path)
                    && !is_enabled(&current.relative_path)
                {
                    duplicate_paths.push(std::mem::replace(
                        &mut current.relative_path,
                        update.relative_path,
                    ));
                    current.current_version_id = update.current_version_id;
                } else {
                    duplicate_paths.push(update.relative_path);
                }
            } else {
                updates_by_project
                    .insert(update.project_id.clone(), (update, Vec::new()));
            }
        }
        for (update, duplicate_paths) in updates_by_project.values_mut() {
            adopt_current_copy(
                update,
                duplicate_paths,
                &installed,
                &updateable_paths,
            );
        }
        let planned_versions = updates_by_project
            .values()
            .filter(|(update, duplicate_paths)| {
                is_enabled(&update.relative_path)
                    || duplicate_paths.iter().any(|path| is_enabled(path))
            })
            .filter_map(|(update, _)| {
                versions_by_id.get(&update.update_version_id).cloned()
            })
            .collect::<Vec<_>>();
        let planned_dependencies = self
            .dependency_closure(planned_versions, &content_set)
            .await?;
        let dependency_additions = planned_dependencies
            .values()
            .filter(|dependency| {
                !installed_by_project.contains_key(&dependency.project_id)
            })
            .map(|dependency| PlannedDependencyInstall {
                version_id: dependency.version_id.clone(),
                parent_version_id: dependency.parent_version_id.clone(),
                file_size: dependency.file_size,
            })
            .collect::<Vec<_>>();
        let project_updates = updates_by_project
            .into_values()
            .map(|(update, duplicate_paths)| {
                let version = versions_by_id
                    .get(&update.update_version_id)
                    .ok_or(ErrorKind::InputError(
                        "update version no longer exists".to_string(),
                    ))?;
                Ok(PlannedProjectUpdate {
                    project_id: update.project_id,
                    relative_path: update.relative_path,
                    current_version_id: update.current_version_id,
                    update_version_id: update.update_version_id,
                    file_size: selected_file_size(version)?,
                    duplicate_paths,
                })
            })
            .collect::<crate::Result<Vec<_>>>()?;

        Ok(BulkUpdatePlan {
            project_updates,
            dependency_additions,
        })
    }
}

fn adopt_current_copy(
    update: &mut ContentUpdate,
    duplicate_paths: &mut Vec<String>,
    installed: &[InstalledProject],
    updateable_paths: &HashSet<String>,
) {
    let Some(current) = installed.iter().find(|project| {
        project.project_id.as_ref() == Some(&update.project_id)
            && project.version_id.as_ref() == Some(&update.update_version_id)
            && project.relative_path != update.relative_path
            && !duplicate_paths.contains(&project.relative_path)
            && updateable_paths.contains(&project.relative_path)
    }) else {
        return;
    };
    let selected_enabled = installed.iter().any(|project| {
        project.relative_path == update.relative_path && project.enabled
    });

    if current.enabled && !selected_enabled {
        duplicate_paths.push(std::mem::replace(
            &mut update.relative_path,
            current.relative_path.clone(),
        ));
        update
            .current_version_id
            .clone_from(&update.update_version_id);
    } else {
        duplicate_paths.push(current.relative_path.clone());
    }
}

impl Content {
    async fn bulk_updateable_project_paths(
        &self,
        instance_id: &str,
        shared_instance_member: bool,
    ) -> crate::Result<HashSet<String>> {
        let items = self
            .list_content(
                instance_id,
                None,
                Some(CacheBehaviour::MustRevalidate),
            )
            .await?;

        Ok(items
            .into_iter()
            .filter(|item| {
                !item.locked
                    && (!shared_instance_member
                        || !item.source_kind.is_some_and(
                            ContentSourceKind::is_shared_instance_managed,
                        ))
            })
            .map(|item| item.file_path)
            .collect())
    }

    async fn installed_projects(
        &self,
        instance_id: &str,
        content_set: &ContentSet,
    ) -> crate::Result<Vec<InstalledProject>> {
        let instance =
            instance_rows::get_instance_by_id(instance_id, &self.pool)
                .await?
                .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
        let entries =
            content_rows::get_content_entries(&content_set.id, &self.pool)
                .await?;
        let entries_by_file_id = entries
            .iter()
            .filter_map(|entry| {
                entry.file_id.as_deref().map(|file_id| (file_id, entry))
            })
            .collect::<HashMap<_, _>>();
        let files =
            content_rows::get_instance_files(&instance.id, &self.pool).await?;
        let hashes = files
            .iter()
            .map(|file| file.sha1.as_str())
            .collect::<Vec<_>>();
        let file_info = CachedEntry::get_file_many(
            &hashes,
            Some(CacheBehaviour::MustRevalidate),
            &self.pool,
            &self.api_semaphore,
            &self.sessions,
        )
        .await?;
        let file_info_by_hash = file_info
            .into_iter()
            .map(|file| (file.hash.clone(), file))
            .collect::<HashMap<_, _>>();

        Ok(files
            .into_iter()
            .filter(|file| !file.missing)
            .filter_map(|file| {
                let entry = entries_by_file_id.get(file.id.as_str()).copied();
                let metadata = file_info_by_hash.get(&file.sha1);
                installed_project_from_row(&file, entry, metadata)
            })
            .collect())
    }
}

fn installed_project_from_row(
    file: &InstanceFile,
    entry: Option<&ContentEntry>,
    cached: Option<&CachedFile>,
) -> Option<InstalledProject> {
    let project_id = entry
        .and_then(|entry| entry.project_id.clone())
        .or_else(|| cached.map(|file| file.project_id.clone()));
    let version_id = entry
        .and_then(|entry| entry.version_id.clone())
        .or_else(|| cached.map(|file| file.version_id.clone()));
    if project_id.is_none() && version_id.is_none() {
        return None;
    }

    Some(InstalledProject {
        relative_path: file.relative_path.clone(),
        project_id,
        version_id,
        source_kind: entry
            .map_or(ContentSourceKind::Local, |entry| entry.source_kind),
        enabled: entry.is_none_or(|entry| entry.enabled) && file.enabled,
    })
}

async fn is_shared_instance_member(
    instance_id: &str,
    pool: &SqliteClient,
) -> crate::Result<bool> {
    let Some(metadata) =
        instance_rows::get_instance_metadata_by_id(instance_id, pool).await?
    else {
        return Ok(false);
    };

    Ok(metadata
        .shared_instance
        .is_some_and(|attachment| attachment.role.is_member()))
}

impl Content {
    async fn dependency_closure(
        &self,
        root_versions: Vec<Version>,
        content_set: &ContentSet,
    ) -> crate::Result<HashMap<String, ResolvedDependency>> {
        let mut output = HashMap::new();
        let mut stack = root_versions;
        let mut visited_versions = HashSet::new();
        let mut version_cache = HashMap::new();
        let mut project_versions_cache = HashMap::new();

        while let Some(version) = stack.pop() {
            if !visited_versions.insert(version.id.clone()) {
                continue;
            }

            for dependency in &version.dependencies {
                if !is_required_dependency(dependency, content_set) {
                    continue;
                }

                let Some(dependency_version) = self
                    .resolve_dependency_version(
                        dependency,
                        content_set,
                        &mut version_cache,
                        &mut project_versions_cache,
                    )
                    .await?
                else {
                    continue;
                };
                let project_id =
                    dependency.project_id.clone().flatten().unwrap_or_else(
                        || dependency_version.project_id.clone(),
                    );
                let file_size = selected_file_size(&dependency_version)?;

                output.entry(project_id.clone()).or_insert_with(|| {
                    ResolvedDependency {
                        project_id,
                        version_id: dependency_version.id.clone(),
                        parent_version_id: version.id.clone(),
                        file_size,
                    }
                });
                stack.push(dependency_version);
            }
        }

        Ok(output)
    }
}

fn is_required_dependency(
    dependency: &Dependency,
    content_set: &ContentSet,
) -> bool {
    matches!(dependency.dependency_type, DependencyType::Required)
        && !(dependency.project_id.as_ref().and_then(Option::as_deref)
            == Some("P7dR8mSH")
            && content_set.loader.as_str() == "quilt")
}

impl Content {
    async fn resolve_dependency_version(
        &self,
        dependency: &Dependency,
        content_set: &ContentSet,
        version_cache: &mut HashMap<String, Option<Version>>,
        project_versions_cache: &mut HashMap<String, Option<Vec<Version>>>,
    ) -> crate::Result<Option<Version>> {
        if let Some(version_id) =
            dependency.version_id.as_ref().and_then(Option::as_deref)
        {
            return self.cached_version(version_id, version_cache).await;
        }

        let Some(project_id) =
            dependency.project_id.as_ref().and_then(Option::as_deref)
        else {
            return Ok(None);
        };
        let Some(mut versions) = self
            .cached_project_versions(project_id, project_versions_cache)
            .await?
        else {
            return Ok(None);
        };

        versions.sort_by_cached_key(|version| Reverse(published(version)));

        Ok(find_preferred_dependency_version(&versions, content_set))
    }

    async fn cached_version(
        &self,
        version_id: &str,
        version_cache: &mut HashMap<String, Option<Version>>,
    ) -> crate::Result<Option<Version>> {
        if !version_cache.contains_key(version_id) {
            let version = self.modrinth.version(version_id).await?;
            version_cache.insert(version_id.to_string(), version);
        }

        Ok(version_cache.get(version_id).cloned().flatten())
    }

    async fn cached_project_versions(
        &self,
        project_id: &str,
        project_versions_cache: &mut HashMap<String, Option<Vec<Version>>>,
    ) -> crate::Result<Option<Vec<Version>>> {
        if !project_versions_cache.contains_key(project_id) {
            let versions = self.modrinth.project_versions(project_id).await?;
            project_versions_cache
                .insert(project_id.to_string(), Some(versions));
        }

        Ok(project_versions_cache.get(project_id).cloned().flatten())
    }
}

fn find_preferred_dependency_version(
    versions: &[Version],
    content_set: &ContentSet,
) -> Option<Version> {
    versions
        .iter()
        .find(|version| {
            version.game_versions.contains(&content_set.game_version)
                && version
                    .loaders
                    .iter()
                    .any(|loader| loader == content_set.loader.as_str())
        })
        .or_else(|| {
            versions.iter().find(|version| {
                is_dependency_version_compatible(version, content_set)
            })
        })
        .cloned()
}

fn is_dependency_version_compatible(
    version: &Version,
    content_set: &ContentSet,
) -> bool {
    version.game_versions.contains(&content_set.game_version)
        && (version
            .loaders
            .iter()
            .any(|loader| loader == content_set.loader.as_str())
            || version.loaders.iter().any(|loader| loader == "datapack"))
}

fn selected_file_size(version: &Version) -> crate::Result<u64> {
    version
        .files
        .iter()
        .find(|file| file.primary)
        .or_else(|| version.files.first())
        .and_then(|file| u64::try_from(file.size).ok())
        .ok_or(
            ErrorKind::InputError("update version has no files".to_string())
                .into(),
        )
}

fn validate_update_project(
    downloaded: &DownloadedProjectVersion,
    project_id: &str,
) -> crate::Result<()> {
    if downloaded.project_id != project_id {
        bail!(ErrorKind::InputError(
            "cannot update content to a different Modrinth project".to_string(),
        ));
    }
    Ok(())
}
