//! The content of an instance that the Files tab leaves alone, and writing around it.

use super::Files;
use crate::ErrorKind;
use crate::state::content_store;
use crate::state::content_store::{content_file_path, validate_relative};
use crate::state::instances::adapters::sqlite::{content_rows, instance_rows};
use anyhow::bail;
use rsfx::sql_sqlite::SqliteClient;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use tokio::fs;

/// Lowercased paths of an instance's managed content, and every directory
/// containing it, which the Files tab must not write.
pub(crate) struct ManagedPaths {
    files: HashSet<String>,
    directories: HashSet<String>,
}

impl ManagedPaths {
    pub(crate) async fn load(
        instance_id: &str,
        pool: &SqliteClient,
    ) -> crate::Result<Self> {
        let bindings =
            content_store::instance_storage(pool, instance_id).await?;
        let bound = bindings
            .iter()
            .map(|binding| binding.file_id.as_str())
            .collect::<HashSet<_>>();
        let mut managed = Self {
            files: HashSet::new(),
            directories: HashSet::new(),
        };
        for file in content_rows::get_instance_files(instance_id, pool).await? {
            if !bound.contains(file.id.as_str()) {
                continue;
            }
            let relative_path = file.relative_path.to_lowercase();
            for (index, _) in relative_path.match_indices('/') {
                managed
                    .directories
                    .insert(relative_path[..index].to_string());
            }
            managed
                .files
                .insert(content_file_path(&file).to_lowercase());
            managed.files.insert(relative_path);
        }
        Ok(managed)
    }

    pub(crate) fn ensure_writable(&self, path: &str) -> crate::Result<()> {
        if path
            .split('/')
            .next()
            .is_some_and(|part| part.eq_ignore_ascii_case("mods"))
        {
            bail!(ErrorKind::InputError(
                "the mods folder is read-only in Files; manage mods from the Content tab"
                    .to_string(),
            ));
        }
        let path = path.to_lowercase();
        if self.files.contains(&path) || self.directories.contains(&path) {
            bail!(ErrorKind::InputError(
                "managed content is read-only in Files; use the Content tab"
                    .to_string(),
            ));
        }
        Ok(())
    }
}

/// Writes many files into one instance, checking each against managed content
/// loaded once rather than per file.
pub(crate) struct InstanceFileWriter {
    files: Files,
    instance_id: String,
    instance_path: String,
    managed: ManagedPaths,
}

impl InstanceFileWriter {
    async fn new(files: &Files, instance_id: &str) -> crate::Result<Self> {
        let instance =
            instance_rows::get_instance_by_id(instance_id, &files.pool)
                .await?
                .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
        Ok(Self {
            files: files.clone(),
            instance_id: instance_id.to_string(),
            instance_path: instance.path,
            managed: ManagedPaths::load(instance_id, &files.pool).await?,
        })
    }

    pub(crate) async fn destination(
        &self,
        path: &str,
    ) -> crate::Result<PathBuf> {
        let path = path.trim_start_matches('/');
        if path.is_empty() {
            bail!(ErrorKind::InputError(
                "the instance directory cannot be changed in the Files tab"
                    .to_string(),
            ));
        }
        validate_relative(path)?;
        self.managed.ensure_writable(path)?;
        let destination = self.files.path(&self.instance_path, path).await?;
        if let Ok(metadata) = fs::symlink_metadata(&destination).await
            && metadata.file_type().is_symlink()
        {
            bail!(ErrorKind::InputError(
                "Files cannot access a symbolic link or its target".to_string()
            ));
        }
        Ok(destination)
    }

    /// Streams `reader` into an instance file, replacing any file already
    /// there. The contents are only kept when exactly `expected_size` bytes
    /// are read, and the instance is only locked to move the finished file
    /// into place.
    pub(crate) async fn write_from_reader(
        &self,
        path: &str,
        reader: impl tokio::io::AsyncRead + Unpin,
        expected_size: u64,
    ) -> crate::Result<()> {
        use tokio::io::AsyncReadExt;

        let destination = self.destination(path).await?;
        let parent = destination.parent().ok_or(ErrorKind::InputError(
            "invalid file destination".to_string(),
        ))?;
        fs::create_dir_all(parent).await?;
        let parent = parent.to_path_buf();
        let temporary = tokio::task::spawn_blocking(move || {
            tempfile::NamedTempFile::new_in(parent)
                .map(|file| file.into_temp_path())
        })
        .await??;
        let mut file = fs::File::options().write(true).open(&temporary).await?;
        let written = tokio::io::copy(
            &mut reader.take(expected_size.saturating_add(1)),
            &mut file,
        )
        .await?;
        if written != expected_size {
            bail!("{path} has an unexpected size");
        }
        file.sync_all().await?;
        drop(file);

        let place = self.files.store_files.with_permit(Box::pin(async {
            self.destination(path).await?;
            // On this task: another thread would still do it after a cancel, while the undo runs.
            temporary
                .persist(destination)
                .map_err(|error| error.error)?;
            Ok(())
        }));
        self.files.locks.content(&self.instance_id, place).await
    }
}

impl Files {
    pub(crate) async fn writer(
        &self,
        instance_id: &str,
    ) -> crate::Result<InstanceFileWriter> {
        InstanceFileWriter::new(self, instance_id).await
    }

    /// The files the content store placed in an instance's folder, as paths relative to it.
    pub async fn store_paths(
        &self,
        instance_id: &str,
    ) -> crate::Result<HashSet<String>> {
        let bound = content_store::instance_storage(&self.pool, instance_id)
            .await?
            .into_iter()
            .map(|binding| binding.file_id)
            .collect::<HashSet<_>>();
        Ok(content_rows::get_instance_files(instance_id, &self.pool)
            .await?
            .iter()
            .filter(|file| bound.contains(&file.id))
            .map(content_file_path)
            .collect())
    }

    /// Refuses a save into the App's own store or instance directories, or over a symbolic link.
    pub async fn check_save_destination(
        &self,
        destination: &Path,
    ) -> crate::Result<()> {
        let parent = destination.parent().ok_or(ErrorKind::InputError(
            "invalid save destination".to_string(),
        ))?;
        let canonical_parent = fs::canonicalize(parent).await?;
        let store = fs::canonicalize(self.directories.store_dir()).await?;
        let profiles =
            fs::canonicalize(self.directories.instances_dir()).await?;
        if canonical_parent.starts_with(&store)
            || canonical_parent.starts_with(&profiles)
        {
            bail!(ErrorKind::InputError(
                "save a copy outside the store and instance directories"
                    .to_string(),
            ));
        }
        if fs::symlink_metadata(destination)
            .await
            .is_ok_and(|metadata| metadata.file_type().is_symlink())
        {
            bail!(ErrorKind::InputError(
                "cannot save over a symbolic link".to_string()
            ));
        }
        Ok(())
    }
}
