use super::{ContentError, ContentFiles};
use crate::adapters::{filesystem, sqlite};
use crate::content_store::{
    FileContent, InstanceFileStatus, InstanceFileStorage, content_file_path,
    file_path_on_disk,
};
use crate::server_files;
use crate::{Instance, InstanceFile, RecordError};
use crate::{ModLoader, ProjectType};
use chrono::Utc;
use copal_files::Folder;
use std::collections::{HashMap, HashSet};
use std::ops::ControlFlow;
use uuid::Uuid;

use super::change::{ContentChange, ContentChangeResult, InstanceContent};

/// How many files are read to find where one that is gone went. Mostly it is the first.
const READ_PER_MISSING: usize = 4;

impl ContentFiles {
    pub async fn sync_content_files(
        &self,
        instance_id: &str,
    ) -> Result<Vec<InstanceFile>, ContentError> {
        let instance =
            sqlite::instance_rows::get_instance_by_id(instance_id, &self.pool)
                .await?
                .ok_or(RecordError::NoInstance)?;

        self.sync_instance_content_files(&instance).await
    }

    pub async fn sync_instance_content_files(
        &self,
        instance: &Instance,
    ) -> Result<Vec<InstanceFile>, ContentError> {
        if instance.kind.is_server() {
            return self.sync_server_content_files(instance).await;
        }
        let scanned = InstanceContent::with(
            &instance.id,
            self,
            |instance_content| async move {
                let instance = instance_content.instance();
                if instance.install_stage.is_installing() {
                    let files = sqlite::content_rows::get_instance_files(
                        &instance.id,
                        &self.pool,
                    )
                    .await?;
                    return Ok(ControlFlow::Break(files));
                }
                let snapshot = filesystem::scan_content_files(
                    &self.folders.instances,
                    &instance.path,
                )?
                .into_iter()
                .map(|file| (file.relative_path.clone(), file))
                .collect::<HashMap<_, _>>();
                let known_files = sqlite::content_rows::get_instance_files(
                    &instance.id,
                    &self.pool,
                )
                .await?;
                let known_bindings = crate::content_store::instance_storage(
                    &self.pool,
                    &instance.id,
                )
                .await?
                .into_iter()
                .map(|binding| (binding.file_id.clone(), binding))
                .collect::<HashMap<_, _>>();
                Ok(ControlFlow::Continue((
                    snapshot,
                    known_files,
                    known_bindings,
                )))
            },
        )
        .await?;
        let (snapshot, known_files, known_bindings) = match scanned {
            ControlFlow::Continue(scanned) => scanned,
            ControlFlow::Break(files) => return Ok(files),
        };

        // Warm hashes without the store lock; their stamps are checked again below.
        let mut changed_outside = HashSet::new();
        for file in &known_files {
            if let Some(binding) = known_bindings.get(&file.id)
                && self
                    .changed_outside_app(instance, file, binding)
                    .await
                    .unwrap_or(false)
            {
                changed_outside.insert(file.id.clone());
            }
        }

        let managed_paths = known_files
            .iter()
            .filter(|file| {
                known_bindings.contains_key(&file.id)
                    && !changed_outside.contains(&file.id)
            })
            .map(|file| file.relative_path.trim_end_matches(".disabled"))
            .collect::<HashSet<_>>();
        let unmanaged = snapshot
            .values()
            .filter(|file| {
                !managed_paths
                    .contains(file.relative_path.trim_end_matches(".disabled"))
            })
            .map(|file| file.stamp.clone())
            .collect();
        let hashes = self.hashes.get(unmanaged).await?;

        InstanceContent::with(&instance.id, self, |instance_content| async move {
    let instance = instance_content.instance();
    if instance.install_stage.is_installing() {
        return Ok(sqlite::content_rows::get_instance_files(
            &instance.id,
            &self.pool,
        )
        .await?);
    }
    let running =
        self.running.is_running(&instance.id);
    let renamed =
        !running && self.reconcile_instance_renames(instance).await?;
    let mut existing =
        sqlite::content_rows::get_instance_files(&instance.id, &self.pool)
            .await?;
    let mut bindings = crate::content_store::instance_storage(
        &self.pool,
        &instance.id,
    )
    .await?
    .into_iter()
    .map(|binding| (binding.file_id.clone(), binding))
    .collect::<HashMap<_, _>>();
    let scanned = filesystem::scan_content_files(
        &self.folders.instances,
        &instance.path,
    )?;
    let normalized = self.normalize_legacy_content_files(
        instance, &existing, &bindings, &scanned)
    .await?;
    if normalized {
        existing =
            sqlite::content_rows::get_instance_files(&instance.id, &self.pool)
                .await?;
    }
    let mut unbound = HashSet::new();
    for file in &existing {
        if changed_outside.contains(&file.id)
            && let Some(binding) = bindings.get(&file.id)
            && self.changed_outside_app(instance, file, binding).await?
        {
            unbound.insert(file.id.clone());
        }
    }
    bindings.retain(|file_id, _| !unbound.contains(file_id));
    let existing_by_path = existing
        .iter()
        .map(|file| (file.relative_path.as_str(), file))
        .collect::<HashMap<_, _>>();
    let existing_by_id = existing
        .iter()
        .map(|file| (file.id.as_str(), file))
        .collect::<HashMap<_, _>>();
    let managed_by_path = existing
        .iter()
        .filter(|file| bindings.contains_key(&file.id))
        .map(|file| (file.relative_path.trim_end_matches(".disabled"), file))
        .collect::<HashMap<_, _>>();
    let mut canonical_paths = HashSet::new();
    let mut duplicate_paths = HashSet::new();
    for file in &scanned {
        let canonical = file.relative_path.trim_end_matches(".disabled");
        if !canonical_paths.insert(canonical) {
            duplicate_paths.insert(canonical);
        }
    }
    let mut files = Vec::new();
    let mut saved_files = HashSet::new();
    for previous in &existing {
        let Some(binding) = bindings.get(&previous.id) else {
            continue;
        };
        let mut file = previous.clone();
        let content = self.content_store.file_content(previous).await?;
        let stored = matches!(content, FileContent::Stored { .. });
        let file_status = self
            .content_store
            .check_instance_file_cached(instance, previous, binding)
            .await?;
        file.missing = !stored || file_status != InstanceFileStatus::Healthy;
        if !file.enabled
            && file.missing
            && stored
            && file_status == InstanceFileStatus::Missing
            && !running
        {
            file = match instance_content
                .apply_change(ContentChange::Toggle {
                    project_path: &file.relative_path,
                    desired_enabled: Some(false),
                })
                .await?
            {
                ContentChangeResult::File(file) => file,
                _ => unreachable!("repair mutations return a content file"),
            };
            saved_files.insert(file.id.clone());
        }
        if file.missing != previous.missing {
            file.modified_at = Utc::now();
        }
        files.push(file);
    }
    for scanned in &scanned {
        let canonical_path =
            scanned.relative_path.trim_end_matches(".disabled");
        let previous = existing_by_path
            .get(scanned.relative_path.as_str())
            .or_else(|| {
                (!duplicate_paths.contains(canonical_path))
                    .then(|| existing_by_path.get(canonical_path))
                    .flatten()
            })
            .copied();
        if let Some(file) = managed_by_path.get(canonical_path) {
            if content_file_path(file) != scanned.relative_path {
                tracing::warn!(
                    instance_id = %instance.id,
                    path = %scanned.relative_path,
                    "Ignoring content at the inactive form of a managed path"
                );
            }
            continue;
        }
        let Some(hash) = hashes
            .get(&scanned.stamp)
            .filter(|_| {
                snapshot
                    .get(&scanned.relative_path)
                    .is_some_and(|previous| {
                        previous.stamp == scanned.stamp
                            && previous.is_symlink == scanned.is_symlink
                            && previous.has_linked_parent
                                == scanned.has_linked_parent
                    })
            })
        else {
            if let Some(previous) = previous {
                let mut file = previous.clone();
                file.missing = false;
                files.push(file);
            }
            continue;
        };
        let mut file = InstanceFile {
            id: previous
                .map(|file| file.id.clone())
                .unwrap_or_else(instance_file_id),
            instance_id: instance.id.clone(),
            relative_path: scanned.relative_path.clone(),
            file_name: scanned.file_name.clone(),
            enabled: scanned.enabled,
            sha1: hash.clone(),
            size: scanned.size,
            missing: false,
            added_at: previous
                .map(|file| file.added_at)
                .unwrap_or_else(Utc::now),
            modified_at: Utc::now(),
        };
        if let Some(previous) = previous {
            file.relative_path.clone_from(&previous.relative_path);
            file.file_name.clone_from(&previous.file_name);
            if is_content_unchanged(&file, previous) {
                file.modified_at = previous.modified_at;
            }
        } else if !duplicate_paths.contains(canonical_path) {
            file.relative_path = canonical_path.to_string();
            file.file_name =
                scanned.file_name.trim_end_matches(".disabled").to_string();
        }
        files.push(file);
    }
    let present_ids = files
        .iter()
        .map(|file| file.id.as_str())
        .collect::<HashSet<_>>();
    let missing = existing
        .iter()
        .filter(|file| !present_ids.contains(file.id.as_str()) && !file.missing)
        .collect::<Vec<_>>();
    let changed_paths = missing
        .iter()
        .copied()
        .chain(files.iter().filter(|file| {
            existing
                .iter()
                .find(|previous| previous.id == file.id)
                .is_none_or(|previous| {
                    previous.missing != file.missing
                        || previous.enabled != file.enabled
                        || previous.sha1 != file.sha1
                        || previous.relative_path != file.relative_path
                })
        }))
        .map(|file| file.relative_path.clone())
        .collect::<Vec<_>>();
    let changed = renamed
        || normalized
        || !unbound.is_empty()
        || !changed_paths.is_empty();
    let stored = self
        .pool
        .with_transaction(async |tx| {
            for file_id in &unbound {
                sqlite::content_rows::remove_file_storage(
                    &mut *tx, file_id,
                )
                .await?;
            }
            for file in missing {
                sqlite::content_rows::set_instance_file_missing(
                    &file.id, true, &mut *tx,
                )
                .await?;
            }
            let mut stored = Vec::new();
            for file in files {
                if saved_files.contains(&file.id)
                    || existing_by_id.get(file.id.as_str()).is_some_and(
                        |previous| {
                            is_content_unchanged(&file, previous)
                                && file.modified_at.timestamp()
                                    == previous.modified_at.timestamp()
                        },
                    )
                {
                    stored.push(file);
                } else {
                    stored.push(
                        sqlite::content_rows::upsert_instance_file(
                            &file, &mut *tx,
                        )
                        .await?,
                    );
                }
            }
            Ok::<_, ContentError>(stored)
        })
        .await?;
    if changed {
        crate::commands::mark_shared_instance_stale(&instance.id, &self.pool).await?;
        crate::changes::paths(&self.pool, &self.changed_paths,
            &instance.id,
            changed_paths,
        );
    }
    Ok(stored)
})
.await
    }

    async fn changed_outside_app(
        &self,
        instance: &Instance,
        file: &InstanceFile,
        binding: &InstanceFileStorage,
    ) -> Result<bool, ContentError> {
        Ok(
            match self
                .content_store
                .check_instance_file_cached(instance, file, binding)
                .await?
            {
                InstanceFileStatus::Conflict => true,
                InstanceFileStatus::Missing => false,
                InstanceFileStatus::Healthy => !matches!(
                    self.content_store
                        .file_content_with_binding(binding.clone())
                        .await?,
                    FileContent::Stored { .. }
                ),
            },
        )
    }

    /// Call only while holding both the instance content lock and the content store lock.
    /// Minecraft must not be running for this instance.
    pub async fn reconcile_instance_renames(
        &self,
        instance: &Instance,
    ) -> Result<bool, ContentError> {
        let files =
            sqlite::content_rows::get_instance_files(&instance.id, &self.pool)
                .await?;
        let bindings =
            crate::content_store::instance_storage(&self.pool, &instance.id)
                .await?
                .into_iter()
                .map(|binding| (binding.file_id.clone(), binding))
                .collect::<HashMap<_, _>>();
        let mut missing = Vec::new();
        for file in &files {
            if let Some(binding) = bindings.get(&file.id) {
                let place = self
                    .content_store
                    .instance_place(&instance.path, &content_file_path(file))
                    .await?;
                if place.metadata().await?.is_none() {
                    missing.push((file, binding));
                }
            }
        }
        if missing.is_empty() {
            return Ok(false);
        }
        let scanned = filesystem::scan_content_files(
            &self.folders.instances,
            &instance.path,
        )?;
        let mut renames = Vec::new();
        // For all of them together: a game can make thousands of files as large as the one it
        // removed, and everything waits while we read them.
        let mut may_read = missing.len() * READ_PER_MISSING;
        for candidate in &scanned {
            if candidate.is_symlink
                || candidate.has_linked_parent
                || !crate::content_store::is_managed_content_path(
                    &candidate.relative_path,
                )
            {
                continue;
            }
            let canonical =
                candidate.relative_path.trim_end_matches(".disabled");
            let target = files.iter().find(|file| {
                file.relative_path == canonical
                    || file.relative_path == candidate.relative_path
            });
            if target.is_some_and(|file| {
                file.relative_path != canonical
                    || bindings.contains_key(&file.id)
            }) {
                continue;
            }
            let possible = missing
                .iter()
                .filter(|(file, _)| {
                    file.size == candidate.size
                        && file.enabled == candidate.enabled
                        && project_type_for_file(file)
                            == crate::addon_files::project_type_from_relative_path(
                                &candidate.relative_path,
                            )
                })
                .collect::<Vec<_>>();
            if possible.is_empty() {
                continue;
            }
            let Some(left) = may_read.checked_sub(1) else {
                break;
            };
            may_read = left;
            let place = self
                .content_store
                .instance_place(&instance.path, &candidate.relative_path)
                .await?;
            let content = place.content(candidate.size).await?;
            let matches = possible
                .into_iter()
                .filter(|(_, binding)| {
                    content.status(&binding.blob_sha512)
                        == InstanceFileStatus::Healthy
                })
                .collect::<Vec<_>>();
            if matches.len() != 1 {
                continue;
            }
            let (source, binding) = *matches[0];
            renames.push((source, binding, candidate));
        }
        let mut changed = false;
        for (source, binding, candidate) in &renames {
            if renames
                .iter()
                .filter(|(file, _, _)| file.id == source.id)
                .count()
                != 1
            {
                continue;
            }
            let canonical =
                candidate.relative_path.trim_end_matches(".disabled");
            let mut renamed = (*source).clone();
            renamed.relative_path = canonical.to_string();
            if self
                .content_store
                .check_instance_file(instance, source, binding)
                .await?
                != InstanceFileStatus::Missing
                || self
                    .content_store
                    .check_instance_file(instance, &renamed, binding)
                    .await?
                    != InstanceFileStatus::Healthy
            {
                continue;
            }
            self.pool
                .with_transaction(async |tx| {
                    sqlite::content_rows::rename_instance_file(
                        &instance.id,
                        &source.relative_path,
                        canonical,
                        candidate.file_name.trim_end_matches(".disabled"),
                        source.enabled,
                        &mut *tx,
                    )
                    .await?;
                    Ok::<_, ContentError>(())
                })
                .await?;
            changed = true;
        }
        if changed {
            crate::commands::mark_shared_instance_stale(
                &instance.id,
                &self.pool,
            )
            .await?;
        }
        Ok(changed)
    }
}

/// Whether a rescanned file matches what is already stored, ignoring
/// `modified_at` — which records when the file last actually changed, not when
/// it was last looked at.
fn is_content_unchanged(
    candidate: &InstanceFile,
    previous: &InstanceFile,
) -> bool {
    candidate.relative_path == previous.relative_path
        && candidate.file_name == previous.file_name
        && candidate.enabled == previous.enabled
        && candidate.sha1 == previous.sha1
        && candidate.size == previous.size
        && candidate.missing == previous.missing
}

impl ContentFiles {
    pub(super) async fn normalize_legacy_content_files(
        &self,
        instance: &Instance,
        existing: &[InstanceFile],
        bindings: &HashMap<String, crate::content_store::InstanceFileStorage>,
        scanned: &[filesystem::ScannedContentFile],
    ) -> Result<bool, ContentError> {
        let mut renames = Vec::new();
        for scanned in scanned {
            let canonical = scanned.relative_path.trim_end_matches(".disabled");
            let disabled = format!("{canonical}.disabled");
            let source =
                existing.iter().find(|file| file.relative_path == disabled);
            let target =
                existing.iter().find(|file| file.relative_path == canonical);
            let Some(source) = source.or(target) else {
                continue;
            };
            if bindings.contains_key(&source.id)
                || target.is_some_and(|file| bindings.contains_key(&file.id))
                || source.relative_path == canonical
                    && source.enabled == scanned.enabled
            {
                continue;
            }
            let opposite = file_path_on_disk(canonical, !scanned.enabled);
            let opposite =
                self.folders.instances.join(&instance.path).join(opposite);
            match tokio::fs::symlink_metadata(opposite).await {
                Ok(_) => continue,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
            renames.push((
                source,
                canonical,
                scanned.file_name.trim_end_matches(".disabled"),
                scanned.enabled,
            ));
        }
        if renames.is_empty() {
            return Ok(false);
        }
        self
        .pool
        .with_transaction(async |tx| {
            for (source, canonical, file_name, enabled) in renames {
                if let Some(file) = sqlite::content_rows::rename_instance_file(
                    &instance.id,
                    &source.relative_path,
                    canonical,
                    file_name,
                    enabled,
                    &mut *tx,
                )
                .await?
                    && let Some(content_set_id) =
                        &instance.applied_content_set_id
                {
                    sqlite::content_rows::set_content_entry_enabled_for_file(
                        content_set_id,
                        &file.id,
                        enabled,
                        &mut *tx,
                    )
                    .await?;
                }
            }
            Ok::<_, ContentError>(())
        })
        .await?;
        Ok(true)
    }
}

pub fn project_type_for_file(file: &InstanceFile) -> Option<ProjectType> {
    crate::addon_files::project_type_from_relative_path(&file.relative_path)
}

impl ContentFiles {
    /// Runs `work` on the addons in a server's folder, off this task. Without a folder it has none.
    async fn scan_server<T: Default + Send + 'static>(
        &self,
        instance: &Instance,
        work: impl FnOnce(&Folder, Vec<ServerAddon>) -> T + Send + 'static,
    ) -> Result<T, ContentError> {
        let loader = sqlite::content_rows::get_applied_content_set(
            &instance.id,
            &self.pool,
        )
        .await?
        .map_or(ModLoader::Vanilla, |set| set.loader);
        let dir = self.folders.instances.join(&instance.path);
        let done = tokio::task::spawn_blocking(move || {
            let folder = Folder::open(&dir).ok()?;
            let scanned = scan_server_addons(&folder, loader);
            Some(work(&folder, scanned))
        })
        .await
        .map_err(std::io::Error::from)?;
        Ok(done.unwrap_or_default())
    }

    /// The size and SHA-1 of each addon on disk that is not registered, by its path there.
    async fn hash_new_server_addons(
        &self,
        instance: &Instance,
    ) -> Result<HashMap<String, (u64, String)>, ContentError> {
        let known =
            sqlite::content_rows::get_instance_files(&instance.id, &self.pool)
                .await?
                .into_iter()
                .map(|file| file.relative_path)
                .collect::<HashSet<_>>();
        self.scan_server(instance, move |folder, scanned| {
            scanned
                .into_iter()
                .filter(|addon| !known.contains(&addon.path))
                .filter_map(|addon| {
                    let path = addon.on_disk();
                    let sha1 = folder.sha1(&path).ok()??;
                    Some((path, (addon.size, sha1)))
                })
                .collect()
        })
        .await
    }

    /// A server's addon files on disk, registered so the content routes find them. The rows a pack
    /// install keeps (configs, client-only files, sides) are its own, and are left alone.
    async fn sync_server_content_files(
        &self,
        instance: &Instance,
    ) -> Result<Vec<InstanceFile>, ContentError> {
        // Before the locks, which every instance waits for: a server can hold many large files.
        let hashes = self.hash_new_server_addons(instance).await?;
        let changed_paths =
            InstanceContent::with(&instance.id, self, |_content| async move {
                let existing = sqlite::content_rows::get_instance_files(
                    &instance.id,
                    &self.pool,
                )
                .await?;
                let tracked = sqlite::content_rows::tracked_files(
                    &self.pool,
                    &instance.id,
                )
                .await?
                .into_iter()
                .map(|(row, _)| row.relative_path)
                .collect::<HashSet<_>>();
                let scanned =
                    self.scan_server(instance, |_, scanned| scanned).await?;
                let on_disk = scanned
                    .iter()
                    .map(|addon| addon.path.as_str())
                    .collect::<HashSet<_>>();
                let mut changed_paths = Vec::new();
                self.pool
                    .with_transaction(async |tx| {
                        for addon in &scanned {
                            let previous = existing
                                .iter()
                                .find(|file| file.relative_path == addon.path);
                            let file = match previous {
                                Some(file)
                                    if file.missing
                                        || file.enabled == addon.enabled =>
                                {
                                    continue;
                                }
                                Some(file) => InstanceFile {
                                    enabled: addon.enabled,
                                    modified_at: Utc::now(),
                                    ..file.clone()
                                },
                                None => {
                                    // Without a hash it came or changed since, which the next
                                    // sync sees, or it cannot be read.
                                    let Some((_, sha1)) = hashes
                                        .get(&addon.on_disk())
                                        .filter(|(size, _)| {
                                            *size == addon.size
                                        })
                                    else {
                                        continue;
                                    };
                                    let now = Utc::now();
                                    InstanceFile {
                                        id: instance_file_id(),
                                        instance_id: instance.id.clone(),
                                        relative_path: addon.path.clone(),
                                        file_name: addon.file_name().to_owned(),
                                        enabled: addon.enabled,
                                        sha1: sha1.clone(),
                                        size: addon.size,
                                        missing: false,
                                        added_at: now,
                                        modified_at: now,
                                    }
                                }
                            };
                            sqlite::content_rows::upsert_instance_file(
                                &file, &mut *tx,
                            )
                            .await?;
                            changed_paths.push(addon.path.clone());
                        }
                        for file in &existing {
                            if !file.missing
            && !on_disk.contains(file.relative_path.as_str())
            && !tracked.contains(&file.relative_path)
            && crate::addon_files::server_addon_type(
                &file.relative_path,
            )
            .is_some()
        {
            sqlite::content_rows::remove_instance_file_by_relative_path(
                &instance.id,
                &file.relative_path,
                &mut *tx,
            )
            .await?;
            changed_paths.push(file.relative_path.clone());
        }
                        }
                        Ok::<_, ContentError>(())
                    })
                    .await?;
                Ok(changed_paths)
            })
            .await?;
        if !changed_paths.is_empty() {
            crate::changes::paths(
                &self.pool,
                &self.changed_paths,
                &instance.id,
                changed_paths,
            );
        }
        Ok(
            sqlite::content_rows::get_instance_files(&instance.id, &self.pool)
                .await?,
        )
    }
}

/// An addon file on a server's disk.
struct ServerAddon {
    /// The enabled path, which its row uses.
    path: String,
    enabled: bool,
    size: u64,
}

impl ServerAddon {
    fn on_disk(&self) -> String {
        file_path_on_disk(&self.path, self.enabled)
    }

    fn file_name(&self) -> &str {
        self.path.rsplit('/').next().unwrap_or(&self.path)
    }
}

/// Every addon file in the folders a server with `loader` reads: plugins on Paper, mods on a
/// modded server, and datapacks in its world on all of them.
fn scan_server_addons(folder: &Folder, loader: ModLoader) -> Vec<ServerAddon> {
    let datapacks = format!("{}/datapacks", server_files::level_name(folder));
    let folders = match loader {
        ModLoader::Paper => vec![ProjectType::Plugin.get_folder(), &datapacks],
        ModLoader::Vanilla => vec![datapacks.as_str()],
        _ => vec![ProjectType::Mod.get_folder(), &datapacks],
    };
    let mut addons = Vec::new();
    for dir in folders {
        let Ok(entries) =
            folder.open_dir(Some(dir)).and_then(|dir| dir.entries())
        else {
            continue;
        };
        for entry in entries.filter_map(Result::ok) {
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            let enabled_name = name.trim_end_matches(".disabled");
            if !metadata.is_file()
                || !(enabled_name.ends_with(".jar")
                    || enabled_name.ends_with(".zip"))
            {
                continue;
            }
            addons.push(ServerAddon {
                path: format!("{dir}/{enabled_name}"),
                enabled: enabled_name.len() == name.len(),
                size: metadata.len(),
            });
        }
    }
    addons
}

pub(super) fn instance_file_id() -> String {
    format!("instance-file:{}", Uuid::new_v4())
}
