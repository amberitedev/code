use super::Content;
use super::sync::project_type_for_file;
use super::updates::file_updates;
use crate::ErrorKind;
use crate::modrinth::{FileUpdates, environment, release_channel, team_owner};
use crate::pack::install_from::CreatePackFile;
use crate::pack::install_mrpack::record_modpack_files;
use crate::state::content_store::content_file_path;
use crate::state::instances::adapters::sqlite;
use crate::state::instances::adapters::sqlite::content_rows::EntrySides;
use crate::state::instances::{
    ContentEntry, ContentSet, ContentSourceKind, Instance,
    InstanceInstallCandidate, InstanceInstallTarget, InstanceLink,
};
use crate::state::{
    CacheBehaviour, CachedEntry, CachedFile, CachedModpackFiles, ContentFile,
    ContentItem, ContentItemOwner, ContentItemProject, ContentItemVersion,
    LinkedModpackInfo, ModLoader, OwnerType, ProjectType, ReleaseChannel,
    Sessions,
};
use crate::util::fetch::{DownloadMeta, DownloadReason, FetchSemaphore};
use anyhow::bail;
use dashmap::DashMap;
use rsfx::sql_sqlite::SqliteClient;
use std::collections::{HashMap, HashSet};

rsfx::import!({ ServerSides } from "@amberite/contracts/engine");
rsfx::import!({ Dependency, Environment, Organization, Project, TeamMember, Version, VersionV3 } from "@amberite/contracts/modrinth");

#[derive(Clone, Debug)]
pub(super) struct ResolvedContentScope {
    pub(super) instance: Instance,
    pub(super) content_set: ContentSet,
}

#[derive(Clone, Copy)]
pub(super) enum ContentReadMode {
    Indexed,
    Reconcile,
}

#[derive(Clone, Copy, Debug)]
enum ContentFilter<'a> {
    All,
    ExcludeModpack(&'a ModpackIdentifiers),
    ExcludeSourceKind {
        source_kind: ContentSourceKind,
        exclude_untracked: bool,
    },
    OnlyModpack(&'a ModpackIdentifiers),
    OnlySourceKind {
        source_kind: ContentSourceKind,
        include_untracked: bool,
    },
}

pub(crate) async fn list_content_sets(
    instance_id: &str,
    pool: &SqliteClient,
) -> crate::Result<Vec<ContentSet>> {
    let instance = sqlite::instance_rows::get_instance_by_id(instance_id, pool)
        .await?
        .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;

    Ok(
        sqlite::content_rows::get_content_sets_for_instance(&instance.id, pool)
            .await?,
    )
}

impl Content {
    pub(crate) async fn get_content_projects(
        &self,
        instance_id: &str,
        content_set_id: Option<&str>,
        cache_behaviour: Option<CacheBehaviour>,
    ) -> crate::Result<DashMap<String, ContentFile>> {
        let resolved = resolve_content_scope_with_instance(
            instance_id,
            content_set_id,
            &self.pool,
        )
        .await?;

        self.content_projects_for_scope(
            &resolved,
            cache_behaviour,
            ContentFilter::All,
        )
        .await
    }

    pub(crate) async fn get_installed_project_ids_for_instance(
        &self,
        instance_id: &str,
        content_set_id: Option<&str>,
    ) -> crate::Result<Vec<String>> {
        let projects = self
            .get_content_projects(instance_id, content_set_id, None)
            .await?;

        Ok(projects
            .into_iter()
            .filter_map(|(_, file)| {
                file.metadata.map(|metadata| metadata.project_id)
            })
            .collect::<HashSet<_>>()
            .into_iter()
            .collect())
    }
}

#[derive(sqlx::FromRow)]
struct InstanceInstallCandidateRow {
    id: String,
    name: String,
    icon_path: Option<String>,
    game_version: String,
    loader: String,
    update_channel: String,
    installed: i64,
}

pub(crate) async fn get_instance_install_candidates(
    project_id: &str,
    project_type: ProjectType,
    targets: &[InstanceInstallTarget],
    pool: &SqliteClient,
) -> crate::Result<Vec<InstanceInstallCandidate>> {
    let rows = sqlx::query_as!(
        InstanceInstallCandidateRow,
        r#"
		SELECT
			i.id,
			i.name,
			i.icon_path,
			cs.game_version,
			cs.loader,
			i.update_channel,
			CASE
				WHEN EXISTS (
					SELECT 1
					FROM instance_content_entries entry
					INNER JOIN instance_files file
						ON file.id = entry.file_id
					WHERE entry.content_set_id = cs.id
						AND entry.project_id = ?
						AND file.missing = 0
				)
					THEN 1
				ELSE 0
			END AS "installed!: i64"
		FROM instances i
		INNER JOIN instance_content_sets cs
			ON cs.id = i.applied_content_set_id
		LEFT JOIN instance_links link
			ON link.instance_id = i.id
		WHERE COALESCE(link.link_kind, 'unmanaged') NOT IN (
			'server_project',
			'server_project_modpack'
		)
		ORDER BY i.name ASC
		"#,
        project_id,
    )
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|row| {
            let loader = ModLoader::from_string(&row.loader);
            let compatible = instance_matches_targets(
                project_type,
                &row.game_version,
                loader.as_str(),
                targets,
            );

            InstanceInstallCandidate {
                id: row.id,
                name: row.name,
                icon_path: row.icon_path,
                game_version: row.game_version,
                loader,
                update_channel: ReleaseChannel::from_key(&row.update_channel),
                installed: row.installed != 0,
                compatible,
            }
        })
        .collect())
}

fn instance_matches_targets(
    project_type: ProjectType,
    game_version: &str,
    loader: &str,
    targets: &[InstanceInstallTarget],
) -> bool {
    targets.iter().any(|target| {
        target.game_version == game_version
            && (project_type != ProjectType::Mod
                || target.loader == loader
                || target.loader == "datapack")
    })
}

impl Content {
    pub(crate) async fn list_content(
        &self,
        instance_id: &str,
        content_set_id: Option<&str>,
        cache_behaviour: Option<CacheBehaviour>,
    ) -> crate::Result<Vec<ContentItem>> {
        self.list_content_inner(
            instance_id,
            content_set_id,
            cache_behaviour,
            false,
            ContentReadMode::Reconcile,
        )
        .await
    }

    pub async fn list_pack_content(
        &self,
        instance_id: &str,
    ) -> crate::Result<Vec<ContentItem>> {
        self.list_content_inner(
            instance_id,
            None,
            None,
            true,
            ContentReadMode::Reconcile,
        )
        .await
    }

    async fn list_content_inner(
        &self,
        instance_id: &str,
        content_set_id: Option<&str>,
        cache_behaviour: Option<CacheBehaviour>,
        packs_only: bool,
        read_mode: ContentReadMode,
    ) -> crate::Result<Vec<ContentItem>> {
        let (resolved, files) = self
            .content_scope(
                instance_id,
                content_set_id,
                cache_behaviour,
                packs_only,
                read_mode,
            )
            .await?;
        self.content_files_to_content_items(
            &resolved.instance,
            resolved.content_set.loader,
            &files,
            cache_behaviour,
        )
        .await
    }

    /// The instance's content files outside its linked modpack, keyed by path.
    pub(super) async fn content_scope(
        &self,
        instance_id: &str,
        content_set_id: Option<&str>,
        cache_behaviour: Option<CacheBehaviour>,
        packs_only: bool,
        read_mode: ContentReadMode,
    ) -> crate::Result<(ResolvedContentScope, Vec<(String, ContentFile)>)> {
        let resolved = resolve_content_scope_with_instance(
            instance_id,
            content_set_id,
            &self.pool,
        )
        .await?;
        let link = sqlite::instance_rows::get_instance_link(
            &resolved.instance.id,
            &self.pool,
        )
        .await?;
        let imported_modpack_scope = is_imported_modpack_scope(&link);
        let shared_instance_scope =
            is_shared_instance_scope(&link, &resolved.instance.id, &self.pool)
                .await?;
        let linked_modpack_source_kind = linked_modpack_source_kind(&link);
        let modpack_ids = if imported_modpack_scope || shared_instance_scope {
            None
        } else {
            match linked_modpack_ids(&link) {
                Some((_, version_id)) => {
                    get_cached_modpack_identifiers(
                        &version_id,
                        &self.pool,
                        &self.api_semaphore,
                        &self.sessions,
                    )
                    .await?
                }
                None => None,
            }
        };
        let filter = if shared_instance_scope {
            ContentFilter::ExcludeSourceKind {
                source_kind: ContentSourceKind::SharedInstance,
                exclude_untracked: false,
            }
        } else if imported_modpack_scope {
            ContentFilter::ExcludeSourceKind {
                source_kind: ContentSourceKind::ImportedModpack,
                exclude_untracked: resolved.instance.install_stage
                    != crate::state::InstanceInstallStage::Installed,
            }
        } else if let Some(ids) = modpack_ids.as_ref() {
            ContentFilter::ExcludeModpack(ids)
        } else if let Some(source_kind) = linked_modpack_source_kind {
            ContentFilter::ExcludeSourceKind {
                source_kind,
                exclude_untracked: true,
            }
        } else {
            ContentFilter::All
        };
        let files = self
            .content_projects_for_scope_inner(
                &resolved,
                cache_behaviour,
                filter,
                packs_only,
                read_mode,
            )
            .await?;
        Ok((resolved, files.into_iter().collect()))
    }

    /// Reads which files the linked modpack holds, if nothing has yet: [`list_content`] takes the
    /// user's own files for the modpack's until then.
    pub(crate) async fn read_linked_modpack(
        &self,
        instance_id: &str,
    ) -> crate::Result<()> {
        let resolved =
            resolve_content_scope_with_instance(instance_id, None, &self.pool)
                .await?;
        self.linked_modpack_selection(&resolved).await.map(drop)
    }

    pub(crate) async fn list_linked_modpack_content(
        &self,
        instance_id: &str,
        content_set_id: Option<&str>,
        cache_behaviour: Option<CacheBehaviour>,
    ) -> crate::Result<Vec<ContentItem>> {
        let resolved = resolve_content_scope_with_instance(
            instance_id,
            content_set_id,
            &self.pool,
        )
        .await?;
        let Some(selection) = self.linked_modpack_selection(&resolved).await?
        else {
            return Ok(Vec::new());
        };
        let files = self
            .content_projects_for_scope_inner(
                &resolved,
                cache_behaviour,
                selection.filter(),
                false,
                ContentReadMode::Indexed,
            )
            .await?;
        let files = files.into_iter().collect::<Vec<_>>();

        self.content_files_to_content_items(
            &resolved.instance,
            resolved.content_set.loader,
            &files,
            cache_behaviour,
        )
        .await
    }

    pub(crate) async fn count_linked_modpack_content(
        &self,
        instance_id: &str,
    ) -> crate::Result<HashMap<ProjectType, u32>> {
        let resolved =
            resolve_content_scope_with_instance(instance_id, None, &self.pool)
                .await?;
        let Some(selection) = self.linked_modpack_selection(&resolved).await?
        else {
            return Ok(HashMap::new());
        };
        let filter = selection.filter();
        let files = sqlite::content_rows::get_instance_files(
            &resolved.instance.id,
            &self.pool,
        )
        .await?;
        let entries = sqlite::content_rows::get_content_entries(
            &resolved.content_set.id,
            &self.pool,
        )
        .await?;
        let entries_by_file_id = entries
            .iter()
            .filter_map(|entry| {
                entry.file_id.as_deref().map(|file_id| (file_id, entry))
            })
            .collect::<HashMap<_, _>>();
        let files = files
            .into_iter()
            .filter(|file| {
                (!file.missing || resolved.instance.kind.is_server())
                    && project_type_for_file(file).is_some()
                    && !excluded_before_lookup(
                        filter,
                        &file.sha1,
                        entries_by_file_id.get(file.id.as_str()).copied(),
                    )
            })
            .collect::<Vec<_>>();
        let file_info_by_hash = match filter {
            ContentFilter::OnlyModpack(ids) => {
                let hashes = files
                    .iter()
                    .filter(|file| !ids.hashes.contains(&file.sha1))
                    .map(|file| file.sha1.as_str())
                    .collect::<Vec<_>>();
                CachedEntry::get_cached_file_many(&hashes, &self.pool)
                    .await?
                    .into_iter()
                    .map(|file| (file.hash.clone(), file))
                    .collect::<HashMap<_, _>>()
            }
            _ => HashMap::new(),
        };

        let mut counts = HashMap::new();
        for file in &files {
            if let ContentFilter::OnlyModpack(ids) = filter
                && !ids.is_modpack_file(
                    &file.sha1,
                    file_info_by_hash.get(&file.sha1),
                    entries_by_file_id
                        .get(file.id.as_str())
                        .and_then(|entry| entry.project_id.as_deref()),
                )
            {
                continue;
            }
            if let Some(project_type) = project_type_for_file(file) {
                *counts.entry(project_type).or_insert(0) += 1;
            }
        }

        Ok(counts)
    }
}

enum LinkedModpackSelection {
    SourceKind {
        source_kind: ContentSourceKind,
        include_untracked: bool,
    },
    Identifiers(ModpackIdentifiers),
}

impl LinkedModpackSelection {
    fn filter(&self) -> ContentFilter<'_> {
        match self {
            Self::SourceKind {
                source_kind,
                include_untracked,
            } => ContentFilter::OnlySourceKind {
                source_kind: *source_kind,
                include_untracked: *include_untracked,
            },
            Self::Identifiers(ids) => ContentFilter::OnlyModpack(ids),
        }
    }
}

impl Content {
    async fn linked_modpack_selection(
        &self,
        resolved: &ResolvedContentScope,
    ) -> crate::Result<Option<LinkedModpackSelection>> {
        let link = sqlite::instance_rows::get_instance_link(
            &resolved.instance.id,
            &self.pool,
        )
        .await?;
        let shared_instance_scope =
            is_shared_instance_scope(&link, &resolved.instance.id, &self.pool)
                .await?;
        if shared_instance_scope || is_imported_modpack_scope(&link) {
            return Ok(Some(LinkedModpackSelection::SourceKind {
                source_kind: if shared_instance_scope {
                    ContentSourceKind::SharedInstance
                } else {
                    ContentSourceKind::ImportedModpack
                },
                include_untracked: !shared_instance_scope
                    && resolved.instance.install_stage
                        != crate::state::InstanceInstallStage::Installed,
            }));
        }

        let Some((_, version_id)) = linked_modpack_ids(&link) else {
            return Ok(None);
        };
        match self
            .get_modpack_identifiers(
                &version_id,
                &resolved.content_set,
                &self.pool,
                &self.api_semaphore,
                &self.sessions,
            )
            .await
        {
            Ok(ids) => {
                return Ok(Some(LinkedModpackSelection::Identifiers(ids)));
            }
            Err(err) => {
                tracing::warn!("Failed to fetch modpack identifiers: {}", err);
            }
        }

        Ok(linked_modpack_source_kind(&link).map(|source_kind| {
            LinkedModpackSelection::SourceKind {
                source_kind,
                include_untracked: true,
            }
        }))
    }

    pub(crate) async fn get_linked_modpack_info(
        &self,
        instance_id: &str,
        content_set_id: Option<&str>,
        cache_behaviour: Option<CacheBehaviour>,
    ) -> crate::Result<Option<LinkedModpackInfo>> {
        let resolved = resolve_content_scope_with_instance(
            instance_id,
            content_set_id,
            &self.pool,
        )
        .await?;
        let Some((project_id, version_id)) =
            linked_modpack_ids_for_instance(&resolved.instance.id, &self.pool)
                .await?
        else {
            return Ok(None);
        };
        let modrinth = self
            .modrinth
            .fresh_if(cache_behaviour == Some(CacheBehaviour::Bypass));
        let (project, version) = tokio::try_join!(
            modrinth.project(&project_id),
            modrinth.version(&version_id),
        )?;
        let version_project_id = version
            .as_ref()
            .filter(|version| version.project_id != project_id)
            .map(|version| version.project_id.clone());
        let project = if let Some(version_project_id) = version_project_id {
            modrinth.project(&version_project_id).await?.or(project)
        } else {
            project
        };
        let project =
            project.ok_or(crate::state::ContentProblem::ProjectMissing)?;
        let owner = if let Some(org_id) = project.organization.clone().flatten()
        {
            let org = modrinth.organization(&org_id).await?;
            org.map(|org| ContentItemOwner {
                id: org.id,
                name: org.name,
                avatar_url: org.icon_url.flatten(),
                owner_type: OwnerType::Organization,
            })
        } else {
            let team = modrinth.team(&project.team).await?;
            team_owner(&team).map(|member| ContentItemOwner {
                id: member.user.id.clone(),
                name: member.user.username.clone(),
                avatar_url: member.user.avatar_url.clone().flatten(),
                owner_type: OwnerType::User,
            })
        };
        let update_version = match &version {
            Some(version) => {
                self.linked_modpack_update(
                    version,
                    resolved.instance.update_channel,
                    cache_behaviour,
                )
                .await?
            }
            None => None,
        };
        let update_version_id = update_version
            .as_ref()
            .map(|update_version| update_version.id.clone());
        let has_update = update_version.is_some();

        Ok(Some(LinkedModpackInfo {
            project,
            version,
            owner,
            has_update,
            update_version_id,
            update_version,
        }))
    }

    pub(crate) async fn dependencies_to_content_items(
        &self,
        dependencies: &[Dependency],
        cache_behaviour: Option<CacheBehaviour>,
    ) -> crate::Result<Vec<ContentItem>> {
        let project_ids = dependencies
            .iter()
            .filter_map(|dependency| dependency.project_id.clone().flatten())
            .collect::<HashSet<_>>();
        if project_ids.is_empty() {
            return Ok(Vec::new());
        }
        let version_ids = dependencies
            .iter()
            .filter_map(|dependency| dependency.version_id.clone().flatten())
            .collect::<HashSet<_>>();
        let meta = self
            .resolve_metadata(&project_ids, &version_ids, cache_behaviour)
            .await;
        let mut items = dependencies
            .iter()
            .filter_map(|dependency| {
                let project_id = dependency
                    .project_id
                    .as_ref()
                    .and_then(Option::as_deref)?;
                let project = meta
                    .projects
                    .iter()
                    .find(|project| project.id == project_id)?;
                let version_id =
                    dependency.version_id.as_ref().and_then(Option::as_deref);
                let version = version_id.and_then(|version_id| {
                    meta.versions
                        .iter()
                        .find(|version| version.id == version_id)
                });
                let owner =
                    resolve_owner(project, &meta.teams, &meta.organizations);
                let project_type =
                    project_type_from_api_name(&project.project_type);

                Some(ContentItem {
                    synced_pack: None,
                    server: None,
                    file_name: version
                        .and_then(|version| version.files.first())
                        .map(|file| file.filename.clone())
                        .unwrap_or_else(|| {
                            format!(
                                "{}.jar",
                                project
                                    .slug
                                    .as_ref()
                                    .and_then(Option::as_deref)
                                    .unwrap_or(&project.id)
                            )
                        }),
                    file_path: String::new(),
                    id: String::new(),
                    size: version
                        .and_then(|version| version.files.first())
                        .and_then(|file| u64::try_from(file.size).ok())
                        .unwrap_or(0),
                    enabled: true,
                    locked: false,
                    project_type,
                    project: Some(content_item_project(project)),
                    version: version.map(|version| ContentItemVersion {
                        id: version.id.clone(),
                        version_number: version.version_number.clone(),
                        file_name: version
                            .files
                            .first()
                            .map(|file| file.filename.clone())
                            .unwrap_or_default(),
                        date_published: Some(version.date_published.clone()),
                    }),
                    environment: resolve_environment(
                        version_id,
                        &meta.versions_v3,
                    ),
                    owner,
                    has_update: false,
                    update_version_id: None,
                    date_added: None,
                    source_kind: None,
                    embedded_metadata: None,
                })
            })
            .collect::<Vec<_>>();
        sort_content_items(&mut items);

        Ok(items)
    }
}

async fn resolve_content_scope_with_instance(
    instance_id: &str,
    content_set_id: Option<&str>,
    pool: &SqliteClient,
) -> crate::Result<ResolvedContentScope> {
    let instance = sqlite::instance_rows::get_instance_by_id(instance_id, pool)
        .await?
        .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    let content_set = match content_set_id {
        Some(content_set_id) => {
            let content_set =
                sqlite::content_rows::get_content_set(content_set_id, pool)
                    .await?
                    .ok_or(ErrorKind::InputError(format!(
                        "unknown content set {content_set_id}"
                    )))?;

            if content_set.instance_id != instance.id {
                bail!(ErrorKind::InputError(format!(
                    "content set {content_set_id} does not belong to instance {}",
                    instance.id
                )));
            }

            content_set
        }
        None => {
            sqlite::content_rows::get_applied_content_set(&instance.id, pool)
                .await?
                .ok_or(ErrorKind::InputError(format!(
                    "instance {} has no applied content set",
                    instance.id
                )))?
        }
    };

    Ok(ResolvedContentScope {
        instance,
        content_set,
    })
}

impl Content {
    async fn content_projects_for_scope(
        &self,
        resolved: &ResolvedContentScope,
        cache_behaviour: Option<CacheBehaviour>,
        filter: ContentFilter<'_>,
    ) -> crate::Result<DashMap<String, ContentFile>> {
        self.content_projects_for_scope_inner(
            resolved,
            cache_behaviour,
            filter,
            false,
            ContentReadMode::Reconcile,
        )
        .await
    }

    async fn content_projects_for_scope_inner(
        &self,
        resolved: &ResolvedContentScope,
        cache_behaviour: Option<CacheBehaviour>,
        filter: ContentFilter<'_>,
        packs_only: bool,
        read_mode: ContentReadMode,
    ) -> crate::Result<DashMap<String, ContentFile>> {
        let mut files = match read_mode {
            ContentReadMode::Indexed => {
                sqlite::content_rows::get_instance_files(
                    &resolved.instance.id,
                    &self.pool,
                )
                .await?
            }
            ContentReadMode::Reconcile => {
                self.sync_instance_content_files(&resolved.instance).await?
            }
        };
        if packs_only {
            files.retain(|file| {
                matches!(
                    project_type_for_file(file),
                    Some(ProjectType::ResourcePack | ProjectType::DataPack),
                )
            });
        }
        let entries = sqlite::content_rows::get_content_entries(
            &resolved.content_set.id,
            &self.pool,
        )
        .await?;
        let entries_by_file_id = entries
            .iter()
            .filter_map(|entry| {
                entry.file_id.as_deref().map(|file_id| (file_id, entry))
            })
            .collect::<HashMap<_, _>>();
        let locked_file_ids =
            sqlite::content_rows::get_locked_instance_file_ids(
                &resolved.instance.id,
                &self.pool,
            )
            .await?;
        // On a server, a missing file is a client-only file of the pack, listed as not installed.
        files.retain(|file| {
            (!file.missing || resolved.instance.kind.is_server())
                && project_type_for_file(file).is_some()
                && !excluded_before_lookup(
                    filter,
                    &file.sha1,
                    entries_by_file_id.get(file.id.as_str()).copied(),
                )
        });
        let hashes = files
            .iter()
            .map(|file| file.sha1.as_str())
            .collect::<Vec<_>>();
        let file_info = CachedEntry::get_file_many(
            &hashes,
            cache_behaviour,
            &self.pool,
            &self.api_semaphore,
            &self.sessions,
        )
        .await?;
        let file_info_by_hash = file_info
            .into_iter()
            .map(|file| (file.hash.clone(), file))
            .collect::<HashMap<_, _>>();
        let installed_channels = if packs_only {
            HashMap::new()
        } else {
            self.get_installed_update_channels(
                &file_info_by_hash,
                cache_behaviour,
            )
            .await
        };
        let update_files = files
            .iter()
            .filter(|_| !packs_only)
            .filter(|file| file_info_by_hash.contains_key(&file.sha1))
            .filter_map(|file| {
                let project_type = project_type_for_file(file)?;
                let channel = resolved.instance.update_channel.least_stable(
                    installed_channels
                        .get(&file.sha1)
                        .copied()
                        .unwrap_or(resolved.instance.update_channel),
                );
                Some(file_updates(
                    &file.sha1,
                    project_type,
                    channel,
                    &resolved.content_set.game_version,
                    resolved.content_set.loader.as_str(),
                ))
            })
            .collect::<Vec<_>>();
        // Listing asks Modrinth for updates only when told to; otherwise it shows what was found last.
        let mut updates_by_hash = if matches!(
            cache_behaviour,
            Some(CacheBehaviour::MustRevalidate | CacheBehaviour::Bypass)
        ) {
            or_offline(
                self.modrinth
                    .fresh_if(cache_behaviour == Some(CacheBehaviour::Bypass))
                    .updates(&update_files)
                    .await,
            )
        } else {
            self.modrinth.stored_updates(&update_files).await?
        };
        let output = DashMap::new();

        for file in files {
            let Some(project_type) = project_type_for_file(&file) else {
                continue;
            };
            let metadata = file_info_by_hash.get(&file.sha1).cloned();
            let entry = entries_by_file_id.get(file.id.as_str()).copied();
            let entry_project_id =
                entry.and_then(|entry| entry.project_id.as_deref());

            match filter {
                ContentFilter::ExcludeModpack(ids)
                    if ids.is_modpack_file(
                        &file.sha1,
                        metadata.as_ref(),
                        entry_project_id,
                    ) =>
                {
                    continue;
                }
                ContentFilter::OnlyModpack(ids)
                    if !ids.is_modpack_file(
                        &file.sha1,
                        metadata.as_ref(),
                        entry_project_id,
                    ) =>
                {
                    continue;
                }
                _ => {}
            }

            let update_version_id = metadata.as_ref().and_then(|metadata| {
                let project_id = entry
                    .and_then(|entry| entry.project_id.as_deref())
                    .unwrap_or(&metadata.project_id);
                if metadata.project_id != project_id {
                    return None;
                }
                let versions =
                    updates_by_hash.remove(&file.sha1).unwrap_or_default();
                if versions
                    .iter()
                    .any(|version| version.id == metadata.version_id)
                {
                    return None;
                }
                versions
                    .into_iter()
                    .find(|version| version.project_id == project_id)
                    .map(|version| version.id)
            });

            output.insert(
                file.relative_path.clone(),
                ContentFile {
                    on_disk_path: content_file_path(&file),
                    update_version_id,
                    hash: file.sha1,
                    file_name: file.file_name,
                    enabled: entry.map_or(file.enabled, |entry| {
                        entry.enabled && file.enabled
                    }),
                    locked: locked_file_ids.contains(&file.id),
                    size: file.size,
                    metadata: file_metadata_from_entry_or_cache(
                        entry, metadata,
                    ),
                    project_type,
                    source_kind: entry.map(|entry| entry.source_kind),
                },
            );
        }

        Ok(output)
    }
}

/// Whether `source` placed the entry. A share made from a modpack brings that pack's files too.
fn provides(source: ContentSourceKind, entry: &ContentEntry) -> bool {
    entry.source_kind == source
        || (source == ContentSourceKind::SharedInstance
            && entry.source_kind == ContentSourceKind::ModrinthModpack)
}

fn excluded_before_lookup(
    filter: ContentFilter<'_>,
    hash: &str,
    entry: Option<&ContentEntry>,
) -> bool {
    match filter {
        ContentFilter::All | ContentFilter::OnlyModpack(_) => false,
        ContentFilter::ExcludeModpack(ids) => ids.is_modpack_file(
            hash,
            None,
            entry.and_then(|entry| entry.project_id.as_deref()),
        ),
        ContentFilter::ExcludeSourceKind {
            source_kind,
            exclude_untracked,
        } => {
            entry.is_some_and(|entry| provides(source_kind, entry))
                || (exclude_untracked && entry.is_none())
        }
        ContentFilter::OnlySourceKind {
            source_kind,
            include_untracked,
        } => {
            !(entry.is_some_and(|entry| provides(source_kind, entry))
                || include_untracked && entry.is_none())
        }
    }
}

impl Content {
    async fn get_installed_update_channels(
        &self,
        file_info_by_hash: &HashMap<String, CachedFile>,
        cache_behaviour: Option<CacheBehaviour>,
    ) -> HashMap<String, ReleaseChannel> {
        let version_ids = file_info_by_hash
            .values()
            .map(|file| file.version_id.as_str())
            .collect::<HashSet<_>>();
        if version_ids.is_empty() {
            return HashMap::new();
        }
        let version_id_refs = version_ids.iter().copied().collect::<Vec<_>>();
        let versions = or_offline(
            self.modrinth
                .fresh_if(cache_behaviour == Some(CacheBehaviour::Bypass))
                .versions(&version_id_refs)
                .await,
        );
        let channels_by_version_id = versions
            .into_iter()
            .map(|version| (version.id, release_channel(&version.version_type)))
            .collect::<HashMap<_, _>>();

        file_info_by_hash
            .iter()
            .filter_map(|(hash, file)| {
                channels_by_version_id
                    .get(&file.version_id)
                    .copied()
                    .map(|channel| (hash.clone(), channel))
            })
            .collect()
    }

    async fn content_files_to_content_items(
        &self,
        instance: &Instance,
        loader: ModLoader,
        files: &[(String, ContentFile)],
        cache_behaviour: Option<CacheBehaviour>,
    ) -> crate::Result<Vec<ContentItem>> {
        let project_ids = files
            .iter()
            .filter_map(|(_, file)| {
                file.metadata
                    .as_ref()
                    .map(|metadata| metadata.project_id.clone())
            })
            .collect::<HashSet<_>>();
        let version_ids = files
            .iter()
            .filter_map(|(_, file)| {
                file.metadata
                    .as_ref()
                    .map(|metadata| metadata.version_id.clone())
            })
            .collect::<HashSet<_>>();
        let meta = self
            .resolve_metadata(&project_ids, &version_ids, cache_behaviour)
            .await;
        let embedded_metadata = self
            .resolve_embedded_content_metadata(instance, loader, files)
            .await?;
        let modification_times =
            self.modification_times(instance, files).await?;
        let mut items = files
            .iter()
            .enumerate()
            .map(|(index, (path, file))| {
                let project = file.metadata.as_ref().and_then(|metadata| {
                    meta.projects
                        .iter()
                        .find(|project| project.id == metadata.project_id)
                });
                let version = file.metadata.as_ref().and_then(|metadata| {
                    meta.versions
                        .iter()
                        .find(|version| version.id == metadata.version_id)
                });
                let owner = project.and_then(|project| {
                    resolve_owner(project, &meta.teams, &meta.organizations)
                });

                ContentItem {
                    synced_pack: None,
                    server: None,
                    file_name: file.file_name.clone(),
                    file_path: path.clone(),
                    id: file.hash.clone(),
                    size: file.size,
                    enabled: file.enabled,
                    locked: file.locked,
                    project_type: file.project_type,
                    project: project.map(content_item_project),
                    version: version.map(|version| ContentItemVersion {
                        id: version.id.clone(),
                        version_number: version.version_number.clone(),
                        file_name: file.file_name.clone(),
                        date_published: Some(version.date_published.clone()),
                    }),
                    environment: resolve_environment(
                        file.metadata
                            .as_ref()
                            .map(|metadata| metadata.version_id.as_str()),
                        &meta.versions_v3,
                    ),
                    owner,
                    has_update: file.update_version_id.is_some(),
                    update_version_id: file.update_version_id.clone(),
                    date_added: modification_times[index].clone(),
                    source_kind: file.source_kind,
                    embedded_metadata: embedded_metadata
                        .get(&file.hash)
                        .cloned(),
                }
            })
            .collect::<Vec<_>>();
        if let Some(sides) = self.server_sides(instance).await? {
            for item in &mut items {
                item.server = Some(sides.of(&item.file_path, item.enabled));
                item.enabled = sides.enabled(&item.file_path, item.enabled);
            }
        }
        sort_content_items(&mut items);

        Ok(items)
    }

    /// When each file last changed on disk, in the order of `files`.
    pub(super) async fn modification_times(
        &self,
        instance: &Instance,
        files: &[(String, ContentFile)],
    ) -> crate::Result<Vec<Option<String>>> {
        let instance_path =
            self.directories.instances_dir().join(&instance.path);
        let paths = files
            .iter()
            .map(|(_, file)| instance_path.join(&file.on_disk_path))
            .collect::<Vec<_>>();
        Ok(tokio::task::spawn_blocking(move || {
            paths
                .iter()
                .map(|path| {
                    std::fs::metadata(path)
                        .and_then(|metadata| metadata.modified())
                        .ok()
                        .map(|time| {
                            chrono::DateTime::<chrono::Utc>::from(time)
                                .to_rfc3339()
                        })
                })
                .collect()
        })
        .await?)
    }
}

/// Where a server's addons run; `None` for a player's instance.
pub(super) struct Sides {
    recorded: HashMap<String, EntrySides>,
    skipped: HashSet<String>,
}

impl Content {
    pub(super) async fn server_sides(
        &self,
        instance: &Instance,
    ) -> crate::Result<Option<Sides>> {
        if instance.kind.is_client() {
            return Ok(None);
        }
        let recorded =
            sqlite::content_rows::tracked_files(&self.pool, &instance.id)
                .await?
                .into_iter()
                .map(|(row, sides)| (row.relative_path, sides))
                .collect();
        let skipped =
            sqlite::content_rows::skipped_files(&self.pool, &instance.id)
                .await?
                .into_iter()
                .map(|file| file.relative_path)
                .collect();
        Ok(Some(Sides { recorded, skipped }))
    }
}

impl Sides {
    /// Whether the addon is on for any side. One off for the server alone is `.disabled` on
    /// disk, though it is on.
    pub(super) fn enabled(&self, path: &str, on_disk: bool) -> bool {
        on_disk
            || self
                .recorded
                .get(path)
                .is_some_and(|sides| sides.enabled && sides.off_for_server())
    }

    pub(super) fn of(&self, path: &str, enabled: bool) -> ServerSides {
        let recorded = self.recorded.get(path);
        let installed = !self.skipped.contains(path);
        ServerSides {
            disabled_server: !installed
                || (!enabled
                    && recorded.is_some_and(EntrySides::off_for_server)),
            disabled_player: recorded.is_some_and(|sides| {
                sides.client_requirement
                    == crate::state::ContentRequirement::Unsupported
            }),
            sides_unlocked: recorded.is_some_and(|sides| sides.unlocked),
            server_override: recorded
                .is_some_and(|sides| sides.server_override),
            installed,
        }
    }
}

struct ResolvedMetadata {
    projects: Vec<Project>,
    versions: Vec<Version>,
    versions_v3: Vec<VersionV3>,
    teams: Vec<Vec<TeamMember>>,
    organizations: Vec<Organization>,
}

impl Content {
    /// What Modrinth says about the projects and versions, as far as it can be reached.
    async fn resolve_metadata(
        &self,
        project_ids: &HashSet<String>,
        version_ids: &HashSet<String>,
        cache_behaviour: Option<CacheBehaviour>,
    ) -> ResolvedMetadata {
        let modrinth = self
            .modrinth
            .fresh_if(cache_behaviour == Some(CacheBehaviour::Bypass));
        let project_ids =
            project_ids.iter().map(String::as_str).collect::<Vec<_>>();
        let version_ids =
            version_ids.iter().map(String::as_str).collect::<Vec<_>>();
        let (projects, versions, versions_v3) = tokio::join!(
            modrinth.projects(&project_ids),
            modrinth.versions(&version_ids),
            modrinth.versions_v3(&version_ids),
        );
        let projects = or_offline(projects);
        let team_ids = projects
            .iter()
            .map(|project| project.team.as_str())
            .collect::<HashSet<_>>()
            .into_iter()
            .collect::<Vec<_>>();
        let org_ids = projects
            .iter()
            .filter_map(|project| {
                project.organization.as_ref().and_then(Option::as_deref)
            })
            .collect::<HashSet<_>>()
            .into_iter()
            .collect::<Vec<_>>();
        let (teams, organizations) = tokio::join!(
            modrinth.teams(&team_ids),
            modrinth.organizations(&org_ids),
        );
        ResolvedMetadata {
            versions: or_offline(versions),
            versions_v3: or_offline(versions_v3),
            teams: or_offline(teams),
            organizations: or_offline(organizations),
            projects,
        }
    }
}

fn resolve_environment(
    version_id: Option<&str>,
    versions: &[VersionV3],
) -> Option<Environment> {
    let version_id = version_id?;
    versions
        .iter()
        .find(|version| version.id == version_id)
        .and_then(environment)
}

fn resolve_owner(
    project: &Project,
    teams: &[Vec<TeamMember>],
    organizations: &[Organization],
) -> Option<ContentItemOwner> {
    if let Some(org_id) =
        project.organization.as_ref().and_then(Option::as_deref)
    {
        organizations
            .iter()
            .find(|organization| organization.id == org_id)
            .map(|organization| ContentItemOwner {
                id: organization.id.clone(),
                name: organization.name.clone(),
                avatar_url: organization.icon_url.clone().flatten(),
                owner_type: OwnerType::Organization,
            })
    } else {
        teams
            .iter()
            .find(|team| {
                team.first()
                    .is_some_and(|member| member.team_id == project.team)
            })
            .and_then(|team| team_owner(team))
            .map(|member| ContentItemOwner {
                id: member.user.id.clone(),
                name: member.user.username.clone(),
                avatar_url: member.user.avatar_url.clone().flatten(),
                owner_type: OwnerType::User,
            })
    }
}

fn content_item_project(project: &Project) -> ContentItemProject {
    ContentItemProject {
        id: project.id.clone(),
        slug: project.slug.clone().flatten(),
        title: project.title.clone(),
        icon_url: project.icon_url.clone().flatten(),
        license: project.license.clone(),
        categories: project.categories.clone(),
        additional_categories: project.additional_categories.clone(),
    }
}

fn file_metadata_from_entry_or_cache(
    entry: Option<&ContentEntry>,
    cached: Option<CachedFile>,
) -> Option<crate::state::FileMetadata> {
    let project_id = entry
        .and_then(|entry| entry.project_id.clone())
        .or_else(|| cached.as_ref().map(|file| file.project_id.clone()))?;
    let version_id = entry
        .and_then(|entry| entry.version_id.clone())
        .or_else(|| cached.as_ref().map(|file| file.version_id.clone()))?;

    Some(crate::state::FileMetadata {
        project_id,
        version_id,
    })
}

/// Whether a share provides the instance's content. An owner's install of their own share is
/// theirs to change, so its content lists like any other.
async fn is_shared_instance_scope(
    link: &InstanceLink,
    instance_id: &str,
    pool: &SqliteClient,
) -> crate::Result<bool> {
    if !matches!(link, InstanceLink::SharedInstance { .. }) {
        return Ok(false);
    }
    let metadata =
        sqlite::instance_rows::get_instance_metadata_by_id(instance_id, pool)
            .await?;
    Ok(metadata
        .and_then(|metadata| metadata.shared_instance)
        .is_none_or(|attachment| attachment.role.is_member()))
}

fn is_imported_modpack_scope(link: &InstanceLink) -> bool {
    matches!(link, InstanceLink::ImportedModpack { .. })
}

async fn linked_modpack_ids_for_instance(
    instance_id: &str,
    pool: &SqliteClient,
) -> crate::Result<Option<(String, String)>> {
    let link =
        sqlite::instance_rows::get_instance_link(instance_id, pool).await?;
    Ok(linked_modpack_ids(&link))
}

fn linked_modpack_ids(link: &InstanceLink) -> Option<(String, String)> {
    match link {
        InstanceLink::ModrinthModpack {
            project_id,
            version_id,
        } => Some((project_id.clone(), version_id.clone())),
        InstanceLink::ServerProjectModpack {
            content_project_id,
            content_version_id,
            ..
        } => Some((content_project_id.clone(), content_version_id.clone())),
        InstanceLink::ImportedModpack {
            project_id: Some(project_id),
            version_id: Some(version_id),
            ..
        } => Some((project_id.clone(), version_id.clone())),
        InstanceLink::SharedInstance {
            modpack_project_id: Some(project_id),
            modpack_version_id: Some(version_id),
        } => Some((project_id.clone(), version_id.clone())),
        _ => None,
    }
}

fn linked_modpack_source_kind(
    link: &InstanceLink,
) -> Option<ContentSourceKind> {
    match link {
        InstanceLink::ModrinthModpack { .. } => {
            Some(ContentSourceKind::ModrinthModpack)
        }
        InstanceLink::ServerProjectModpack { .. } => {
            Some(ContentSourceKind::ServerProject)
        }
        InstanceLink::SharedInstance {
            modpack_project_id: Some(_),
            modpack_version_id: Some(_),
        } => Some(ContentSourceKind::ModrinthModpack),
        _ => None,
    }
}

impl Content {
    /// The newest version of the modpack's project after `installed_version`. Listing asks Modrinth
    /// only when told to; otherwise it answers with what was found last.
    async fn linked_modpack_update(
        &self,
        installed_version: &Version,
        preferred_update_channel: ReleaseChannel,
        cache_behaviour: Option<CacheBehaviour>,
    ) -> crate::Result<Option<Version>> {
        let Some(hash) = installed_version
            .files
            .iter()
            .find(|file| file.primary)
            .or_else(|| installed_version.files.first())
            .and_then(|file| file.hashes.get("sha1"))
        else {
            return Ok(None);
        };
        let files = [FileUpdates {
            hash: hash.clone(),
            loaders: Vec::new(),
            channel: preferred_update_channel
                .least_stable(release_channel(&installed_version.version_type)),
            game_version: String::new(),
        }];
        let mut updates = if matches!(
            cache_behaviour,
            Some(CacheBehaviour::MustRevalidate | CacheBehaviour::Bypass)
        ) {
            self.modrinth
                .fresh_if(cache_behaviour == Some(CacheBehaviour::Bypass))
                .updates(&files)
                .await?
        } else {
            self.modrinth.stored_updates(&files).await?
        };
        Ok(updates
            .remove(hash)
            .unwrap_or_default()
            .into_iter()
            .find(|update| update.project_id == installed_version.project_id))
    }

    pub(crate) async fn refresh_linked_modpack_update(
        &self,
        instance_id: &str,
    ) -> crate::Result<()> {
        let Some(instance) =
            sqlite::instance_rows::get_instance_by_id(instance_id, &self.pool)
                .await?
        else {
            return Ok(());
        };
        let Some((_, version_id)) =
            linked_modpack_ids_for_instance(instance_id, &self.pool).await?
        else {
            return Ok(());
        };
        let Some(version) = self.modrinth.version(&version_id).await? else {
            return Ok(());
        };
        self.linked_modpack_update(
            &version,
            instance.update_channel,
            Some(CacheBehaviour::Bypass),
        )
        .await?;
        Ok(())
    }
}

#[derive(Clone, Debug)]
struct ModpackIdentifiers {
    hashes: HashSet<String>,
    project_ids: HashSet<String>,
}

impl From<CachedModpackFiles> for ModpackIdentifiers {
    fn from(files: CachedModpackFiles) -> Self {
        Self {
            hashes: files.file_hashes.into_iter().collect(),
            project_ids: files.project_ids.into_iter().collect(),
        }
    }
}

impl ModpackIdentifiers {
    fn is_modpack_file(
        &self,
        hash: &str,
        file: Option<&CachedFile>,
        entry_project_id: Option<&str>,
    ) -> bool {
        self.hashes.contains(hash)
            || entry_project_id
                .is_some_and(|project_id| self.project_ids.contains(project_id))
            || file
                .is_some_and(|file| self.project_ids.contains(&file.project_id))
    }
}

async fn get_cached_modpack_identifiers(
    version_id: &str,
    pool: &SqliteClient,
    fetch_semaphore: &FetchSemaphore,
    sessions: &Sessions,
) -> crate::Result<Option<ModpackIdentifiers>> {
    let cached = CachedEntry::get_modpack_files(
        version_id,
        pool,
        fetch_semaphore,
        sessions,
    )
    .await?;
    Ok(cached.map(ModpackIdentifiers::from))
}

impl Content {
    async fn get_modpack_identifiers(
        &self,
        version_id: &str,
        content_set: &ContentSet,
        pool: &SqliteClient,
        fetch_semaphore: &FetchSemaphore,
        sessions: &Sessions,
    ) -> crate::Result<ModpackIdentifiers> {
        if let Some(mut cached) = CachedEntry::get_modpack_files(
            version_id,
            pool,
            fetch_semaphore,
            sessions,
        )
        .await?
        {
            if !cached.project_ids.is_empty() {
                return Ok(cached.into());
            }

            let hash_refs = cached
                .file_hashes
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>();
            let files = CachedEntry::get_file_many(
                &hash_refs,
                None,
                pool,
                fetch_semaphore,
                sessions,
            )
            .await?;
            cached.project_ids = files
                .into_iter()
                .map(|file| file.project_id)
                .collect::<HashSet<_>>()
                .into_iter()
                .collect();
            CachedEntry::cache_modpack_files(cached.clone(), pool).await?;
            return Ok(cached.into());
        }

        let version = self.modrinth.version(version_id).await?.ok_or(
            ErrorKind::InputError(format!(
                "modpack version {version_id} not found"
            )),
        )?;
        let primary_file = version
            .files
            .iter()
            .find(|file| file.primary)
            .or_else(|| version.files.first())
            .ok_or(ErrorKind::InputError(format!(
                "no files found for modpack version {version_id}"
            )))?;
        let download_meta = DownloadMeta {
            reason: DownloadReason::Modpack,
            game_version: content_set.game_version.clone(),
            loader: content_set.loader.as_str().to_string(),
            dependent_on: Some(version_id.to_string()),
        };
        let mrpack_file = self
            .download(
                &[&primary_file.url],
                primary_file.hashes.get("sha512").map(String::as_str),
                u64::try_from(primary_file.size).ok(),
                Some(&download_meta),
                None,
            )
            .await?;
        record_modpack_files(
            version_id,
            &CreatePackFile::Downloaded(mrpack_file),
            pool,
        )
        .await
        .map(ModpackIdentifiers::from)
    }
}

fn project_type_from_api_name(project_type: &str) -> ProjectType {
    ProjectType::from_name(project_type).unwrap_or(ProjectType::Mod)
}

fn sort_content_items(items: &mut [ContentItem]) {
    items.sort_by(|left, right| {
        let left_name = left
            .project
            .as_ref()
            .map(|project| project.title.as_str())
            .unwrap_or(&left.file_name);
        let right_name = right
            .project
            .as_ref()
            .map(|project| project.title.as_str())
            .unwrap_or(&right.file_name);

        left_name
            .to_lowercase()
            .cmp(&right_name.to_lowercase())
            .then_with(|| left.file_name.cmp(&right.file_name))
    });
}

/// Modrinth's answer, or nothing when it cannot be reached: the content list still shows what is
/// installed.
fn or_offline<T: Default>(answer: crate::Result<T>) -> T {
    answer.unwrap_or_else(|error| {
        tracing::warn!("Modrinth could not be reached: {error:#}");
        T::default()
    })
}
