use crate::ErrorKind;
use crate::api::instance::{
    AppliedFiles, all_applied_files, restore_applied_files,
};
use crate::api::pack::sandboxed_install::{kept_pack, open_folder};
use crate::install::plan::is_properties;
use crate::install::ready::OWNER_KIND;
use crate::state::{DirectoryInfo, Engine};
use crate::workflows::Runs;
use ::instances::{
    ContentSetRemoteRef, ContentSetRemoteRefType, ContentSetSyncProvider,
    ContentSetSyncState, InstanceFile, InstanceMetadata, ProjectType,
    RecordError,
    adapters::sqlite::{
        content_rows::{self, ContentEntryRow},
        instance_rows,
    },
    addon_files::server_addon_type,
    apply,
    content::ContentError,
    content_store::ContentStore,
    io::{IoSemaphore, sync_files},
    paths::{PathError, file_path_on_disk, is_content_path},
    server_files::PROPERTIES,
};
use anyhow::{Context, bail};
use async_walkdir::WalkDir;
use chrono::Utc;
use copal_files::Folder;
use futures::StreamExt;
use rsfx::sql_sqlite::SqliteClient;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;

const SHARED_INSTANCE_ROLLBACK_FILE: &str = "rollback.json";
const SHARED_INSTANCE_ROLLBACK_INSTANCE_DIR: &str = "instance";
/// The pack the server followed, in its backup.
const KEPT_PACK: &str = "pack.mrpack";
/// The SHA-1 of the `server.properties` that the install made, in the backup.
const MADE_PROPERTIES: &str = "properties.sha1";

#[derive(Deserialize, Serialize)]
struct SharedInstanceUpdateRollback {
    files: Vec<InstanceFile>,
    entries: Vec<ContentEntryRow>,
    #[serde(default)]
    bindings: Vec<::instances::content_store::InstanceFileStorage>,
    #[serde(default)]
    missing_file_ids: std::collections::HashSet<String>,
    /// The files the backup holds itself, by file id, with the SHA-512 each had then. A server
    /// keeps the hash it installed for a plugin that changed on disk since.
    #[serde(default)]
    copied_files: std::collections::HashMap<String, String>,
    #[serde(default)]
    scoped_paths: Option<Vec<String>>,
    /// Folders of a server the backup holds only the addons of, not the plugin data or the world
    /// beside them.
    #[serde(default)]
    addon_folders: Vec<String>,
    /// Without the ones of the version it is put back to, the next update takes every config for the
    /// player's own and leaves out what changed in the share.
    #[serde(default)]
    applied_share: Option<AppliedFiles>,
    /// The files the player locked, by id.
    #[serde(default)]
    locked: std::collections::HashSet<String>,
    /// What a pack or a share had placed.
    placed: std::collections::BTreeMap<String, apply::Placed>,
}

/// Waits until everything at `paths`, and their names up to `root`, are on disk.
async fn on_disk(root: &Path, paths: Vec<PathBuf>) -> std::io::Result<()> {
    let root = root.to_owned();
    tokio::task::spawn_blocking(move || sync_files(&root, &paths)).await?
}

/// Ends what a program that stopped left half done in the instance's files, for whoever reads or
/// changes them outside of an install. One that is not there has none.
pub async fn settle_files(
    engine: &Engine,
    instance_id: &str,
) -> Result<(), ContentError> {
    let settled = engine.content_files.settle(instance_id);
    match engine.instance_locks.content(instance_id, settled).await {
        Err(ContentError::Records(RecordError::NoInstance)) => Ok(()),
        settled => settled,
    }
}

/// Backs the instance up for an update by `owner`, a run. With `scoped_paths`, only
/// those instance-relative files and folders are backed up, and on a server also its plugins, its
/// world's data packs and every file the engine recorded, as a pack install deletes the ones the
/// new pack dropped. A path that does not exist yet is removed again on rollback. A scoped folder
/// that is a link is left out, and a scoped path behind a link is refused.
pub(crate) async fn prepare_instance_update_backup(
    owner: &str,
    metadata: &InstanceMetadata,
    scoped_paths: Option<Vec<String>>,
    state: &Engine,
) -> crate::Result<PathBuf> {
    let _lease = state.content_store.lease().await;
    state
        .instance_locks
        .content(&metadata.instance.id, async {
            state
                .content_store
                .with_files(async {
                    if state.process_manager.is_running(&metadata.instance.id) {
                        bail!(ErrorKind::InputError(
                    "stop this instance before backing it up for an update"
                        .to_string(),
                ));
                    }
                    let staging_dir =
                        instance_update_backup_dir(owner, &state.directories);
                    delete_backup(&staging_dir).await?;
                    ::instances::io::create_dir_all(&staging_dir).await?;

                    let result = async {
                        state
                            .content_files
                            .settle(&metadata.instance.id)
                            .await?;
                        let placed = apply::placed_files(
                            &state.pool,
                            &metadata.instance.id,
                        )
                        .await?;
                        state
                            .content_files
                            .reconcile_instance_renames(&metadata.instance)
                            .await?;
                        let mut files = content_rows::get_instance_files(
                            &metadata.instance.id,
                            &state.pool,
                        )
                        .await?;
                        let entries = content_rows::content_entry_rows(
                            &metadata.instance.id,
                            &state.pool,
                        )
                        .await?;
                        let bindings =
                            ::instances::content_store::instance_storage(
                                &state.pool,
                                &metadata.instance.id,
                            )
                            .await?;
                        let mut missing_file_ids =
                            std::collections::HashSet::new();
                        let mut copied_files = std::collections::HashMap::new();
                        for binding in &bindings {
                            let file = files
                        .iter_mut()
                        .find(|file| file.id == binding.file_id)
                        .ok_or(ErrorKind::InputError(
                            "backup content reference has no file record"
                                .to_string(),
                        ))?;
                            let file_status = state
                                .content_store
                                .check_instance_file(
                                    &metadata.instance,
                                    file,
                                    binding,
                                )
                                .await?;
                            file.missing = file_status
                == ::instances::content_store::InstanceFileStatus::Missing;
                            if file.missing {
                                missing_file_ids.insert(file.id.clone());
                                continue;
                            }
                            if file_status
                != ::instances::content_store::InstanceFileStatus::Healthy
                || state
                    .content_store
                    .lookup_replaceable(&binding.blob_sha512)
                    .await
                    .is_none()
            {
                let path = state
                    .directories
                    .instances_dir()
                    .join(&metadata.instance.path)
                    .join(::instances::paths::content_file_path(file));
                // Turned off or on by hand, it is on disk under its other name only.
                if symlink_metadata(&path).await?.is_none() {
                    missing_file_ids.insert(file.id.clone());
                    continue;
                }
                let hashes =
                    ::instances::content_hash::hash_changed_file(&path).await?;
                copied_files.insert(file.id.clone(), hashes.sha512);
            }
                        }
                        let skipped: std::collections::HashSet<String> = files
                            .iter()
                            .filter(|file| {
                                bindings
                                    .iter()
                                    .any(|binding| binding.file_id == file.id)
                                    && !copied_files.contains_key(&file.id)
                            })
                            .map(::instances::paths::content_file_path)
                            .collect();
                        let retained = bindings
                            .iter()
                            .map(|binding| binding.blob_sha512.clone())
                            .collect::<Vec<_>>();
                        let instance_path = state
                            .directories
                            .instances_dir()
                            .join(&metadata.instance.path);
                        let scoped_paths = match scoped_paths {
                            Some(paths) => {
                                let mut paths =
                                    outside_links(&instance_path, paths)
                                        .await?;
                                if metadata.instance.kind.is_server() {
                                    let recorded = files
                                        .iter()
                                        .map(|file| &file.relative_path);
                                    for path in recorded.chain(placed.keys()) {
                                        if !matches!(
                                            in_the_way(&instance_path, path)
                                                .await?,
                                            Some(InTheWay::Link(_))
                                        ) {
                                            paths.push(path.clone());
                                        }
                                    }
                                    // An install replaces a file that is turned off under its other name.
                                    let off = paths
                                        .iter()
                                        .map(|path| {
                                            file_path_on_disk(path, false)
                                        })
                                        .collect::<Vec<_>>();
                                    paths.extend(off);
                                }
                                Some(outermost_paths(paths))
                            }
                            None => None,
                        };
                        let backup_path = staging_dir
                            .join(SHARED_INSTANCE_ROLLBACK_INSTANCE_DIR);
                        // A restore needs it, even when the instance has none of the paths yet.
                        ::instances::io::create_dir_all(&backup_path).await?;
                        let mut addon_folders = Vec::new();
                        match &scoped_paths {
                            Some(paths) => {
                                if metadata.instance.kind.is_server() {
                                    for folder in server_addon_folders(
                                        &instance_path,
                                        &files,
                                        paths,
                                    )
                                    .await?
                                    {
                                        // Reading it through a link could delete files elsewhere.
                                        let Some(addons) = addon_files(
                                            &instance_path,
                                            &folder,
                                        )
                                        .await?
                                        else {
                                            continue;
                                        };
                                        for addon in &addons {
                                            if !skipped.contains(addon)
                                                && !paths.contains(addon)
                                            {
                                                copy_path(
                                            &instance_path.join(addon),
                                            &backup_path.join(addon),
                                            &std::collections::HashSet::new(),
                                            &state.io_semaphore,
                                        )
                                        .await?;
                                            }
                                        }
                                        addon_folders.push(folder);
                                    }
                                }
                                for path in paths {
                                    let prefix = format!("{path}/");
                                    let skipped = skipped
                                        .iter()
                                        .filter_map(|skipped| {
                                            skipped.strip_prefix(&prefix)
                                        })
                                        .map(str::to_string)
                                        .collect();
                                    copy_path(
                                        &instance_path.join(path),
                                        &backup_path.join(path),
                                        &skipped,
                                        &state.io_semaphore,
                                    )
                                    .await?;
                                }
                            }
                            None => {
                                copy_directory(
                                    &instance_path,
                                    &backup_path,
                                    &skipped,
                                    &state.io_semaphore,
                                )
                                .await?;
                            }
                        }
                        if metadata.instance.kind.is_server() {
                            copy_path(
                                &kept_pack(state, &metadata.instance.id),
                                &staging_dir.join(KEPT_PACK),
                                &std::collections::HashSet::new(),
                                &state.io_semaphore,
                            )
                            .await?;
                        }
                        let snapshot = SharedInstanceUpdateRollback {
                            files,
                            entries,
                            bindings,
                            missing_file_ids,
                            copied_files,
                            scoped_paths,
                            addon_folders,
                            placed,
                            applied_share: all_applied_files(
                                &metadata.instance.id,
                                &state.pool,
                            )
                            .await?,
                            locked: content_rows::get_locked_instance_file_ids(
                                &metadata.instance.id,
                                &state.pool,
                            )
                            .await?,
                        };
                        // That file says the backup is whole, also after a power cut.
                        on_disk(
                            &state.directories.metadata_dir(),
                            vec![staging_dir.clone()],
                        )
                        .await?;
                        ::instances::io::write(
                            staging_dir.join(SHARED_INSTANCE_ROLLBACK_FILE),
                            serde_json::to_vec(&snapshot)?,
                        )
                        .await?;
                        state
                            .content_store
                            .retain("rollback", owner, &retained)
                            .await?;

                        Ok::<(), crate::Error>(())
                    }
                    .await;

                    if result.is_err() {
                        let _ = delete_backup(&staging_dir).await;
                        let _ = state
                            .content_store
                            .release("rollback", owner)
                            .await;
                    }
                    result?;
                    Ok(staging_dir)
                })
                .await
        })
        .await
}

pub(crate) fn instance_update_backup_dir(
    owner: &str,
    directories: &DirectoryInfo,
) -> PathBuf {
    directories.install_backups_dir().join(owner)
}

/// Whether `staging_dir` holds a whole backup: its snapshot is written last.
pub(crate) async fn instance_update_backup_is_complete(
    staging_dir: &Path,
) -> crate::Result<bool> {
    Ok(
        tokio::fs::try_exists(staging_dir.join(SHARED_INSTANCE_ROLLBACK_FILE))
            .await?,
    )
}

/// Deletes a backup, if there is one. Its snapshot goes first, also after a power cut, so one whose
/// deletion stops part-way no longer counts as whole: restoring it would delete what it misses.
async fn delete_backup(staging_dir: &Path) -> crate::Result<()> {
    let snapshot = staging_dir.join(SHARED_INSTANCE_ROLLBACK_FILE);
    remove_path(&snapshot).await?;
    on_disk(staging_dir, vec![snapshot]).await?;
    match ::instances::io::remove_dir_all(staging_dir).await {
        // Also halfway: a cancelled try may still be deleting it.
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            Err(error.into())
        }
        _ => Ok(()),
    }
}

/// Deletes an update's backup and lets the content store drop what it kept for it.
pub(crate) async fn discard_instance_update_backup(
    staging_dir: &Path,
    instance_id: &str,
    state: &Engine,
) -> crate::Result<()> {
    // Not while an upload is put in it.
    let locks = &state.instance_locks;
    locks
        .content(instance_id, delete_backup(staging_dir))
        .await?;
    if let Some(owner) = staging_dir.file_name().and_then(|name| name.to_str())
    {
        state.content_store.release("rollback", owner).await?;
    }
    // What the install got, also when it was cancelled.
    state.content_store.release(OWNER_KIND, instance_id).await?;
    Ok(())
}

/// Call this right before an install makes a `server.properties` with the SHA-1 `new` out of `now`.
/// Undoing it puts back `now`, with what someone set since the backup, and only as long as the file is
/// still the one the install made.
pub(crate) async fn note_properties(
    state: &Engine,
    instance_id: &str,
    now: Option<&[u8]>,
    new: &str,
) -> crate::Result<()> {
    let note = async {
        for run in state.workflows.runs.for_instance(instance_id) {
            let staging = instance_update_backup_dir(&run, &state.directories);
            if instance_update_backup_is_complete(&staging).await? {
                note_in_backup(&staging, now, new).await?;
            }
        }
        Ok(())
    };
    state.instance_locks.content(instance_id, note).await
}

async fn note_in_backup(
    staging_dir: &Path,
    now: Option<&[u8]>,
    new: &str,
) -> crate::Result<()> {
    let copy = staging_dir
        .join(SHARED_INSTANCE_ROLLBACK_INSTANCE_DIR)
        .join(PROPERTIES);
    if let Some(now) = now
        && file_bytes(&copy).await?.as_deref() != Some(now)
    {
        ::instances::io::write(&copy, now).await?;
    }
    Ok(::instances::io::write(staging_dir.join(MADE_PROPERTIES), new).await?)
}

/// A file or folder a user put in an instance.
pub(crate) struct Placed {
    pub(crate) path: String,
    /// Where in the instance it was before, if it was moved.
    pub(crate) moved_from: Option<String>,
}

impl From<String> for Placed {
    fn from(path: String) -> Self {
        Self {
            path,
            moved_from: None,
        }
    }
}

/// The backups of unfinished installs, which take what a user places meanwhile, so undoing an
/// install keeps it.
#[derive(Clone)]
pub(crate) struct UpdateBackups {
    pub(crate) runs: Runs,
    pub(crate) directories: DirectoryInfo,
    pub(crate) store: Arc<ContentStore>,
    pub(crate) io_semaphore: Arc<IoSemaphore>,
}

impl UpdateBackups {
    /// For a caller that holds the instance's content lock.
    pub(crate) async fn keep(
        &self,
        instance_id: &str,
        instance_path: &Path,
        placed: &[Placed],
    ) -> crate::Result<()> {
        if placed.is_empty() {
            return Ok(());
        }
        for run in self.runs.for_instance(instance_id) {
            let staging = instance_update_backup_dir(&run, &self.directories);
            if instance_update_backup_is_complete(&staging).await? {
                keep_in_backup(
                    &staging,
                    instance_path,
                    placed,
                    &self.store,
                    &self.io_semaphore,
                )
                .await?;
            }
        }
        Ok(())
    }
}

/// The backup can be restored after every step, as a full disk or a crash can end this at any.
async fn keep_in_backup(
    staging_dir: &Path,
    instance_path: &Path,
    placed: &[Placed],
    store: &ContentStore,
    io_semaphore: &IoSemaphore,
) -> crate::Result<()> {
    let rollback_file = staging_dir.join(SHARED_INSTANCE_ROLLBACK_FILE);
    let mut snapshot = serde_json::from_slice::<SharedInstanceUpdateRollback>(
        &::instances::io::read(&rollback_file).await?,
    )?;
    let backup_path = staging_dir.join(SHARED_INSTANCE_ROLLBACK_INSTANCE_DIR);
    // Each file with where its content is, those a restore would leave alone until now, and the
    // names files were moved from.
    let mut kept = std::collections::BTreeMap::new();
    let mut added = Vec::new();
    let mut left = Vec::new();
    let restores = snapshot.restores();
    let stored = snapshot.stored();
    for Placed { path, moved_from } in placed {
        for file in files_at(instance_path, path).await? {
            let mut from = moved_from.as_ref().and_then(|from| {
                Some(format!("{from}{}", file.strip_prefix(path.as_str())?))
            });
            // The install may have changed the one in the instance.
            let mut held = None;
            if let Some(name) = &from {
                let copied = backup_path.join(name);
                match symlink_metadata(&copied).await? {
                    // Another thing by that name, which stays in the backup.
                    Some(old) if is_folder(&old) => from = None,
                    Some(_) => held = Some(Held::Path(copied)),
                    None => {
                        held = stored
                            .get(&name_on_disk(name))
                            .cloned()
                            .map(Held::Stored);
                    }
                }
            }
            if !restores(&file) {
                if held.is_none() {
                    continue;
                }
                added.push(file.clone());
            }
            if let Some(from) = from
                && name_on_disk(&from) != name_on_disk(&file)
            {
                left.push(from);
            }
            let content =
                held.unwrap_or_else(|| Held::Path(instance_path.join(&file)));
            kept.insert(file, content);
        }
    }

    let incoming = staging_dir.join("incoming");
    remove_path(&incoming).await?;
    for (file, content) in &kept {
        let target = incoming.join(file);
        let mut source = instance_path.join(file);
        match content {
            Held::Path(path) => source.clone_from(path),
            Held::Stored(sha512) => {
                if let Some(stored) = store.lookup(sha512).await? {
                    store.copy_out(&stored, &target).await?;
                    continue;
                }
            }
        }
        copy_path(
            &source,
            &target,
            &std::collections::HashSet::new(),
            io_semaphore,
        )
        .await?;
    }

    on_disk(staging_dir, vec![incoming.clone()]).await?;

    let recorded_at = |names: Vec<String>| {
        let names = names
            .iter()
            .map(|name| name_on_disk(name))
            .collect::<std::collections::HashSet<_>>();
        snapshot
            .files
            .iter()
            .map(|file| {
                let path = ::instances::paths::content_file_path(file);
                (file.id.clone(), path)
            })
            .filter(|(_, path)| names.contains(&name_on_disk(path)))
            .collect::<Vec<_>>()
    };
    let recorded = recorded_at(kept.keys().cloned().collect());
    let gone = recorded_at(left.clone());
    // Until its new hash is written, a restore takes one for missing instead of refusing it.
    if !recorded.is_empty() {
        for (id, _) in &recorded {
            snapshot.copied_files.remove(id);
            snapshot.missing_file_ids.insert(id.clone());
        }
        ::instances::io::write(&rollback_file, serde_json::to_vec(&snapshot)?)
            .await?;
    }
    for file in kept.keys() {
        let target = backup_path.join(file);
        if symlink_metadata(&target)
            .await?
            .is_some_and(|old| is_folder(&old))
        {
            remove_path(&target).await?;
        }
        for (end, _) in file.match_indices('/') {
            let folder = backup_path.join(&file[..end]);
            if symlink_metadata(&folder).await?.is_none() {
                create_directory_like(
                    &instance_path.join(&file[..end]),
                    &folder,
                )
                .await?;
            }
        }
        ::instances::io::before_change();
        tokio::fs::rename(incoming.join(file), &target).await?;
    }
    // Or a power cut could keep only the list below, and a restore removes a file that is on it
    // and not in the backup.
    let moved = kept.keys().map(|file| backup_path.join(file)).collect();
    on_disk(staging_dir, moved).await?;
    if !recorded.is_empty() || !gone.is_empty() || !added.is_empty() {
        for (id, path) in recorded {
            let hashes = ::instances::content_hash::hash_changed_file(
                &backup_path.join(&path),
            )
            .await?;
            snapshot.missing_file_ids.remove(&id);
            snapshot.copied_files.insert(id, hashes.sha512);
        }
        // Not before the backup has the moved files: a restore removes what it does not have.
        for (id, _) in gone {
            snapshot.copied_files.remove(&id);
            snapshot.missing_file_ids.insert(id);
        }
        if let Some(scoped) = &mut snapshot.scoped_paths {
            scoped.extend(added);
        }
        ::instances::io::write(&rollback_file, serde_json::to_vec(&snapshot)?)
            .await?;
    }
    for file in &left {
        remove_path(&backup_path.join(file)).await?;
    }
    remove_path(&incoming).await
}

/// Where a file's content is.
enum Held {
    Path(PathBuf),
    /// In the content store, by its SHA-512.
    Stored(String),
}

/// The files and links at `path` in the instance: itself, or those in it when it is a folder.
async fn files_at(
    instance_path: &Path,
    path: &str,
) -> crate::Result<Vec<String>> {
    let root = instance_path.join(path);
    match symlink_metadata(&root).await? {
        None => return Ok(Vec::new()),
        Some(metadata) if metadata.is_dir() => {}
        Some(metadata) if metadata.is_file() || metadata.is_symlink() => {
            return Ok(vec![path.to_owned()]);
        }
        Some(_) => return Ok(Vec::new()),
    }
    let mut files = Vec::new();
    let mut walker = WalkDir::new(&root);
    while let Some(entry) = walker.next().await {
        let entry = entry.map_err(std::io::Error::other)?;
        let file_type = entry.file_type().await?;
        if !file_type.is_file() && !file_type.is_symlink() {
            continue;
        }
        let inner = entry
            .path()
            .strip_prefix(&root)?
            .components()
            .map(|part| part.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("/");
        files.push(format!("{path}/{inner}"));
    }
    Ok(files)
}

impl SharedInstanceUpdateRollback {
    /// Tells whether a restore would replace or remove a file of the instance.
    fn restores(&self) -> impl Fn(&str) -> bool + use<> {
        let scoped = self.scoped_paths.as_ref().map(|paths| {
            paths
                .iter()
                .map(|path| name_on_disk(path))
                .collect::<std::collections::HashSet<_>>()
        });
        let addon_folders = self
            .addon_folders
            .iter()
            .map(|folder| (name_on_disk(folder), folder.clone()))
            .collect::<std::collections::HashMap<_, _>>();
        move |file| {
            let Some(scoped) = &scoped else {
                return true;
            };
            let name = name_on_disk(file);
            let mut folders =
                name.match_indices('/').map(|(end, _)| &name[..end]);
            if scoped.contains(&name)
                || folders.any(|folder| scoped.contains(folder))
            {
                return true;
            }
            // By the folder's own name, which decides what counts as an addon in it.
            file.rsplit_once('/').is_some_and(|(folder, addon)| {
                addon_folders
                    .get(&name_on_disk(folder))
                    .is_some_and(|folder| {
                        is_content_path(&format!("{folder}/{addon}"))
                    })
            })
        }
    }

    /// The files a restore takes from the content store or a copy, by path, with the SHA-512 the
    /// store has them under.
    fn stored(&self) -> std::collections::HashMap<String, String> {
        let blobs = self
            .bindings
            .iter()
            .map(|binding| (&binding.file_id, &binding.blob_sha512))
            .collect::<std::collections::HashMap<_, _>>();
        self.files
            .iter()
            .filter(|file| !self.missing_file_ids.contains(&file.id))
            .filter_map(|file| {
                let path = ::instances::paths::content_file_path(file);
                let blob = *blobs.get(&file.id)?;
                Some((name_on_disk(&path), blob.clone()))
            })
            .collect()
    }
}

/// `path` as this system's disks compare it, which on Windows and macOS is without case.
pub(super) fn name_on_disk(path: &str) -> String {
    if cfg!(any(windows, target_os = "macos")) {
        copal_files::fold_case(path)
    } else {
        path.to_owned()
    }
}

/// [`restore_instance_update`] for a step that a cancel can stop. It goes on without the step, and
/// holds the instance's content lock to its end, so the undo waits for it. Stopped halfway, it would
/// leave a delete running over the files that the undo puts back.
pub(crate) async fn restore_to_its_end(
    staging_dir: PathBuf,
    metadata: &InstanceMetadata,
    state: &Arc<Engine>,
) -> crate::Result<()> {
    let (metadata, state) = (metadata.clone(), Arc::clone(state));
    tokio::spawn(async move {
        restore_instance_update(&staging_dir, &metadata, &state).await
    })
    .await?
}

/// Puts the instance back as `metadata` and the backup in `staging_dir` hold it.
pub(crate) async fn restore_instance_update(
    staging_dir: &Path,
    metadata: &InstanceMetadata,
    state: &Engine,
) -> crate::Result<()> {
    let instance_id = &metadata.instance.id;
    state.instance_locks.content(instance_id, async {
    state.content_store.with_files(async {
    // Deleted while this waited: its files would come back with no instance to go with.
    if instance_rows::get_instance_by_id(instance_id, &state.pool)
        .await?
        .is_none()
    {
        return Ok(());
    }
    let _lease = state.content_store.lease().await;
    if state.process_manager.is_running(instance_id) {
        bail!(ErrorKind::InputError(
            "stop this instance before restoring its content".to_string(),
        ));
    }
    state.content_files.settle(instance_id).await?;
    let snapshot = serde_json::from_slice::<SharedInstanceUpdateRollback>(
        &::instances::io::read(staging_dir.join(SHARED_INSTANCE_ROLLBACK_FILE))
            .await?,
    )?;
    let instance_path = state
        .directories
        .instances_dir()
        .join(&metadata.instance.path);
    let backup_path = staging_dir.join(SHARED_INSTANCE_ROLLBACK_INSTANCE_DIR);
    if !tokio::fs::symlink_metadata(&backup_path).await?.is_dir() {
        bail!(ErrorKind::InputError(
            "the instance backup is missing or is not a directory".to_string(),
        ));
    }
    for binding in &snapshot.bindings {
        if snapshot.missing_file_ids.contains(&binding.file_id) {
            continue;
        }
        if let Some(sha512) = snapshot.copied_files.get(&binding.file_id) {
            let file = snapshot
                .files
                .iter()
                .find(|file| file.id == binding.file_id)
                .ok_or(ErrorKind::InputError(
                    "backup content reference has no file record".to_string(),
                ))?;
            let path = backup_path
                .join(::instances::paths::content_file_path(file));
            if ::instances::content_hash::hash_changed_file(&path).await?.sha512
                != *sha512
            {
                bail!(ErrorKind::InputError(
                    "the instance backup contains changed content".to_string(),
                ));
            }
            continue;
        }
        if state
            .content_store
            .lookup_checked(&binding.blob_sha512)
            .await?
            .is_none()
        {
            bail!(ErrorKind::InputError(
                "repair the backup's shared content before restoring this instance"
                    .to_string(),
            ));
        }
    }
    let mut restored = Vec::new();
    match &snapshot.scoped_paths {
        Some(paths) => {
            // Before anything is touched: a link made since the backup leads to files that are
            // not the instance's. What hides nothing of the backup is left alone.
            let mut hidden = std::collections::HashSet::new();
            for path in paths.iter().chain(&snapshot.addon_folders) {
                let Some(InTheWay::Link(folder) | InTheWay::File(folder)) =
                    in_the_way(&instance_path, path).await?
                else {
                    continue;
                };
                if symlink_metadata(&backup_path.join(path)).await?.is_some() {
                    bail!(PathError::NotAFolder(folder));
                }
                hidden.insert(path);
            }
            tokio::fs::create_dir_all(&instance_path).await?;
            let instance =
                open_folder(&::instances::io::canonicalize(&instance_path)?)
                    .await?;
            for path in paths.iter().filter(|path| !hidden.contains(path)) {
                let target = instance_path.join(path);
                if metadata.instance.kind.is_server()
                    && is_properties(path)
                    && is_edited_since(
                        &target,
                        &backup_path.join(path),
                        &staging_dir.join(MADE_PROPERTIES),
                    )
                    .await?
                {
                    continue;
                }
                restored.push(target.clone());
                remove_in(&instance, path).await?;
                copy_path(
                    &backup_path.join(path),
                    &target,
                    &std::collections::HashSet::new(),
                    &state.io_semaphore,
                )
                .await?;
            }
            let folders = &snapshot.addon_folders;
            for folder in folders.iter().filter(|folder| !hidden.contains(folder)) {
                for addon in
                    addon_files(&instance_path, folder).await?.into_iter().flatten()
                {
                    remove_in(&instance, &addon).await?;
                    restored.push(instance_path.join(addon));
                }
                for addon in
                    addon_files(&backup_path, folder).await?.into_iter().flatten()
                {
                    let target = instance_path.join(&addon);
                    restored.push(target.clone());
                    copy_path(
                        &backup_path.join(&addon),
                        &target,
                        &std::collections::HashSet::new(),
                        &state.io_semaphore,
                    )
                    .await?;
                }
            }
        }
        None => {
            restored.push(instance_path.clone());
            if tokio::fs::try_exists(&instance_path).await? {
                ::instances::io::remove_dir_all(&instance_path).await?;
            }
            copy_directory(
                &backup_path,
                &instance_path,
                &std::collections::HashSet::new(),
                &state.io_semaphore,
            )
            .await?;
        }
    }
    let kept = kept_pack(state, instance_id);
    if metadata.instance.kind.is_server() {
        remove_path(&kept).await?;
        copy_path(
            &staging_dir.join(KEPT_PACK),
            &kept,
            &std::collections::HashSet::new(),
            &state.io_semaphore,
        )
        .await?;
    }
    // Or a power cut could leave empty files, with the backup deleted. The files are back, so one
    // that another program holds is no reason to stop halfway.
    let directories = &state.directories;
    for (root, paths) in [
        (&directories.instances_dir(), restored),
        (&directories.config_dir, vec![kept]),
    ] {
        if let Err(error) = on_disk(root, paths).await {
            tracing::warn!(%error, "could not wait until an undo is on disk");
        }
    }
    content_rows::restore_instance_content_snapshot(
        &metadata.instance.id,
        &snapshot.files,
        &snapshot.entries,
        &snapshot.locked,
        &state.pool,
    )
    .await?;
    state
        .content_store
        .restore_instance_files(
            &metadata.instance,
            &snapshot.files,
            &snapshot.bindings,
            &snapshot.missing_file_ids,
            &snapshot.copied_files,
        )
        .await?;
    state
        .pool
        .with_transaction(async |tx| {
            apply::set_placed_files(&mut *tx, instance_id, &snapshot.placed)
                .await
        })
        .await?;
    let applied = snapshot.applied_share.as_ref();
    restore_applied_files(instance_id, applied, &state.pool).await?;
    restore_instance_metadata(metadata, &state.pool).await?;

    Ok(())
})
.await
})
.await
}

async fn restore_instance_metadata(
    metadata: &InstanceMetadata,
    pool: &SqliteClient,
) -> crate::Result<()> {
    let content_set_id = metadata.applied_content_set.id.as_str();
    pool.with_transaction(async |tx| {
        instance_rows::update_instance(&metadata.instance, &mut *tx).await?;
        content_rows::update_content_set(
            &metadata.applied_content_set,
            &mut *tx,
        )
        .await?;
        instance_rows::upsert_instance_link(
            &metadata.instance.id,
            &metadata.link,
            &mut *tx,
        )
        .await?;
        instance_rows::set_shared_instance_attachment(
            &metadata.instance.id,
            metadata.shared_instance.as_ref(),
            &mut *tx,
        )
        .await?;
        instance_rows::upsert_instance_launch_overrides(
            &metadata.launch_overrides,
            &mut *tx,
        )
        .await?;
        content_rows::delete_content_set_remote_ref(
            content_set_id,
            ContentSetRemoteRefType::SharedContentSet,
            &mut *tx,
        )
        .await?;
        content_rows::delete_content_set_sync_state(content_set_id, &mut *tx)
            .await?;
        if let Some(attachment) = &metadata.shared_instance {
            content_rows::upsert_content_set_remote_ref(
                &ContentSetRemoteRef {
                    content_set_id: content_set_id.to_string(),
                    ref_type: ContentSetRemoteRefType::SharedContentSet,
                    ref_id: attachment.id.clone(),
                },
                &mut *tx,
            )
            .await?;
            content_rows::upsert_content_set_sync_state(
                &ContentSetSyncState {
                    content_set_id: content_set_id.to_string(),
                    provider: ContentSetSyncProvider::SharedInstance,
                    applied_update_id: attachment
                        .applied_version
                        .map(|value| value.to_string()),
                    applied_backtrack_version: attachment
                        .applied_backtrack_version
                        .clone(),
                    latest_available_update_id: attachment
                        .latest_version
                        .map(|value| value.to_string()),
                    checked_at: Some(Utc::now()),
                    status: attachment.status,
                },
                &mut *tx,
            )
            .await?;
        }
        Ok::<_, crate::Error>(())
    })
    .await?;

    Ok(())
}

/// The folders a server reads addons from that `scoped` leaves out: `plugins`, the data packs of
/// its world, and those of any other world with an addon in `files`.
async fn server_addon_folders(
    instance_path: &Path,
    files: &[InstanceFile],
    scoped: &[String],
) -> crate::Result<std::collections::BTreeSet<String>> {
    let dir = instance_path.to_path_buf();
    let level = tokio::task::spawn_blocking(move || {
        ::instances::server_files::level_name_at(&dir)
    })
    .await?;
    let recorded = files.iter().filter_map(|file| {
        server_addon_type(&file.relative_path)?;
        let (folder, _) = file.relative_path.rsplit_once('/')?;
        Some(folder.to_owned())
    });
    Ok([
        ProjectType::Plugin.get_folder().to_owned(),
        format!("{level}/datapacks"),
    ]
    .into_iter()
    .chain(recorded)
    .filter(|folder| !scoped.contains(folder))
    .collect())
}

/// The addons directly in `folder` of the server at `root`, by server-relative path: none when it
/// has no such folder, `None` when a link leads there.
async fn addon_files(
    root: &Path,
    folder: &str,
) -> crate::Result<Option<Vec<String>>> {
    let mut path = root.to_path_buf();
    for part in folder.split('/') {
        path.push(part);
        match symlink_metadata(&path).await? {
            None => return Ok(Some(Vec::new())),
            Some(metadata) if metadata.is_dir() => {}
            Some(_) => return Ok(None),
        }
    }
    let mut addons = Vec::new();
    let mut entries = tokio::fs::read_dir(&path).await?;
    while let Some(entry) = entries.next_entry().await? {
        let addon = format!("{folder}/{}", entry.file_name().to_string_lossy());
        if is_content_path(&addon) && !entry.file_type().await?.is_dir() {
            addons.push(addon);
        }
    }
    Ok(Some(addons))
}

/// What is where an instance path needs a folder.
enum InTheWay {
    Link(String),
    File(String),
}

/// The first link or file where a folder on the way to `path` in the instance would be, or a link to
/// a folder at `path`. A link to a file there is not in the way: the App links a player's options.
async fn in_the_way(
    instance_path: &Path,
    path: &str,
) -> crate::Result<Option<InTheWay>> {
    let ends = path.match_indices('/').map(|(end, _)| end);
    for end in ends.chain([path.len()]) {
        let part = instance_path.join(&path[..end]);
        let is_last = end == path.len();
        let name = path[..end].to_owned();
        match symlink_metadata(&part).await? {
            Some(metadata) if metadata.is_symlink() => {
                let linked = !is_last || links_a_folder(&part, &metadata).await;
                return Ok(linked.then_some(InTheWay::Link(name)));
            }
            Some(metadata) if metadata.is_dir() => {}
            Some(_) if !is_last => return Ok(Some(InTheWay::File(name))),
            _ => return Ok(None),
        }
    }
    Ok(None)
}

/// Windows says so of the link itself, also when what it leads to is gone.
async fn links_a_folder(link: &Path, metadata: &std::fs::Metadata) -> bool {
    if cfg!(windows) {
        return is_folder(metadata);
    }
    tokio::fs::metadata(link).await.is_ok_and(|to| to.is_dir())
}

/// `scoped` without the folders that are links, which an update leaves alone. Refuses an update that
/// has something to change behind one.
async fn outside_links(
    instance_path: &Path,
    scoped: Vec<String>,
) -> crate::Result<Vec<String>> {
    let mut paths = Vec::new();
    for path in scoped {
        match in_the_way(instance_path, &path).await? {
            Some(InTheWay::Link(folder)) if folder == path => {}
            Some(InTheWay::Link(folder)) => {
                bail!(PathError::NotAFolder(folder))
            }
            Some(InTheWay::File(_)) | None => paths.push(path),
        }
    }
    Ok(paths)
}

/// `paths` without the ones at or behind a link to a folder.
pub(super) async fn without_linked(
    instance_path: &Path,
    paths: Vec<String>,
) -> crate::Result<Vec<String>> {
    let mut kept = Vec::new();
    for path in paths {
        let in_the_way = in_the_way(instance_path, &path).await?;
        if !matches!(in_the_way, Some(InTheWay::Link(_))) {
            kept.push(path);
        }
    }
    Ok(kept)
}

/// Removes what is at `path` in the instance, never through a link.
async fn remove_in(instance: &Arc<Folder>, path: &str) -> crate::Result<()> {
    let (folder, name) = (Arc::clone(instance), path.to_owned());
    ::instances::io::before_change();
    tokio::task::spawn_blocking(move || folder.remove(&name))
        .await?
        .with_context(|| format!("could not remove {path}"))
}

/// Drops duplicates and paths inside another listed folder.
fn outermost_paths(paths: Vec<String>) -> Vec<String> {
    let all = paths
        .iter()
        .map(String::as_str)
        .collect::<std::collections::HashSet<_>>();
    let mut outermost = paths
        .iter()
        .filter(|path| {
            !path
                .match_indices('/')
                .any(|(index, _)| all.contains(&path[..index]))
        })
        .cloned()
        .collect::<Vec<_>>();
    outermost.sort();
    outermost.dedup();
    outermost
}

async fn symlink_metadata(
    path: &Path,
) -> crate::Result<Option<std::fs::Metadata>> {
    match tokio::fs::symlink_metadata(path).await {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error)
            if matches!(
                error.kind(),
                std::io::ErrorKind::NotFound
                    | std::io::ErrorKind::NotADirectory
            ) =>
        {
            Ok(None)
        }
        Err(error) => Err(error.into()),
    }
}

/// Whether it is deleted as a folder, which on Windows a link to a folder is too.
fn is_folder(metadata: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    let link = std::os::windows::fs::FileTypeExt::is_symlink_dir(
        &metadata.file_type(),
    );
    #[cfg(not(windows))]
    let link = false;
    metadata.is_dir() || link
}

/// Whether the settings at `path` are neither those of the `backup` nor those an install `made`.
async fn is_edited_since(
    path: &Path,
    backup: &Path,
    made: &Path,
) -> crate::Result<bool> {
    let Some(now) = file_bytes(path).await? else {
        return Ok(false);
    };
    if file_bytes(backup).await?.as_ref() == Some(&now) {
        return Ok(false);
    }
    let sha1 = sha1_smol::Sha1::from(&now).hexdigest();
    let made = file_bytes(made).await?;
    Ok(made.as_deref() != Some(sha1.as_bytes()))
}

/// What is in the file at `path`, or `None` when there is no file.
async fn file_bytes(path: &Path) -> crate::Result<Option<Vec<u8>>> {
    match symlink_metadata(path).await? {
        Some(found) if found.is_file() => {
            Ok(Some(::instances::io::read(path).await?))
        }
        _ => Ok(None),
    }
}

/// Removes a file, folder or symlink without following symlinks.
async fn remove_path(path: &Path) -> crate::Result<()> {
    match symlink_metadata(path).await? {
        Some(metadata) if is_folder(&metadata) => {
            ::instances::io::remove_dir_all(path).await?;
        }
        Some(_) => ::instances::io::remove_file(path).await?,
        None => {}
    }
    Ok(())
}

/// Copies a file, folder or symlink. Missing paths are skipped, and so is a pipe.
async fn copy_path(
    source: &Path,
    target: &Path,
    skipped: &std::collections::HashSet<String>,
    io_semaphore: &IoSemaphore,
) -> crate::Result<()> {
    match symlink_metadata(source).await? {
        Some(metadata) if metadata.is_symlink() => {
            copy_symlink(source, target).await
        }
        Some(metadata) if metadata.is_dir() => {
            copy_directory(source, target, skipped, io_semaphore).await
        }
        Some(metadata) if metadata.is_file() => {
            copy_file(source, target, &metadata, io_semaphore).await
        }
        Some(_) | None => Ok(()),
    }
}

/// A server can leave a file that takes no room on disk until it is copied, so a huge one is refused.
async fn copy_file(
    source: &Path,
    target: &Path,
    metadata: &std::fs::Metadata,
    io_semaphore: &IoSemaphore,
) -> crate::Result<()> {
    copal_files::can_be_hashed(metadata.len(), &source.to_string_lossy())?;
    crate::util::fetch::copy(source, target, io_semaphore).await
}

async fn copy_directory(
    source: &Path,
    target: &Path,
    skipped: &std::collections::HashSet<String>,
    io_semaphore: &IoSemaphore,
) -> crate::Result<()> {
    create_directory_like(source, target).await?;
    let mut walker = WalkDir::new(source);
    while let Some(entry) = walker.next().await {
        let entry = entry.context(crate::ErrorKind::FSError(
            "failed to read instance backup path".to_string(),
        ))?;
        let entry_path = entry.path();
        let relative_path = entry_path.strip_prefix(source)?;
        let relative = relative_path
            .components()
            .map(|part| part.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        if skipped.contains(&relative) {
            continue;
        }
        let target_path = target.join(relative_path);
        let file_type = entry.file_type().await?;
        if file_type.is_dir() {
            create_directory_like(&entry_path, &target_path).await?;
        } else if file_type.is_file() {
            let metadata = entry.metadata().await?;
            copy_file(&entry_path, &target_path, &metadata, io_semaphore)
                .await?;
        } else if file_type.is_symlink() {
            copy_symlink(&entry_path, &target_path).await?;
        }
    }

    Ok(())
}

/// Creates the folder `target` with the access `source` gives, which its owner may have chosen.
async fn create_directory_like(
    source: &Path,
    target: &Path,
) -> crate::Result<()> {
    ::instances::io::create_dir_all(target).await?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = tokio::fs::metadata(source).await?.permissions().mode();
        // Whatever it was, what goes in it is still to be written.
        let access = std::fs::Permissions::from_mode(mode | 0o700);
        tokio::fs::set_permissions(target, access).await?;
    }
    #[cfg(not(unix))]
    let _ = source;
    Ok(())
}

async fn copy_symlink(source: &Path, target: &Path) -> crate::Result<()> {
    if let Some(parent) = target.parent() {
        ::instances::io::create_dir_all(parent).await?;
    }
    let link_target = tokio::fs::read_link(source).await?;
    let absolute = ::instances::paths::normalize(
        &source
            .parent()
            .ok_or(ErrorKind::InputError("invalid backup symlink".to_string()))?
            .join(link_target),
    );
    let link_target = ::instances::paths::relative_link(
        &absolute,
        target.parent().ok_or(ErrorKind::InputError(
            "invalid backup target".to_string(),
        ))?,
    );

    #[cfg(unix)]
    tokio::fs::symlink(link_target, target).await?;

    #[cfg(windows)]
    {
        if is_folder(&tokio::fs::symlink_metadata(source).await?) {
            tokio::fs::symlink_dir(link_target, target)
                .await
                .with_context(|| {
                    format!(
                        "Windows does not let Amberite back up the link {}",
                        source.display()
                    )
                })?;
        } else {
            tokio::fs::symlink_file(link_target, target).await?;
        }
    }

    Ok(())
}

/// Puts an instance a stopped process left mid-install back to not installed, unless a run
/// still works on it or its game is open: a launch installs Minecraft without a run.
pub(crate) async fn reset_orphaned_install_stages(
    state: &Engine,
) -> crate::Result<()> {
    for instance in instance_rows::list_instances(&state.pool).await? {
        if !instance.install_stage.is_installing()
            || !state.workflows.runs.for_instance(&instance.id).is_empty()
            || state.process_manager.is_running(&instance.id)
        {
            continue;
        }
        ::instances::commands::set_instance_install_stage(
            &instance.id,
            ::instances::InstanceInstallStage::NotInstalled,
            &state.pool,
        )
        .await?;
        ::instances::changes::instance(&state.pool, &instance.id);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::tests::{add_instance, add_server, engine};

    /// Keeps the file at `path` from being deleted until the answer drops.
    #[cfg(windows)]
    fn hold(path: &Path) -> std::fs::File {
        use std::os::windows::fs::OpenOptionsExt;
        std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(path)
            .unwrap()
    }

    /// Keeps the file at `path` from being deleted until the answer drops.
    #[cfg(unix)]
    fn hold(path: &Path) -> impl Drop {
        use std::os::unix::fs::PermissionsExt;
        struct Held(PathBuf);
        impl Drop for Held {
            fn drop(&mut self) {
                let writable = std::fs::Permissions::from_mode(0o755);
                std::fs::set_permissions(&self.0, writable).unwrap();
            }
        }
        let folder = path.parent().unwrap().to_path_buf();
        let read_only = std::fs::Permissions::from_mode(0o555);
        std::fs::set_permissions(&folder, read_only).unwrap();
        Held(folder)
    }

    /// An instance whose content store holds its `mods/a.jar`, which is not on disk yet.
    async fn stored_mod(engine: &Engine, id: &str) -> InstanceMetadata {
        add_instance(engine, id, "changed").await;
        let mods = engine.directories.instances_dir().join("changed/mods");
        std::fs::create_dir_all(mods).unwrap();
        let stored = engine.content_store.store_bytes(b"stored").await.unwrap();
        let now = Utc::now();
        let file = InstanceFile {
            id: "file".into(),
            instance_id: id.into(),
            relative_path: "mods/a.jar".into(),
            file_name: "a.jar".into(),
            enabled: true,
            sha1: String::new(),
            size: 6,
            missing: false,
            added_at: now,
            modified_at: now,
        };
        engine
            .pool
            .with_transaction(async |tx| {
                content_rows::upsert_instance_file(&file, &mut *tx).await?;
                ::instances::content_store::set_file_storage(
                    &mut *tx,
                    "file",
                    &stored.sha512,
                    ::instances::content_store::FileStorageKind::Copy,
                )
                .await?;
                Ok::<_, crate::Error>(())
            })
            .await
            .unwrap();
        ::instances::commands::get_instance_metadata(id, &engine.pool)
            .await
            .unwrap()
            .unwrap()
    }

    /// The record keeps the hash the App stored, which a server never updates.
    #[tokio::test]
    async fn a_file_changed_on_disk_since_it_was_stored_is_restored() {
        crate::install_crypto_provider();
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path().to_path_buf()).await;
        let metadata = stored_mod(&engine, "local:changed").await;
        let mods = engine.directories.instances_dir().join("changed/mods");

        for name in ["a.jar", "a.jar.disabled"] {
            std::fs::write(mods.join(name), "mine").unwrap();
            let backup = prepare_instance_update_backup(
                name,
                &metadata,
                Some(vec!["mods".into()]),
                &engine,
            )
            .await
            .unwrap();
            std::fs::write(mods.join(name), "half an update").unwrap();
            restore_instance_update(&backup, &metadata, &engine)
                .await
                .unwrap();
            let read = || std::fs::read_to_string(mods.join(name)).unwrap();
            assert_eq!(read(), "mine", "{name}");

            std::fs::write(mods.join(name), "uploaded since").unwrap();
            let instance = engine.directories.instances_dir().join("changed");
            let uploaded = [format!("mods/{name}").into()];
            keep_in_backup(
                &backup,
                &instance,
                &uploaded,
                &engine.content_store,
                &engine.io_semaphore,
            )
            .await
            .unwrap();
            std::fs::write(mods.join(name), "half an update").unwrap();
            restore_instance_update(&backup, &metadata, &engine)
                .await
                .unwrap();
            assert_eq!(read(), "uploaded since", "{name}");

            let renamed = mods.join("renamed.jar");
            std::fs::rename(mods.join(name), &renamed).unwrap();
            let moved = [Placed {
                path: "mods/renamed.jar".into(),
                moved_from: Some(format!("mods/{name}")),
            }];
            keep_in_backup(
                &backup,
                &instance,
                &moved,
                &engine.content_store,
                &engine.io_semaphore,
            )
            .await
            .unwrap();
            std::fs::write(&renamed, "half an update").unwrap();
            restore_instance_update(&backup, &metadata, &engine)
                .await
                .unwrap();
            assert!(!mods.join(name).exists(), "{name}");
            let read = std::fs::read_to_string(&renamed).unwrap();
            assert_eq!(read, "uploaded since", "{name}");
            std::fs::remove_file(renamed).unwrap();
        }
    }

    #[tokio::test]
    async fn a_restore_puts_back_locks_and_which_share_files_were_applied() {
        crate::install_crypto_provider();
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path().to_path_buf()).await;
        let id = "local:shared";
        let metadata = stored_mod(&engine, id).await;
        let jar = "mods/a.jar";
        content_rows::set_instance_file_locked(id, jar, true, &engine.pool)
            .await
            .unwrap();
        for before in [None, Some((1, Vec::new()))] {
            restore_applied_files(id, before.as_ref(), &engine.pool)
                .await
                .unwrap();
            let scope = Some(vec!["mods".into()]);
            let backup = prepare_instance_update_backup(
                "run", &metadata, scope, &engine,
            )
            .await
            .unwrap();
            crate::api::instance::set_applied_files(id, 2, &[], &engine.pool)
                .await
                .unwrap();
            restore_instance_update(&backup, &metadata, &engine)
                .await
                .unwrap();
            let restored = all_applied_files(id, &engine.pool).await.unwrap();
            assert_eq!(
                restored.map(|(version, _)| version),
                before.map(|(version, _)| version)
            );
            let locked =
                content_rows::is_instance_file_locked(id, jar, &engine.pool);
            assert!(locked.await.unwrap());
        }
    }

    /// A whitelist would turn itself off.
    #[tokio::test]
    async fn a_setting_someone_adds_while_an_update_waits_survives_its_undo() {
        crate::install_crypto_provider();
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path().to_path_buf()).await;
        let id = "local:settings";
        add_server(&engine, id, "srv", 25565).await;
        let metadata =
            ::instances::commands::get_instance_metadata(id, &engine.pool)
                .await
                .unwrap()
                .unwrap();
        let folder = engine.directories.instances_dir().join("srv");
        std::fs::create_dir_all(&folder).unwrap();
        let properties = folder.join("server.properties");
        let write = |text: &str| std::fs::write(&properties, text).unwrap();
        let made = |text: &str| sha1_smol::Sha1::from(text).hexdigest();
        let old = "motd=a\n";
        let set = "motd=a\nwhite-list=true\n";
        let installed = "motd=a\nwhite-list=true\npvp=false\n";
        write(old);
        let scope = Some(vec!["server.properties".into()]);
        let backup =
            prepare_instance_update_backup("run", &metadata, scope, &engine)
                .await
                .unwrap();
        let undo = async || {
            restore_instance_update(&backup, &metadata, &engine)
                .await
                .unwrap();
            std::fs::read_to_string(&properties).unwrap()
        };

        // The install's own line goes.
        let first = "motd=a\npvp=false\n";
        note_in_backup(&backup, Some(old.as_bytes()), &made(first))
            .await
            .unwrap();
        write(first);
        assert_eq!(undo().await, old);
        // Theirs stays, also once another try added a line after it.
        write(set);
        assert_eq!(undo().await, set);
        note_in_backup(&backup, Some(set.as_bytes()), &made(installed))
            .await
            .unwrap();
        write(installed);
        assert_eq!(undo().await, set);
    }

    #[tokio::test]
    async fn a_cancel_waits_for_the_restore_that_a_retry_started() {
        crate::install_crypto_provider();
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path().to_path_buf()).await;
        let id = "local:retried";
        let metadata = stored_mod(&engine, id).await;
        let mods = engine.directories.instances_dir().join("changed/mods");
        std::fs::write(mods.join("a.jar"), "mine").unwrap();
        let scope = Some(vec!["mods".into()]);
        let backup =
            prepare_instance_update_backup("run", &metadata, scope, &engine)
                .await
                .unwrap();
        std::fs::write(mods.join("a.jar"), "half an update").unwrap();

        // The cancel drops the retry while its restore waits for the lock.
        let retry = Box::pin(restore_to_its_end(backup, &metadata, &engine));
        let cancelled = async move {
            assert!(futures::poll!(retry).is_pending());
            tokio::task::yield_now().await;
        };
        engine.instance_locks.content(id, cancelled).await;
        engine.instance_locks.content(id, async {}).await;
        let read = std::fs::read_to_string(mods.join("a.jar"));
        assert_eq!(read.unwrap(), "mine");
    }

    /// The backup has no copy of it: a restore takes it from the store.
    #[tokio::test]
    async fn a_stored_mod_renamed_since_is_restored_under_its_new_name() {
        crate::install_crypto_provider();
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path().to_path_buf()).await;
        let metadata = stored_mod(&engine, "local:stored").await;
        let instance = engine.directories.instances_dir().join("changed");
        let mods = instance.join("mods");
        std::fs::write(mods.join("a.jar"), "stored").unwrap();
        let scope = Some(vec!["mods".into()]);
        let backup =
            prepare_instance_update_backup("run", &metadata, scope, &engine)
                .await
                .unwrap();
        let copied = backup.join(SHARED_INSTANCE_ROLLBACK_INSTANCE_DIR);
        assert!(!copied.join("mods/a.jar").exists());

        std::fs::write(mods.join("renamed.jar"), "the install's").unwrap();
        std::fs::remove_file(mods.join("a.jar")).unwrap();
        let moved = [Placed {
            path: "mods/renamed.jar".into(),
            moved_from: Some("mods/a.jar".into()),
        }];
        keep_in_backup(
            &backup,
            &instance,
            &moved,
            &engine.content_store,
            &engine.io_semaphore,
        )
        .await
        .unwrap();
        restore_instance_update(&backup, &metadata, &engine)
            .await
            .unwrap();
        let renamed = std::fs::read_to_string(mods.join("renamed.jar"));
        assert_eq!(renamed.unwrap(), "stored");
        assert!(!mods.join("a.jar").exists());

        engine.instances.remove("local:stored").await.unwrap();
        restore_instance_update(&backup, &metadata, &engine)
            .await
            .unwrap();
        assert!(!instance.exists());
    }

    /// Restoring what is left of it would delete the rest from the instance.
    #[tokio::test]
    async fn a_half_deleted_backup_is_not_restored() {
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path().to_path_buf()).await;
        let staging = instance_update_backup_dir("run", &engine.directories);
        let mods = staging
            .join(SHARED_INSTANCE_ROLLBACK_INSTANCE_DIR)
            .join("mods");
        std::fs::create_dir_all(&mods).unwrap();
        let jar = mods.join("a.jar");
        std::fs::write(&jar, "a").unwrap();
        std::fs::write(staging.join(SHARED_INSTANCE_ROLLBACK_FILE), "{}")
            .unwrap();

        let held = hold(&jar);
        let discard =
            || discard_instance_update_backup(&staging, "half", &engine);
        assert!(discard().await.is_err());
        assert!(!instance_update_backup_is_complete(&staging).await.unwrap());

        // A retry makes the backup again.
        std::fs::write(staging.join(SHARED_INSTANCE_ROLLBACK_FILE), "{}")
            .unwrap();
        let metadata = stored_mod(&engine, "half").await;
        let again =
            prepare_instance_update_backup("run", &metadata, None, &engine);
        assert!(again.await.is_err());
        assert!(!instance_update_backup_is_complete(&staging).await.unwrap());

        drop(held);
        discard().await.unwrap();
        assert!(!staging.exists());
    }
}
