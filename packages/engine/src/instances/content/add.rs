use super::{ContentError, ContentFiles, ContentOrigin, InstallContent};
use crate::state::ProjectType;
use crate::state::instances::adapters::sqlite::instance_rows;
use crate::state::instances::{ContentSourceKind, RecordError};
use bytes::Bytes;
use std::path::Path;

impl ContentFiles {
    pub(crate) async fn add_project_from_path(
        &self,
        instance_id: &str,
        path: &Path,
        project_type: Option<ProjectType>,
    ) -> Result<String, ContentError> {
        let file_name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or(ContentError::BadName)?;
        if !shared::safe_path::is_safe_file_name(file_name) {
            return Err(ContentError::BadName);
        }
        let project_type = match project_type {
            Some(project_type) => project_type,
            None => super::embedded::infer_project_type_path(path).await?,
        };
        let stored_file = self.content_store.import_file(path).await?;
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
    ) -> Result<String, ContentError> {
        if !shared::safe_path::is_safe_file_name(file_name) {
            return Err(ContentError::BadName);
        }
        let project_type = match project_type {
            Some(project_type) => project_type,
            None => super::embedded::infer_project_type_bytes(&bytes)?,
        };
        if let Some(expected) = hash {
            crate::state::content_store::validate_digest(expected, 40)?;
            if sha1_smol::Sha1::from(&bytes[..]).hexdigest() != expected {
                return Err(ContentError::WrongHash);
            }
        }
        let stored_file = self.content_store.store_bytes(bytes).await?;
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
    pub(crate) async fn content_folder(
        &self,
        instance_id: &str,
        project_type: ProjectType,
    ) -> Result<String, ContentError> {
        if project_type != ProjectType::DataPack {
            return Ok(project_type.get_folder().to_owned());
        }
        let instance =
            instance_rows::get_instance_by_id(instance_id, &self.pool)
                .await?
                .ok_or(RecordError::NoInstance)?;
        if instance.kind.is_client() {
            return Ok(project_type.get_folder().to_owned());
        }
        let dir = self.directories.instances_dir().join(&instance.path);
        let level = tokio::task::spawn_blocking(move || {
            crate::util::server_files::level_name_at(&dir)
        })
        .await
        .map_err(std::io::Error::from)?;
        Ok(format!("{level}/datapacks"))
    }
}
