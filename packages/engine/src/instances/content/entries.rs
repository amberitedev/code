//! What an instance's rows say about its content files.

use super::{ContentError, ContentFiles};
use crate::state::instances::{
    ContentRequirement, ContentSourceKind, Instance, InstanceFile, RecordError,
    adapters::sqlite::{content_rows, instance_rows},
};
use crate::state::{ContentProblem, ProjectType};
use crate::util::io;
use rsfx::sql_sqlite::SqliteClient;

pub(crate) struct ContentScope {
    pub instance: Instance,
    pub content_set_id: String,
}

pub(crate) struct InstalledContentFile {
    pub relative_path: String,
    pub project_id: Option<String>,
    pub enabled: bool,
}

pub(crate) async fn resolve_content_scope(
    instance_id: &str,
    pool: &SqliteClient,
) -> Result<ContentScope, ContentError> {
    let instance = instance_rows::get_instance_by_id(instance_id, pool)
        .await?
        .ok_or(RecordError::NoInstance)?;
    let content_set_id =
        instance.applied_content_set_id.clone().ok_or_else(|| {
            RecordError::Stored(format!(
                "instance {} has no applied content set",
                instance.id
            ))
        })?;

    Ok(ContentScope {
        instance,
        content_set_id,
    })
}

impl ContentFiles {
    pub async fn content_source_kind_for_project_path(
        &self,
        instance_id: &str,
        project_path: &str,
    ) -> Result<Option<ContentSourceKind>, ContentError> {
        let scope = resolve_content_scope(instance_id, &self.pool).await?;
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
    ) -> Result<bool, ContentError> {
        let scope = resolve_content_scope(instance_id, &self.pool).await?;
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
    ) -> Result<(), ContentError> {
        self.instance_locks
            .content(instance_id, async {
                let scope =
                    resolve_content_scope(instance_id, &self.pool).await?;
                let found = content_rows::set_instance_file_locked(
                    &scope.instance.id,
                    project_path,
                    locked,
                    &self.pool,
                )
                .await?;
                if !found {
                    return Err(ContentProblem::NotFound.into());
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
    ) -> Result<(), ContentError> {
        let project_type =
            ProjectType::get_from_parent_folder(new_project_path);
        if project_type == Some(ProjectType::ShaderPack) {
            let scope = resolve_content_scope(instance_id, &self.pool).await?;
            let base =
                self.directories.instances_dir().join(&scope.instance.path);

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
    ) -> Result<Vec<InstalledContentFile>, ContentError> {
        let scope = resolve_content_scope(instance_id, &self.pool).await?;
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

pub(super) async fn upsert_entry_for_file(
    scope: &ContentScope,
    file: &InstanceFile,
    project_type: ProjectType,
    project_id: Option<&str>,
    version_id: Option<&str>,
    source_kind: ContentSourceKind,
    tx: &mut rsfx::sql::Transaction<sqlx::Sqlite>,
) -> Result<(), RecordError> {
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
