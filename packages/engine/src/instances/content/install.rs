use super::Content;
use crate::ErrorKind;
use crate::modrinth::{Modrinth, published, release_channel};
use crate::state::instances::{
    ContentRequirement, ContentSourceKind, Instance, InstanceFile,
    adapters::sqlite::{content_rows, instance_rows},
};
use crate::state::{
    CacheBehaviour, DirectoryInfo, ModLoader, ProjectType, ReleaseChannel,
};
use crate::util::fetch::{self, DownloadMeta, DownloadReason};
use crate::util::io;
use anyhow::bail;
use bytes::Bytes;
use rsfx::sql_sqlite::SqliteClient;
use shared::Side;
use shared::content::install::{
    self as resolver, ContentMetadataProvider, ResolveContentRequest,
    ResolveError, resolve_content,
};
use std::path::{Path, PathBuf};

use super::change::{ContentOrigin, InstallContent};

rsfx::import!({
    ContentType, ResolutionPreferences, ResolveContentPlan, ResolvedContent
} from "@amberite/contracts/engine");
rsfx::import!({ Dependency, DependencyType, Version } from "@amberite/contracts/modrinth");

pub(crate) struct ContentScope {
    pub instance: Instance,
    pub content_set_id: String,
}

pub(crate) struct InstalledContentFile {
    pub relative_path: String,
    pub project_id: Option<String>,
    pub enabled: bool,
}

pub struct DownloadedProjectVersion {
    pub file_name: String,
    pub file: fetch::DownloadedFile,
    pub project_type: ProjectType,
    pub project_id: String,
    pub version_id: String,
}

pub struct InstanceInstallProjectRequest {
    pub project_id: String,
    pub version_id: Option<String>,
    pub content_type: ContentType,
    pub selected: ResolutionPreferences,
}

struct CachedEntryContentProvider<'a> {
    modrinth: &'a Modrinth,
    cache_behaviour: Option<CacheBehaviour>,
}

impl ContentMetadataProvider for CachedEntryContentProvider<'_> {
    async fn get_version(
        &mut self,
        version_id: &str,
    ) -> Result<Option<resolver::Version>, ResolveError> {
        let version = self
            .modrinth
            .fresh_if(self.cache_behaviour == Some(CacheBehaviour::Bypass))
            .version(version_id)
            .await
            .map_err(resolve_provider_error)?;

        Ok(version.map(version_to_resolver))
    }

    async fn get_project_versions(
        &mut self,
        project_id: &str,
    ) -> Result<Vec<resolver::Version>, ResolveError> {
        let versions = self
            .modrinth
            .fresh_if(self.cache_behaviour == Some(CacheBehaviour::Bypass))
            .project_versions(project_id)
            .await
            .map_err(resolve_provider_error)?;

        Ok(versions.into_iter().map(version_to_resolver).collect())
    }
}

fn resolve_provider_error(error: crate::Error) -> ResolveError {
    ResolveError::Provider(error.to_string())
}

/// The resolver's error stays in the chain, for the caller to tell a missing project from a
/// missing version.
fn resolver_error(error: ResolveError) -> crate::Error {
    crate::Error::from(crate::ErrorKind::InputError(error.to_string()))
        .context(error)
}

fn version_to_resolver(version: Version) -> resolver::Version {
    resolver::Version {
        date_published: published(&version),
        id: version.id,
        project_id: version.project_id,
        version_type: release_channel_to_resolver(release_channel(
            &version.version_type,
        )),
        dependencies: version
            .dependencies
            .into_iter()
            .map(dependency_to_resolver)
            .collect(),
        game_versions: version.game_versions,
        loaders: version.loaders,
    }
}

fn release_channel_to_resolver(
    channel: ReleaseChannel,
) -> resolver::VersionType {
    match channel {
        ReleaseChannel::Release => resolver::VersionType::Release,
        ReleaseChannel::Beta => resolver::VersionType::Beta,
        ReleaseChannel::Alpha => resolver::VersionType::Alpha,
    }
}

fn dependency_to_resolver(dependency: Dependency) -> resolver::Dependency {
    resolver::Dependency {
        version_id: dependency.version_id.flatten(),
        project_id: dependency.project_id.flatten(),
        file_name: dependency.file_name.flatten(),
        dependency_type: match dependency.dependency_type {
            DependencyType::Required => resolver::DependencyType::Required,
            DependencyType::Optional => resolver::DependencyType::Optional,
            DependencyType::Incompatible => {
                resolver::DependencyType::Incompatible
            }
            DependencyType::Embedded => resolver::DependencyType::Embedded,
        },
    }
}

/// Leaves the versions to the instance's own.
pub fn no_preferences() -> ResolutionPreferences {
    ResolutionPreferences {
        game_versions: Vec::new(),
        loaders: Vec::new(),
    }
}

fn target_preferences(
    game_version: String,
    loader: ModLoader,
    content_type: &ContentType,
) -> ResolutionPreferences {
    let loader = match content_type {
        ContentType::Datapack => "datapack".to_string(),
        ContentType::Resourcepack => "minecraft".to_string(),
        ContentType::Shader => "iris".to_string(),
        _ => loader.as_str().to_string(),
    };

    ResolutionPreferences {
        game_versions: vec![game_version],
        loaders: vec![loader],
    }
}

impl Content {
    pub async fn resolve_install_plan(
        &self,
        instance_id: &str,
        request: InstanceInstallProjectRequest,
    ) -> crate::Result<ResolveContentPlan> {
        let instance =
            instance_rows::get_instance_by_id(instance_id, &self.pool)
                .await?
                .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
        let content_set =
            content_rows::get_applied_content_set(instance_id, &self.pool)
                .await?
                .ok_or(ErrorKind::InputError(format!(
                    "instance {instance_id} has no applied content set"
                )))?;
        let existing_project_ids = self
            .get_installed_project_ids_for_instance(instance_id, None)
            .await?;
        let provider = CachedEntryContentProvider {
            modrinth: &self.modrinth,
            cache_behaviour: Some(CacheBehaviour::MustRevalidate),
        };
        let request = ResolveContentRequest {
            project_id: request.project_id,
            version_id: request.version_id,
            target: target_preferences(
                content_set.game_version,
                content_set.loader,
                &request.content_type,
            ),
            content_type: request.content_type,
            selected: request.selected,
            existing_project_ids,
            update_channel: Some(release_channel_to_resolver(
                instance.update_channel,
            )),
        };

        resolve_content(provider, request)
            .await
            .map_err(resolver_error)
    }

    pub(crate) async fn install_resolved_content_plan(
        &self,
        instance_id: &str,
        plan: &ResolveContentPlan,
    ) -> crate::Result<Vec<String>> {
        let mut paths = vec![
            self.add_resolved_content(
                instance_id,
                &plan.primary,
                DownloadReason::Standalone,
            )
            .await?,
        ];
        for dependency in &plan.dependencies {
            paths.push(
                self.add_resolved_content(
                    instance_id,
                    dependency,
                    DownloadReason::Dependency,
                )
                .await?,
            );
        }

        Ok(paths)
    }

    pub(crate) async fn switch_project_version_with_dependencies(
        &self,
        instance_id: &str,
        project_path: &str,
        version_id: &str,
    ) -> crate::Result<String> {
        let version = self
            .modrinth
            .version(version_id)
            .await?
            .ok_or(crate::state::ContentProblem::VersionMissing)?;
        let primary_file_name = version
            .files
            .iter()
            .find(|file| file.primary)
            .or_else(|| version.files.first())
            .map(|file| file.filename.as_str())
            .unwrap_or_default();
        let content_type = ProjectType::get_from_version_file(
            version.loaders.clone(),
            primary_file_name,
        )
        .map(ContentType::from)
        .unwrap_or(ContentType::Mod);
        let plan = self
            .resolve_install_plan(
                instance_id,
                InstanceInstallProjectRequest {
                    project_id: version.project_id,
                    version_id: Some(version_id.to_string()),
                    content_type,
                    selected: no_preferences(),
                },
            )
            .await?;

        let downloaded = self
            .download_project_version(
                instance_id,
                &plan.primary.version_id,
                DownloadReason::Update,
                None,
            )
            .await?;
        let new_path = self
            .add_downloaded_project_version_with_enabled(
                instance_id,
                downloaded,
                ContentSourceKind::Local,
                None,
                Some(project_path),
            )
            .await?;

        for dependency in &plan.dependencies {
            self.add_resolved_content(
                instance_id,
                dependency,
                DownloadReason::Dependency,
            )
            .await?;
        }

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

    async fn add_resolved_content(
        &self,
        instance_id: &str,
        content: &ResolvedContent,
        reason: DownloadReason,
    ) -> crate::Result<String> {
        self.add_project_from_version(
            instance_id,
            &content.version_id,
            reason,
            content.dependent_on_version_id.clone(),
            ContentSourceKind::Local,
        )
        .await
    }
}

pub(crate) async fn resolve_content_scope(
    instance_id: &str,
    content_set_id: Option<&str>,
    pool: &SqliteClient,
) -> crate::Result<ContentScope> {
    let instance = instance_rows::get_instance_by_id(instance_id, pool)
        .await?
        .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    let content_set_id = match content_set_id {
        Some(id) => id.to_string(),
        None => instance.applied_content_set_id.clone().ok_or(
            ErrorKind::InputError(format!(
                "instance {} has no applied content set",
                instance.id
            )),
        )?,
    };

    Ok(ContentScope {
        instance,
        content_set_id,
    })
}

impl Content {
    pub(crate) async fn add_project_from_version(
        &self,
        instance_id: &str,
        version_id: &str,
        reason: DownloadReason,
        dependent_on_version_id: Option<String>,
        source_kind: ContentSourceKind,
    ) -> crate::Result<String> {
        let downloaded = self
            .download_project_version(
                instance_id,
                version_id,
                reason,
                dependent_on_version_id,
            )
            .await?;

        self.add_downloaded_project_version(
            instance_id,
            downloaded,
            source_kind,
        )
        .await
    }

    pub async fn download_project_version(
        &self,
        instance_id: &str,
        version_id: &str,
        reason: DownloadReason,
        dependent_on_version_id: Option<String>,
    ) -> crate::Result<DownloadedProjectVersion> {
        self.download_project_version_with_progress(
            instance_id,
            version_id,
            reason,
            dependent_on_version_id,
            None,
        )
        .await
    }

    pub(crate) async fn download_project_version_with_progress(
        &self,
        instance_id: &str,
        version_id: &str,
        reason: DownloadReason,
        dependent_on_version_id: Option<String>,
        progress: Option<&mut fetch::FetchProgressFn<'_>>,
    ) -> crate::Result<DownloadedProjectVersion> {
        let scope =
            resolve_content_scope(instance_id, None, &self.pool).await?;
        let content_set =
            content_rows::get_content_set(&scope.content_set_id, &self.pool)
                .await?
                .ok_or(ErrorKind::InputError(format!(
                    "unknown content set {}",
                    scope.content_set_id
                )))?;
        let version = self
            .modrinth
            .version(version_id)
            .await?
            .ok_or(crate::state::ContentProblem::VersionMissing)?;
        let file = version
            .files
            .iter()
            .find(|file| file.primary)
            .or_else(|| version.files.first())
            .ok_or(ErrorKind::InputError(
                "no files for input version present".to_string(),
            ))?;
        let download_meta = DownloadMeta {
            reason,
            game_version: content_set.game_version,
            loader: content_set.loader.as_str().to_string(),
            dependent_on: dependent_on_version_id,
        };
        let downloaded_file = self
            .download(
                &[&file.url],
                file.hashes.get("sha512").map(String::as_str),
                u64::try_from(file.size).ok(),
                Some(&download_meta),
                progress,
            )
            .await?;
        let project_type = ProjectType::get_from_version_file(
            version.loaders.clone(),
            &file.filename,
        )
        .ok_or(ErrorKind::InputError(format!(
            "unable to infer project type for version {version_id}"
        )))?;
        let project_id = version.project_id.clone();
        let version_id = version.id.clone();

        Ok(DownloadedProjectVersion {
            file_name: file.filename.clone(),
            file: downloaded_file,
            project_type,
            project_id,
            version_id,
        })
    }

    pub async fn add_downloaded_project_version(
        &self,
        instance_id: &str,
        downloaded: DownloadedProjectVersion,
        source_kind: ContentSourceKind,
    ) -> crate::Result<String> {
        self.add_downloaded_project_version_with_enabled(
            instance_id,
            downloaded,
            source_kind,
            None,
            None,
        )
        .await
    }

    pub(crate) async fn add_downloaded_project_version_with_enabled(
        &self,
        instance_id: &str,
        downloaded: DownloadedProjectVersion,
        source_kind: ContentSourceKind,
        enabled: Option<bool>,
        replace_path: Option<&str>,
    ) -> crate::Result<String> {
        if !shared::safe_path::is_safe_file_name(&downloaded.file_name) {
            bail!(ErrorKind::InputError(
                "invalid project filename".to_string()
            ));
        }
        let stored_file =
            downloaded.file.store_file(&self.content_store).await?;
        let replaced = match replace_path {
            Some(path)
                if instance_rows::instance_side(instance_id, &self.pool)
                    .await?
                    == Side::Server =>
            {
                let path = path.trim_end_matches(".disabled");
                content_rows::tracked_file(&self.pool, instance_id, path)
                    .await?
            }
            _ => None,
        };
        let new_path = self
            .install_stored_file(
                instance_id,
                InstallContent {
                    requested_path: &format!(
                        "{}/{}",
                        self.content_folder(
                            instance_id,
                            downloaded.project_type
                        )
                        .await?,
                        downloaded.file_name
                    ),
                    stored_file: &stored_file,
                    project_type: downloaded.project_type,
                    source_kind,
                    origin: Some(ContentOrigin {
                        project_id: &downloaded.project_id,
                        version_id: &downloaded.version_id,
                    }),
                    enabled_override: enabled,
                    previous_path: replace_path,
                },
            )
            .await?;
        // Another version is on for the same sides as the one it replaces.
        if let Some((_, sides)) = replaced {
            let runs = content_rows::get_instance_file_by_relative_path(
                instance_id,
                &new_path,
                &self.pool,
            )
            .await?
            .is_some_and(|file| file.enabled);
            content_rows::set_entry_sides(
                &self.pool,
                instance_id,
                &new_path,
                &sides.as_on_disk(runs),
            )
            .await?;
        }
        Ok(new_path)
    }

    pub(crate) async fn add_project_from_path(
        &self,
        instance_id: &str,
        path: &Path,
        project_type: Option<ProjectType>,
    ) -> crate::Result<String> {
        let file_name = path.file_name().and_then(|name| name.to_str()).ok_or(
            ErrorKind::InputError("invalid project filename".to_string()),
        )?;
        if !shared::safe_path::is_safe_file_name(file_name) {
            bail!(ErrorKind::InputError(
                "invalid project filename".to_string()
            ));
        }
        let project_type = match project_type {
            Some(project_type) => project_type,
            None => super::embedded::infer_project_type_path(path).await?,
        };
        let stored_file = self
            .content_store
            .import_file(path, &self.process_manager)
            .await?;
        self.install_stored_file(
            instance_id,
            InstallContent {
                requested_path: &format!(
                    "{}/{}",
                    self.content_folder(instance_id, project_type).await?,
                    file_name
                ),
                stored_file: &stored_file,
                project_type,
                source_kind: ContentSourceKind::Local,
                origin: None,
                enabled_override: None,
                previous_path: None,
            },
        )
        .await
    }

    pub(crate) async fn add_project_bytes(
        &self,
        instance_id: &str,
        file_name: &str,
        bytes: Bytes,
        hash: Option<&str>,
        project_type: Option<ProjectType>,
        source_kind: ContentSourceKind,
        project_id: Option<&str>,
        version_id: Option<&str>,
    ) -> crate::Result<String> {
        if !shared::safe_path::is_safe_file_name(file_name) {
            bail!(ErrorKind::InputError(
                "invalid project filename".to_string()
            ));
        }
        let project_type = match project_type {
            Some(project_type) => project_type,
            None => super::embedded::infer_project_type_bytes(&bytes)?,
        };
        if let Some(expected) = hash {
            crate::state::content_store::validate_digest(expected, 40)?;
            if sha1_smol::Sha1::from(&bytes[..]).hexdigest() != expected {
                bail!(ErrorKind::InputError(
                    "content bytes do not match the expected hash".to_string(),
                ));
            }
        }
        let (mut output, temporary) = self.content_store.temporary().await?;
        tokio::io::AsyncWriteExt::write_all(&mut output, &bytes).await?;
        io::finish(&mut output).await?;
        drop(output);
        let stored_file = self
            .content_store
            .import_file(&temporary, &self.process_manager)
            .await?;
        self.install_stored_file(
            instance_id,
            InstallContent {
                requested_path: &format!(
                    "{}/{}",
                    self.content_folder(instance_id, project_type).await?,
                    file_name
                ),
                stored_file: &stored_file,
                project_type,
                source_kind,
                origin: project_id.zip(version_id).map(
                    |(project_id, version_id)| ContentOrigin {
                        project_id,
                        version_id,
                    },
                ),
                enabled_override: None,
                previous_path: None,
            },
        )
        .await
    }

    /// The folder content of `project_type` goes in. A server keeps datapacks in its world, which
    /// `server.properties` names.
    async fn content_folder(
        &self,
        instance_id: &str,
        project_type: ProjectType,
    ) -> crate::Result<String> {
        if project_type != ProjectType::DataPack {
            return Ok(project_type.get_folder().to_owned());
        }
        let instance =
            instance_rows::get_instance_by_id(instance_id, &self.pool)
                .await?
                .ok_or_else(|| {
                    ErrorKind::InputError("unknown instance".to_string())
                })?;
        if instance.kind.is_client() {
            return Ok(project_type.get_folder().to_owned());
        }
        let dir = self.directories.instances_dir().join(&instance.path);
        let level = tokio::task::spawn_blocking(move || {
            crate::util::server_files::level_name_at(&dir)
        })
        .await?;
        Ok(format!("{level}/datapacks"))
    }

    pub async fn content_source_kind_for_project_path(
        &self,
        instance_id: &str,
        project_path: &str,
    ) -> crate::Result<Option<ContentSourceKind>> {
        let scope =
            resolve_content_scope(instance_id, None, &self.pool).await?;
        let Some(file) = content_rows::get_instance_file_by_relative_path(
            &scope.instance.id,
            project_path,
            &self.pool,
        )
        .await?
        else {
            return Ok(None);
        };
        let entries = content_rows::get_content_entries(
            &scope.content_set_id,
            &self.pool,
        )
        .await?;

        Ok(entries.into_iter().find_map(|entry| {
            (entry.file_id.as_deref() == Some(file.id.as_str()))
                .then_some(entry.source_kind)
        }))
    }

    pub(crate) async fn is_project_locked(
        &self,
        instance_id: &str,
        project_path: &str,
    ) -> crate::Result<bool> {
        let scope =
            resolve_content_scope(instance_id, None, &self.pool).await?;
        Ok(content_rows::is_instance_file_locked(
            &scope.instance.id,
            project_path,
            &self.pool,
        )
        .await?)
    }

    pub(crate) async fn set_project_locked(
        &self,
        instance_id: &str,
        project_path: &str,
        locked: bool,
    ) -> crate::Result<()> {
        self.instance_locks
            .content(instance_id, async {
                let scope =
                    resolve_content_scope(instance_id, None, &self.pool)
                        .await?;
                let found = content_rows::set_instance_file_locked(
                    &scope.instance.id,
                    project_path,
                    locked,
                    &self.pool,
                )
                .await?;
                if !found {
                    bail!(crate::state::ContentProblem::NotFound);
                }
                Ok(())
            })
            .await
    }

    pub(crate) async fn rename_project_companion_file(
        &self,
        instance_id: &str,
        old_project_path: &str,
        new_project_path: &str,
    ) -> crate::Result<()> {
        let project_type =
            ProjectType::get_from_parent_folder(new_project_path);
        if project_type == Some(ProjectType::ShaderPack) {
            let scope =
                resolve_content_scope(instance_id, None, &self.pool).await?;
            let base = instance_full_path(&self.directories, &scope.instance);

            let old_txt_path = base.join(format!(
                "{}.txt",
                old_project_path.trim_end_matches(".disabled")
            ));
            let new_txt_path = base.join(format!(
                "{}.txt",
                new_project_path.trim_end_matches(".disabled")
            ));

            if old_txt_path.exists() {
                if new_txt_path.exists()
                    && io::canonicalize(&old_txt_path)?
                        == io::canonicalize(&new_txt_path)?
                {
                    return Ok(());
                }

                // On this task: another thread would still move it after a cancel, while the undo
                // puts it back.
                std::fs::rename(&old_txt_path, &new_txt_path).map_err(
                    |error| io::IOError::with_path(error, &old_txt_path),
                )?;
            }
        }

        Ok(())
    }

    pub(crate) async fn list_project_files(
        &self,
        instance_id: &str,
    ) -> crate::Result<Vec<InstalledContentFile>> {
        let scope =
            resolve_content_scope(instance_id, None, &self.pool).await?;
        let entries = content_rows::get_content_entries(
            &scope.content_set_id,
            &self.pool,
        )
        .await?;
        let files =
            content_rows::get_instance_files(&scope.instance.id, &self.pool)
                .await?
                .into_iter()
                .map(|file| (file.id.clone(), file))
                .collect::<std::collections::HashMap<_, _>>();

        Ok(entries
            .into_iter()
            .filter_map(|entry| {
                let file = files.get(entry.file_id.as_ref()?)?;
                Some(InstalledContentFile {
                    relative_path: file.relative_path.clone(),
                    project_id: entry.project_id,
                    enabled: entry.enabled && file.enabled,
                })
            })
            .collect())
    }
}

pub(crate) fn instance_full_path(
    directories: &DirectoryInfo,
    instance: &Instance,
) -> PathBuf {
    directories.instances_dir().join(&instance.path)
}

pub(super) async fn upsert_entry_for_file(
    scope: &ContentScope,
    file: &InstanceFile,
    project_type: ProjectType,
    project_id: Option<&str>,
    version_id: Option<&str>,
    source_kind: ContentSourceKind,
    tx: &mut rsfx::sql::Transaction<sqlx::Sqlite>,
) -> crate::Result<()> {
    content_rows::upsert_content_entry_from_parts(
        content_rows::UpsertContentEntry {
            instance_id: &scope.instance.id,
            content_set_id: &scope.content_set_id,
            file_id: Some(&file.id),
            project_type,
            project_id,
            version_id,
            source_kind,
            server_requirement: ContentRequirement::Required,
            client_requirement: ContentRequirement::Required,
            enabled: file.enabled,
        },
        tx,
    )
    .await?;

    Ok(())
}
