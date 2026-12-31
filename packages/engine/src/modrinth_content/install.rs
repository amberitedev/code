use super::ModrinthContent;
use crate::ErrorKind;
use crate::instances::content::{
    ContentOrigin, InstallContent, resolve_content_scope,
};
use crate::modrinth::{Modrinth, published, release_channel};
use crate::saved::Freshness;
use crate::state::instances::{
    ContentSourceKind,
    adapters::sqlite::{content_rows, instance_rows},
};
use crate::state::{ModLoader, ProjectType, ReleaseChannel};
use crate::util::fetch::{self, DownloadMeta, DownloadReason};
use anyhow::bail;
use shared::Side;
use shared::content::install::{
    self as resolver, ContentMetadataProvider, ResolveContentRequest,
    ResolveError, resolve_content,
};

rsfx::import!({
    ContentType, ResolutionPreferences, ResolveContentPlan, ResolvedContent
} from "@amberite/contracts/engine");
rsfx::import!({ Dependency, DependencyType, Version } from "@amberite/contracts/modrinth");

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

struct ModrinthProvider<'a> {
    modrinth: &'a Modrinth,
    freshness: Freshness,
}

impl ContentMetadataProvider for ModrinthProvider<'_> {
    async fn get_version(
        &mut self,
        version_id: &str,
    ) -> Result<Option<resolver::Version>, ResolveError> {
        let version = self
            .modrinth
            .fresh_if(self.freshness == Freshness::New)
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
            .fresh_if(self.freshness == Freshness::New)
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

impl ModrinthContent {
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
        let provider = ModrinthProvider {
            modrinth: &self.modrinth,
            freshness: Freshness::Fresh,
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
            self.files
                .rename_project_companion_file(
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

impl ModrinthContent {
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
        let scope = resolve_content_scope(instance_id, &self.pool).await?;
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
            .files
            .install_stored_file(
                instance_id,
                InstallContent {
                    requested_path: &format!(
                        "{}/{}",
                        self.files
                            .content_folder(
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
}
