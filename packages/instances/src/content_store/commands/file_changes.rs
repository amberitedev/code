use crate::adapters::sqlite::content_rows;
use crate::content_store::adapters::sqlite as catalog;
use crate::content_store::domain::{journal_move, journal_noop};
use crate::content_store::model::{
    FileChangeJournal, FileChangeRequest, FileState,
};
use crate::content_store::{
    ContentStore, FileStorageKind, InstanceFileStatus, InstanceFileStorage,
    StoreError, StoredFileHandle, content_file_path, file_path_on_disk,
};
use crate::{Instance, InstanceFile};
use rsfx::sql::Transaction;
use sqlx::Sqlite;

pub struct PendingFileChange {
    journal: FileChangeJournal,
    pub stored_file: Option<StoredFileHandle>,
    _previous_file_lease: Option<StoredFileHandle>,
}

impl ContentStore {
    pub async fn prepare_file_change(
        &self,
        instance: &Instance,
        request: FileChangeRequest<'_>,
    ) -> Result<PendingFileChange, StoreError> {
        let FileChangeRequest {
            relative_path,
            replacement: stored_file,
            enabled,
            legacy_path,
            previous_content,
        } = request;
        if !crate::content_store::is_content_path(relative_path) {
            return Err(StoreError::NotContent);
        }
        let canonical_path = relative_path.trim_end_matches(".disabled");
        let requested_source = legacy_path.unwrap_or(canonical_path);
        let mut existing = content_rows::get_instance_file_by_relative_path(
            &instance.id,
            requested_source,
            &self.pool,
        )
        .await?;
        if existing.is_none() && requested_source != canonical_path {
            existing = content_rows::get_instance_file_by_relative_path(
                &instance.id,
                canonical_path,
                &self.pool,
            )
            .await?
            .filter(|file| content_file_path(file) == requested_source);
        }
        let source_relative = if previous_content.is_some() {
            requested_source.to_string()
        } else {
            existing
                .as_ref()
                .map(content_file_path)
                .unwrap_or_else(|| requested_source.to_string())
        };
        let target_relative = file_path_on_disk(canonical_path, enabled);
        let source = self
            .instance_place(&instance.path, &source_relative)
            .await?;
        let target = self
            .instance_place(&instance.path, &target_relative)
            .await?;
        if stored_file.is_some()
            && source_relative != target_relative
            && target.metadata().await?.is_some()
        {
            return Err(StoreError::Duplicate {
                source_path: source_relative,
                target: target_relative,
            });
        }
        let binding = match &existing {
            Some(file) => catalog::file_storage(&self.pool, &file.id).await?,
            None => None,
        };
        let metadata = source.metadata().await?;
        if previous_content.is_some() && metadata.is_none() {
            return Err(StoreError::ChangedOutside(
                "legacy content disappeared before it could be adopted".into(),
            ));
        }
        let mut previous_lease = None;
        let before = if let Some(metadata) = &metadata {
            if metadata.file_type().is_symlink() {
                return Err(StoreError::NotAFile(
                    "external symlinks must be imported explicitly before changing content",
                ));
            } else if metadata.is_file() {
                let previous = if let Some(known) = previous_content {
                    known.clone()
                } else {
                    // Before the store takes in what is there now, which can be huge.
                    if let Some(binding) = &binding
                        && self
                            .check_place(&source, &binding.blob_sha512)
                            .await?
                            != InstanceFileStatus::Healthy
                    {
                        return Err(changed_outside());
                    }
                    self.store_instance_file(&source).await?
                };
                if let Some(binding) = &binding
                    && previous.sha512 != binding.blob_sha512
                {
                    return Err(changed_outside());
                }
                let file_status = FileState {
                    relative_path: source_relative.clone(),
                    sha512: previous.sha512.clone(),
                    present: true,
                    storage_kind: Some(
                        binding
                            .as_ref()
                            .map_or(FileStorageKind::Copy, |binding| {
                                binding.storage_kind
                            }),
                    ),
                };
                previous_lease = Some(previous);
                Some(file_status)
            } else {
                return Err(StoreError::NotAFile(
                    "A managed content file was replaced by a directory",
                ));
            }
        } else {
            binding.as_ref().map(|binding| FileState {
                relative_path: source_relative.clone(),
                sha512: binding.blob_sha512.clone(),
                present: false,
                storage_kind: Some(binding.storage_kind),
            })
        };
        let after = stored_file.map(|stored_file| {
            let storage_kind = before
                .as_ref()
                .filter(|previous| {
                    previous.present
                        && previous.sha512 == stored_file.sha512
                        && previous.relative_path != target_relative
                })
                .and_then(|previous| previous.storage_kind);
            FileState {
                relative_path: target_relative,
                sha512: stored_file.sha512.clone(),
                present: true,
                storage_kind,
            }
        });
        let journal = FileChangeJournal {
            id: uuid::Uuid::new_v4().to_string(),
            instance_id: instance.id.clone(),
            instance_path: instance.path.clone(),
            before,
            after,
        };
        self.save_journal(&journal).await?;
        Ok(PendingFileChange {
            journal,
            stored_file: stored_file.cloned(),
            _previous_file_lease: previous_lease,
        })
    }

    pub async fn prepare_file_move(
        &self,
        instance: &Instance,
        file: &InstanceFile,
        binding: &InstanceFileStorage,
        enabled: bool,
    ) -> Result<PendingFileChange, StoreError> {
        if binding.file_id != file.id
            || !crate::content_store::is_content_path(&file.relative_path)
        {
            return Err(StoreError::Broken("invalid managed content move"));
        }
        if self.check_instance_file(instance, file, binding).await?
            != InstanceFileStatus::Healthy
        {
            return Err(StoreError::ChangedOutside("content cannot be toggled because its instance path is missing or changed".into()));
        }
        let source_relative = content_file_path(file);
        let target_relative = file_path_on_disk(&file.relative_path, enabled);
        let journal = FileChangeJournal {
            id: uuid::Uuid::new_v4().to_string(),
            instance_id: instance.id.clone(),
            instance_path: instance.path.clone(),
            before: Some(FileState {
                relative_path: source_relative,
                sha512: binding.blob_sha512.clone(),
                present: true,
                storage_kind: Some(binding.storage_kind),
            }),
            after: Some(FileState {
                relative_path: target_relative,
                sha512: binding.blob_sha512.clone(),
                present: true,
                storage_kind: Some(binding.storage_kind),
            }),
        };
        self.save_journal(&journal).await?;
        Ok(PendingFileChange {
            journal,
            stored_file: None,
            _previous_file_lease: None,
        })
    }

    pub(in crate::content_store) async fn save_journal(
        &self,
        journal: &FileChangeJournal,
    ) -> Result<(), StoreError> {
        self.pool
            .with_transaction(async |tx| {
                for file_status in
                    [&journal.before, &journal.after].into_iter().flatten()
                {
                    catalog::retain(
                        &mut *tx,
                        "operation",
                        &journal.id,
                        &file_status.sha512,
                    )
                    .await?;
                }
                catalog::save_file_change(
                    &mut *tx,
                    &journal.id,
                    &journal.instance_id,
                    journal,
                )
                .await?;
                Ok::<_, StoreError>(())
            })
            .await?;
        Ok(())
    }
}

fn changed_outside() -> StoreError {
    StoreError::ChangedOutside("the content file was changed outside the app; preserve or re-import it before continuing".into())
}

impl PendingFileChange {
    pub async fn apply(
        &mut self,
        store: &ContentStore,
    ) -> Result<(), StoreError> {
        let mut mutation_started = false;
        let result = self.apply_inner(store, &mut mutation_started).await;
        if result.is_err() {
            if mutation_started {
                store.rollback_journal(&self.journal).await?;
            } else {
                store.finish_journal(&self.journal).await?;
            }
        }
        result
    }

    pub(in crate::content_store) async fn apply_inner(
        &mut self,
        store: &ContentStore,
        mutation_started: &mut bool,
    ) -> Result<(), StoreError> {
        if journal_noop(&self.journal) {
            return Ok(());
        }
        if let Some((before, after)) = journal_move(&self.journal) {
            let source = store
                .instance_place(
                    &self.journal.instance_path,
                    &before.relative_path,
                )
                .await?;
            let target = store
                .instance_place(
                    &self.journal.instance_path,
                    &after.relative_path,
                )
                .await?;
            if store.check_place(&source, &before.sha512).await?
                != InstanceFileStatus::Healthy
            {
                return Err(StoreError::ChangedOutside(
                    "content changed before the toggle could be applied".into(),
                ));
            }
            if target.metadata().await?.is_some() {
                return Err(StoreError::DestinationExists);
            }
            *mutation_started = true;
            source.move_to(&target).await?;
            return Ok(());
        }
        if let Some(before) = &self.journal.before {
            let place = store
                .instance_place(
                    &self.journal.instance_path,
                    &before.relative_path,
                )
                .await?;
            match store.check_place(&place, &before.sha512).await? {
                InstanceFileStatus::Healthy => {
                    *mutation_started = true;
                    place.remove().await?;
                }
                InstanceFileStatus::Missing if !before.present => {}
                InstanceFileStatus::Missing => {
                    return Err(StoreError::ChangedOutside("content disappeared before the operation could be applied".into()));
                }
                InstanceFileStatus::Conflict => {
                    return Err(StoreError::ChangedOutside(
                        "content changed before the operation could be applied"
                            .into(),
                    ));
                }
            }
        }

        if let Some(after) = &mut self.journal.after
            && after.present
        {
            let stored_file = self
                .stored_file
                .as_ref()
                .ok_or(StoreError::Broken("missing content lease"))?;
            let place = store
                .instance_place(
                    &self.journal.instance_path,
                    &after.relative_path,
                )
                .await?;
            *mutation_started = true;
            after.storage_kind =
                Some(store.place_file(stored_file, &place).await?);
        }
        Ok(())
    }

    pub async fn commit(
        &self,
        tx: &mut Transaction<Sqlite>,
        file_id: Option<&str>,
    ) -> Result<(), StoreError> {
        if let (Some(file_id), Some(after)) = (file_id, &self.journal.after) {
            let storage_kind = after.storage_kind.ok_or(StoreError::Broken(
                "content storage method was not selected",
            ))?;
            catalog::set_file_storage(tx, file_id, &after.sha512, storage_kind)
                .await?;
        }
        catalog::finish_file_change(tx, &self.journal.id).await?;
        Ok(())
    }

    pub async fn rollback(
        &self,
        store: &ContentStore,
    ) -> Result<(), StoreError> {
        store.rollback_journal(&self.journal).await
    }
}
