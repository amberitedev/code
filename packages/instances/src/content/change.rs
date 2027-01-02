use super::entries::{ContentScope, upsert_entry_for_file};
use super::{ContentError, ContentFiles, FileStamp};
use crate::adapters::sqlite::{content_rows, instance_rows};
use crate::content_store::{
    FileChangeRequest, FileContent, InstanceFileStatus, StoredFileHandle,
    content_file_path,
};
use crate::{ContentProblem, ProjectType};
use crate::{ContentSourceKind, InstanceFile, RecordError};
use chrono::Utc;
use std::path::Path;

#[derive(Clone, Copy)]
pub struct ContentOrigin<'a> {
    pub project_id: &'a str,
    pub version_id: &'a str,
}

pub struct InstallContent<'a> {
    pub requested_path: &'a str,
    pub stored_file: &'a StoredFileHandle,
    pub project_type: ProjectType,
    pub source_kind: ContentSourceKind,
    pub origin: Option<ContentOrigin<'a>>,
    pub enabled_override: Option<bool>,
    pub previous_path: Option<&'a str>,
}

pub(super) enum ContentChange<'a> {
    Install(InstallContent<'a>),
    Toggle {
        project_path: &'a str,
        desired_enabled: Option<bool>,
    },
    Remove {
        project_path: &'a str,
    },
}

pub(super) enum ContentChangeResult {
    File(InstanceFile),
    Removed,
}

enum PreparedChange {
    Install {
        relative_path: String,
        rename_from: Option<String>,
        enabled: bool,
        stored_file: StoredFileHandle,
        project_type: ProjectType,
        source_kind: ContentSourceKind,
        origin: Option<(String, String)>,
    },
    Toggle {
        file: InstanceFile,
        enabled: bool,
    },
    Remove {
        relative_path: String,
        file: Option<InstanceFile>,
    },
}

struct PendingContentChange {
    file_change: crate::content_store::PendingFileChange,
    change: PreparedChange,
}

pub(super) struct InstanceContent<'a> {
    content: &'a ContentFiles,
    instance: crate::Instance,
    content_set_id: Option<String>,
}

impl<'a> InstanceContent<'a> {
    /// Runs `work` on the instance's content, holding the instance's content lock and the store's
    /// files until it ends.
    pub(super) async fn with<T, F>(
        instance_id: &str,
        content: &'a ContentFiles,
        work: impl FnOnce(Self) -> F,
    ) -> Result<T, ContentError>
    where
        F: Future<Output = Result<T, ContentError>>,
    {
        let work = async {
            let instance =
                instance_rows::get_instance_by_id(instance_id, &content.pool)
                    .await?
                    .ok_or(RecordError::NoInstance)?;
            let content_set_id = instance.applied_content_set_id.clone();
            content.content_store.recover(Some(instance_id)).await?;
            work(Self {
                content,
                instance,
                content_set_id,
            })
            .await
        };
        let work = content.content_store.with_files(work);
        content.instance_locks.content(instance_id, work).await
    }

    pub(super) fn instance(&self) -> &crate::Instance {
        &self.instance
    }

    fn content_scope(&self) -> Result<ContentScope, ContentError> {
        Ok(ContentScope {
            instance: self.instance.clone(),
            content_set_id: self.content_set_id.clone().ok_or_else(|| {
                RecordError::Stored(format!(
                    "instance {} has no applied content set",
                    self.instance.id
                ))
            })?,
        })
    }

    pub(super) async fn apply_change(
        &self,
        request: ContentChange<'_>,
    ) -> Result<ContentChangeResult, ContentError> {
        let mut prepared = match request {
            ContentChange::Install(request) => {
                self.prepare_install(request).await?
            }
            ContentChange::Toggle {
                project_path,
                desired_enabled,
            } => self.prepare_toggle(project_path, desired_enabled).await?,
            ContentChange::Remove { project_path } => {
                self.prepare_remove(project_path).await?
            }
        };
        prepared
            .file_change
            .apply(&self.content.content_store)
            .await?;
        let output = match self.commit(&prepared).await {
            Ok(output) => output,
            Err(error) => {
                prepared
                    .file_change
                    .rollback(&self.content.content_store)
                    .await?;
                return Err(error);
            }
        };

        if let PreparedChange::Install { .. } = &prepared.change
            && let ContentChangeResult::File(file) = &output
        {
            if let Err(error) = self.save_hash(file).await {
                tracing::warn!(instance_id = %self.instance.id, %error, "Content installed, but its hash was not saved");
            }
            crate::changes::paths(
                &self.content.pool,
                &self.content.changed_paths,
                &self.instance.id,
                vec![file.relative_path.clone()],
            );
        }
        Ok(output)
    }

    async fn prepare_install(
        &self,
        request: InstallContent<'_>,
    ) -> Result<PendingContentChange, ContentError> {
        self.content_scope()?;
        let relative_path = canonical_content_path(request.requested_path);
        // A server's plugins and world datapacks are addons too.
        let server_addon = self.instance.kind.is_server()
            && crate::addon_files::server_addon_type(relative_path).is_some();
        if !crate::content_store::is_managed_content_path(relative_path)
            && !server_addon
        {
            return Err(ContentError::Destination);
        }
        let previous_path = request.previous_path.map(canonical_content_path);
        for file in content_rows::get_instance_files(
            &self.instance.id,
            &self.content.pool,
        )
        .await?
        {
            let registered = canonical_content_path(&file.relative_path);
            if registered != relative_path
                && registered.eq_ignore_ascii_case(relative_path)
                && Some(registered) != previous_path
            {
                return Err(ContentError::OnlyCaseDiffers {
                    path: relative_path.to_owned(),
                    registered: registered.to_owned(),
                });
            }
        }
        let lookup_path = previous_path.unwrap_or(relative_path);
        let existing = content_rows::get_instance_file_by_relative_path(
            &self.instance.id,
            lookup_path,
            &self.content.pool,
        )
        .await?;
        if request.previous_path.is_some() && existing.is_none() {
            return Err(ContentError::ChangedMeanwhile);
        }
        if previous_path.is_some_and(|previous| previous != relative_path)
            && content_rows::get_instance_file_by_relative_path(
                &self.instance.id,
                relative_path,
                &self.content.pool,
            )
            .await?
            .is_some()
        {
            return Err(ContentError::NameTaken);
        }
        let enabled = if request.previous_path.is_some() {
            request.enabled_override.unwrap_or_else(|| {
                existing.as_ref().is_some_and(|file| file.enabled)
            })
        } else {
            request.enabled_override.unwrap_or_else(|| {
                !request.requested_path.ends_with(".disabled")
                    && existing.as_ref().is_none_or(|file| file.enabled)
            })
        };
        let requested_source = self
            .content
            .content_store
            .instance_place(&self.instance.path, request.requested_path)
            .await?;
        let legacy_path =
            if previous_path.is_some_and(|path| path != relative_path) {
                previous_path
            } else if existing.is_none()
                && requested_source.metadata().await?.is_some()
            {
                Some(request.requested_path)
            } else {
                None
            };
        let file_change = self
            .content
            .content_store
            .prepare_file_change(
                &self.instance,
                FileChangeRequest {
                    relative_path,
                    replacement: Some(request.stored_file),
                    enabled,
                    legacy_path,
                    previous_content: None,
                },
            )
            .await?;
        let rename_from = existing
            .as_ref()
            .map(|file| file.relative_path.as_str())
            .filter(|path| *path != relative_path)
            .map(str::to_string);
        Ok(PendingContentChange {
            file_change,
            change: PreparedChange::Install {
                relative_path: relative_path.to_string(),
                rename_from,
                enabled,
                stored_file: request.stored_file.clone(),
                project_type: request.project_type,
                source_kind: request.source_kind,
                origin: request.origin.map(|origin| {
                    (
                        origin.project_id.to_string(),
                        origin.version_id.to_string(),
                    )
                }),
            },
        })
    }

    async fn prepare_toggle(
        &self,
        project_path: &str,
        desired_enabled: Option<bool>,
    ) -> Result<PendingContentChange, ContentError> {
        self.content_scope()?;
        let canonical_path = canonical_content_path(project_path);
        let mut file = content_rows::get_instance_file_by_relative_path(
            &self.instance.id,
            canonical_path,
            &self.content.pool,
        )
        .await?
        .ok_or(ContentProblem::NotFound)?;
        super::sync::project_type_for_file(&file)
            .ok_or(ContentProblem::NotFound)?;
        let enabled = desired_enabled.unwrap_or(!file.enabled);
        file.missing = false;
        let file_change =
            match self.content.content_store.file_content(&file).await? {
                FileContent::Stored {
                    storage: binding,
                    stored_file,
                } => {
                    match self
                        .content
                        .content_store
                        .check_instance_file(&self.instance, &file, &binding)
                        .await?
                    {
                        InstanceFileStatus::Healthy => {
                            self.content
                                .content_store
                                .prepare_file_move(
                                    &self.instance,
                                    &file,
                                    &binding,
                                    enabled,
                                )
                                .await?
                        }
                        InstanceFileStatus::Missing => {
                            file.missing = !enabled;
                            self.content
                                .content_store
                                .prepare_file_change(
                                    &self.instance,
                                    FileChangeRequest {
                                        relative_path: canonical_path,
                                        replacement: enabled
                                            .then_some(&stored_file),
                                        enabled,
                                        legacy_path: None,
                                        previous_content: None,
                                    },
                                )
                                .await?
                        }
                        InstanceFileStatus::Conflict => {
                            return Err(ContentProblem::Damaged.into());
                        }
                    }
                }
                FileContent::Damaged(binding) => {
                    match self
                        .content
                        .content_store
                        .check_instance_file(&self.instance, &file, &binding)
                        .await?
                    {
                        InstanceFileStatus::Healthy => {
                            self.content
                                .content_store
                                .prepare_file_move(
                                    &self.instance,
                                    &file,
                                    &binding,
                                    enabled,
                                )
                                .await?
                        }
                        InstanceFileStatus::Missing if !enabled => {
                            file.missing = true;
                            self.content
                                .content_store
                                .prepare_file_change(
                                    &self.instance,
                                    FileChangeRequest {
                                        relative_path: canonical_path,
                                        replacement: None,
                                        enabled,
                                        legacy_path: None,
                                        previous_content: None,
                                    },
                                )
                                .await?
                        }
                        InstanceFileStatus::Missing => {
                            return Err(ContentProblem::Damaged.into());
                        }
                        InstanceFileStatus::Conflict => {
                            return Err(ContentProblem::Damaged.into());
                        }
                    }
                }
                FileContent::Unmanaged => {
                    let physical_path = content_file_path(&file);
                    let place = self
                        .content
                        .content_store
                        .instance_place(&self.instance.path, &physical_path)
                        .await?;
                    if place.metadata().await?.is_some_and(|metadata| {
                        metadata.file_type().is_symlink()
                    }) {
                        return Err(ContentError::Link);
                    }
                    let stored_file = self
                        .content
                        .content_store
                        .store_instance_file(&place)
                        .await?;
                    self.content
                        .content_store
                        .prepare_file_change(
                            &self.instance,
                            FileChangeRequest {
                                relative_path: canonical_path,
                                replacement: Some(&stored_file),
                                enabled,
                                legacy_path: Some(&physical_path),
                                previous_content: Some(&stored_file),
                            },
                        )
                        .await?
                }
            };
        Ok(PendingContentChange {
            file_change,
            change: PreparedChange::Toggle { file, enabled },
        })
    }

    async fn prepare_remove(
        &self,
        project_path: &str,
    ) -> Result<PendingContentChange, ContentError> {
        self.content_scope()?;
        let canonical_path = canonical_content_path(project_path);
        ProjectType::get_from_parent_folder(canonical_path)
            .ok_or(ContentProblem::NotFound)?;
        let mut file = content_rows::get_instance_file_by_relative_path(
            &self.instance.id,
            project_path,
            &self.content.pool,
        )
        .await?;
        if file.is_none() && project_path != canonical_path {
            file = content_rows::get_instance_file_by_relative_path(
                &self.instance.id,
                canonical_path,
                &self.content.pool,
            )
            .await?
            .filter(|file| content_file_path(file) == project_path);
        }
        let relative_path = file
            .as_ref()
            .map_or(project_path, |file| file.relative_path.as_str())
            .to_string();
        let file_change = self
            .content
            .content_store
            .prepare_file_change(
                &self.instance,
                FileChangeRequest {
                    relative_path: &relative_path,
                    replacement: None,
                    enabled: false,
                    legacy_path: Some(project_path),
                    previous_content: None,
                },
            )
            .await?;
        Ok(PendingContentChange {
            file_change,
            change: PreparedChange::Remove {
                relative_path,
                file,
            },
        })
    }

    async fn commit(
        &self,
        prepared: &PendingContentChange,
    ) -> Result<ContentChangeResult, ContentError> {
        let legacy_sha1 = match &prepared.change {
            PreparedChange::Install { stored_file, .. } => Some(
                crate::content_hash::sha1_file_async(stored_file.path())
                    .await?
                    .1,
            ),
            _ => None,
        };
        let stale_state = crate::commands::stale_sync_state(
            &self.instance.id,
            &self.content.pool,
        )
        .await?;
        crate::io::before_change();
        let result = self
            .content
            .pool
            .with_transaction(async |tx| {
                let content_scope = self.content_scope()?;
                let result = match &prepared.change {
                    PreparedChange::Install {
                        relative_path,
                        rename_from,
                        enabled,
                        stored_file,
                        project_type,
                        source_kind,
                        origin,
                        ..
                    } => {
                        let file_name = canonical_file_name(relative_path)?;
                        if let Some(rename_from) = rename_from {
                            content_rows::rename_instance_file(
                                &self.instance.id,
                                rename_from,
                                relative_path,
                                file_name,
                                *enabled,
                                &mut *tx,
                            )
                            .await?;
                        }
                        let file =
                            content_rows::upsert_instance_file_from_parts(
                                content_rows::UpsertInstanceFile {
                                    instance_id: &self.instance.id,
                                    relative_path,
                                    file_name,
                                    enabled: *enabled,
                                    sha1: legacy_sha1.as_deref().expect(
                                        "install requires a legacy file hash",
                                    ),
                                    size: stored_file.size(),
                                    missing: false,
                                },
                                &mut *tx,
                            )
                            .await?;
                        upsert_entry_for_file(
                            &content_scope,
                            &file,
                            *project_type,
                            origin.as_ref().map(|origin| origin.0.as_str()),
                            origin.as_ref().map(|origin| origin.1.as_str()),
                            *source_kind,
                            &mut *tx,
                        )
                        .await?;
                        prepared
                            .file_change
                            .commit(&mut *tx, Some(&file.id))
                            .await?;
                        ContentChangeResult::File(file)
                    }
                    PreparedChange::Toggle { file, enabled } => {
                        let mut updated = file.clone();
                        updated.enabled = *enabled;
                        updated.modified_at = Utc::now();
                        let updated = content_rows::upsert_instance_file(
                            &updated, &mut *tx,
                        )
                        .await?;
                        content_rows::set_content_entry_enabled_for_file(
                            &content_scope.content_set_id,
                            &updated.id,
                            *enabled,
                            &mut *tx,
                        )
                        .await?;
                        prepared
                            .file_change
                            .commit(&mut *tx, Some(&updated.id))
                            .await?;
                        ContentChangeResult::File(updated)
                    }
                    PreparedChange::Remove {
                        relative_path,
                        file,
                    } => {
                        if let Some(file) = file {
                            content_rows::remove_content_entries_for_file(
                                &content_scope.content_set_id,
                                &file.id,
                                &mut *tx,
                            )
                            .await?;
                            content_rows::remove_instance_file_by_relative_path(
                        &self.instance.id,
                        relative_path,
                        &mut *tx,
                    )
                    .await?;
                        }
                        prepared.file_change.commit(&mut *tx, None).await?;
                        ContentChangeResult::Removed
                    }
                };
                if let Some(sync_state) = stale_state {
                    content_rows::upsert_content_set_sync_state(
                        &sync_state,
                        &mut *tx,
                    )
                    .await?;
                }
                Ok::<_, ContentError>(result)
            })
            .await?;
        Ok(result)
    }

    async fn save_hash(&self, file: &InstanceFile) -> Result<(), ContentError> {
        let physical_path = content_file_path(file);
        let place = self
            .content
            .content_store
            .instance_place(&self.instance.path, &physical_path)
            .await?;
        let metadata = place.open().await?.metadata()?;
        let path = format!("{}/{physical_path}", self.instance.path);
        let stamp = FileStamp::new(path, &metadata)?;
        self.content.hashes.set(&stamp, file.sha1.clone()).await?;
        Ok(())
    }
}

impl ContentFiles {
    pub async fn install_stored_file(
        &self,
        instance_id: &str,
        request: InstallContent<'_>,
    ) -> Result<String, ContentError> {
        let change = ContentChange::Install(request);
        match self.apply(instance_id, change).await? {
            ContentChangeResult::File(file) => Ok(file.relative_path),
            _ => unreachable!("install mutations return a content path"),
        }
    }

    pub async fn toggle_disable_project(
        &self,
        instance_id: &str,
        project_path: &str,
        desired_enabled: Option<bool>,
    ) -> Result<String, ContentError> {
        let change = ContentChange::Toggle {
            project_path,
            desired_enabled,
        };
        match self.apply(instance_id, change).await? {
            ContentChangeResult::File(file) => Ok(file.relative_path),
            _ => unreachable!("toggle mutations return a content path"),
        }
    }

    pub async fn remove_project(
        &self,
        instance_id: &str,
        project_path: &str,
    ) -> Result<(), ContentError> {
        let change = ContentChange::Remove { project_path };
        match self.apply(instance_id, change).await? {
            ContentChangeResult::Removed => Ok(()),
            _ => unreachable!("remove mutations return no content"),
        }
    }

    async fn apply(
        &self,
        instance_id: &str,
        change: ContentChange<'_>,
    ) -> Result<ContentChangeResult, ContentError> {
        InstanceContent::with(instance_id, self, |content| async move {
            content.apply_change(change).await
        })
        .await
    }
}

fn canonical_content_path(path: &str) -> &str {
    path.trim_end_matches(".disabled")
}

fn canonical_file_name(relative_path: &str) -> Result<&str, ContentError> {
    Path::new(relative_path)
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(ContentError::BadName)
}
