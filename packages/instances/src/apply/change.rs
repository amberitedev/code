use std::collections::{BTreeSet, HashMap};
use std::io::ErrorKind;
use std::path::PathBuf;
use std::sync::Arc;

use copal_files::{Folder, Transaction, TxError, TxFileSystem, TxId};
use futures::future::BoxFuture;
use rsfx::SystemErrorTag;
use rsfx::platform_error::Cause;
use rsfx::sql::Transaction as SqlTransaction;
use rsfx::sql_sqlite::SqliteClient;
use sqlx::Sqlite;

use super::current::look;
use super::sources::Sources;
use super::{
    Bytes, Current, FileChange, Listed, Old, OnDisk, Plan, Ready, rows,
};
use crate::adapters::sqlite::{content_rows, instance_rows};
use crate::addon_files::{project_type_from_relative_path, server_addon_type};
use crate::commands::stale_sync_state;
use crate::content::{ContentError, ContentFiles};
use crate::content_store::{
    FileStorageKind, StoreError, StoredFileHandle, set_file_storage,
};
use crate::instances::{check_edit, write_edit};
use crate::io::{before_change, open_instance_folder};
use crate::paths::{folders_of, is_content_path, place_on_disk};
use crate::{Instance, RecordError, changes};

/// How often a change is planned again because someone changed a file it is about.
const TRIES: usize = 3;

impl ContentFiles {
    /// What the instance has at the paths `asked`, and where a pack or a share placed something.
    pub async fn current(
        &self,
        instance_id: &str,
        asked: &BTreeSet<String>,
    ) -> Result<Current, ContentError> {
        let instance = self.instance(instance_id).await?;
        self.read(&instance, asked, true).await
    }

    /// Changes the instance as `plan` says for what it has now: all of its files and rows, or none.
    /// `asked` are the paths the plan may be about. It goes on to its end when nobody waits for it, so
    /// whoever undoes it takes the instance's content lock first. Do not hold that lock here.
    pub async fn apply_plan<E>(
        self: &Arc<Self>,
        instance_id: &str,
        asked: BTreeSet<String>,
        plan: impl Fn(&Current) -> Result<Plan, E> + Send + Sync + 'static,
    ) -> Result<(), E>
    where
        E: From<ContentError> + Send + 'static,
    {
        let (content, id) = (Arc::clone(self), instance_id.to_owned());
        to_its_end(async move {
            let work = content.apply_locked(&id, &asked, &plan);
            content.instance_locks.content(&id, work).await
        })
        .await
    }

    /// [`apply_plan`](Self::apply_plan) for one mod or pack: reads only the paths `asked`, as a
    /// modpack can have placed thousands of files. Returns what `plan` gives beside its plan.
    pub(crate) async fn apply_to_one<T: Send + 'static>(
        self: &Arc<Self>,
        instance_id: &str,
        asked: BTreeSet<String>,
        plan: impl Fn(&Current, &[Listed]) -> Result<(Plan, T), ContentError>
        + Send
        + Sync
        + 'static,
    ) -> Result<T, ContentError> {
        let (content, id) = (Arc::clone(self), instance_id.to_owned());
        to_its_end(async move {
            let work = content.apply_to_one_locked(&id, &asked, &plan);
            let work = content.content_store.with_files(work);
            content.instance_locks.content(&id, work).await
        })
        .await
    }

    async fn apply_to_one_locked<T: Send>(
        &self,
        instance_id: &str,
        asked: &BTreeSet<String>,
        plan: &(
             impl Fn(&Current, &[Listed]) -> Result<(Plan, T), ContentError> + Sync
         ),
    ) -> Result<T, ContentError> {
        let instance = self.instance(instance_id).await?;
        settle(self, &instance).await?;
        let files = self.transactions(&instance).await?;
        for tries_left in (0..TRIES).rev() {
            let current = self.read(&instance, asked, false).await?;
            let listed = self.listed(&instance).await?;
            let (plan, answer) = plan(&current, &listed)?;
            let written = plan.files.iter().filter_map(|change| {
                Some((change.path().to_owned(), change.writes()?.sha1.clone()))
            });
            let written: Vec<_> = written.collect();
            match self.change(&instance, &files, &current, plan).await {
                Err(ContentError::EditedMeanwhile(path)) if tries_left > 0 => {
                    tracing::info!(%instance_id, path, "Planning a change again, as a file of it was edited");
                }
                done => {
                    done?;
                    for (path, sha1) in written {
                        if let Err(error) =
                            self.save_hash(&instance, &path, sha1).await
                        {
                            tracing::warn!(%instance_id, path, %error, "A file is placed, but its hash was not saved");
                        }
                    }
                    return Ok(answer);
                }
            }
        }
        unreachable!("the last try returns")
    }

    async fn listed(
        &self,
        instance: &Instance,
    ) -> Result<Vec<Listed>, ContentError> {
        let entries = match &instance.applied_content_set_id {
            Some(id) => {
                content_rows::get_content_entries(id, &self.pool).await?
            }
            None => Vec::new(),
        };
        let mut entries: HashMap<_, _> = entries
            .into_iter()
            .filter_map(|entry| Some((entry.file_id.clone()?, entry)))
            .collect();
        let files =
            content_rows::get_instance_files(&instance.id, &self.pool).await?;
        let listed = files.into_iter().map(|file| Listed {
            entry: entries.remove(&file.id),
            file,
        });
        Ok(listed.collect())
    }

    async fn apply_locked<E: From<ContentError>>(
        &self,
        instance_id: &str,
        asked: &BTreeSet<String>,
        plan: &(impl Fn(&Current) -> Result<Plan, E> + Sync),
    ) -> Result<(), E> {
        let instance = self.instance(instance_id).await?;
        settle(self, &instance).await?;
        let files = self.transactions(&instance).await?;
        for tries_left in (0..TRIES).rev() {
            let current = self.read(&instance, asked, true).await?;
            let plan = plan(&current)?;
            match self.change(&instance, &files, &current, plan).await {
                Err(ContentError::EditedMeanwhile(path)) if tries_left > 0 => {
                    tracing::info!(%instance_id, path, "Planning a change again, as a file of it was edited");
                }
                done => return Ok(done?),
            }
        }
        unreachable!("the last try returns")
    }

    /// Ends what a program that stopped left half done in any instance's files. One whose files
    /// another program holds is tried again before it starts.
    pub async fn settle_all(&self) -> Result<(), ContentError> {
        for id in rows::unfinished(&self.pool).await? {
            let settled = async {
                let instance = self.instance(&id).await?;
                settle(self, &instance).await
            };
            if let Err(error) = settled.await {
                tracing::error!(instance_id = %id, %error, "The files of an instance are half old and half new");
            }
        }
        Ok(())
    }

    /// Ends what a program that stopped left half done in the instance's files. Call this with its
    /// content locked, before anything reads or starts it.
    pub async fn settle(&self, instance_id: &str) -> Result<(), ContentError> {
        settle(self, &self.instance(instance_id).await?).await
    }

    /// Runs `work` with the instance's content locked, and nothing in its files left half done.
    pub async fn locked<T, E: From<ContentError>>(
        &self,
        instance_id: &str,
        work: impl Future<Output = Result<T, E>>,
    ) -> Result<T, E> {
        let work = async {
            self.settle(instance_id).await?;
            work.await
        };
        self.instance_locks.content(instance_id, work).await
    }

    async fn instance(
        &self,
        instance_id: &str,
    ) -> Result<Instance, ContentError> {
        Ok(instance_rows::get_instance_by_id(instance_id, &self.pool)
            .await?
            .ok_or(RecordError::NoInstance)?)
    }

    fn folder(&self, instance: &Instance) -> PathBuf {
        self.folders.instances.join(&instance.path)
    }

    async fn read(
        &self,
        instance: &Instance,
        asked: &BTreeSet<String>,
        of_packs: bool,
    ) -> Result<Current, ContentError> {
        let rows =
            content_rows::tracked_files(&self.pool, &instance.id).await?;
        let placed = rows::placed_files(&self.pool, &instance.id).await?;
        let (folder, side) = (self.folder(instance), instance.kind.side());
        let asked = asked.clone();
        Ok(blocking(move || {
            let folder = open_instance_folder(&folder)?;
            Current::read(&folder, side, rows, placed, &asked, of_packs)
        })
        .await?)
    }

    async fn transactions(
        &self,
        instance: &Instance,
    ) -> Result<TxFileSystem, ContentError> {
        let root = self.folder(instance);
        crate::io::create_dir_all(&root).await?;
        let folder = open_instance_folder(&root)?;
        // Not one of ours, as those are settled: a server's backup is being put back.
        if TxFileSystem::is_half_done(&folder)? {
            return Err(ContentError::HalfRestored);
        }
        self.open(instance, folder).await
    }

    async fn open(
        &self,
        instance: &Instance,
        folder: Folder,
    ) -> Result<TxFileSystem, ContentError> {
        let (pool, id) = (self.pool.clone(), instance.id.clone());
        let is_committed = move |transaction: TxId| {
            let (pool, id) = (pool.clone(), id.clone());
            async move {
                rows::is_committed(&pool, &id, transaction)
                    .await
                    .map_err(|error| Arc::new(error) as Cause)
            }
        };
        Ok(TxFileSystem::builder(folder)
            .verify_commit(is_committed)
            .make()
            .await?)
    }

    /// Boxed for the same reason as [`settle`].
    fn change<'a>(
        &'a self,
        instance: &'a Instance,
        files: &'a TxFileSystem,
        current: &'a Current,
        plan: Plan,
    ) -> BoxFuture<'a, Result<(), ContentError>> {
        Box::pin(async move {
            let paths = plan.files.iter().map(FileChange::path);
            let taken = plan.taken();
            for path in paths.chain(taken.into_iter().map(|(path, _)| path)) {
                if !current.may_change(path) {
                    return Err(ContentError::InWorld(path.to_owned()));
                }
            }
            nothing_is_lost(current, &plan)?;
            // Until the rows that use them are in, only these keep the files from a cleanup.
            let _last_copies = self.keep_last_copies(instance, &plan).await?;
            let sources =
                Sources::of(plan.writes().collect(), &self.content_store)
                    .await?;
            check_edit(&self.pool, &instance.id, &plan.rows.details).await?;
            let _runtime = if plan.rows.details.changes_runtime() {
                Some(self.content_store.runtime_cache_lock.read().await)
            } else {
                None
            };
            let change = RowsToWrite {
                instance,
                current,
                plan: &plan,
            };
            if plan.files.is_empty() && plan.worlds.is_empty() {
                change.write(&self.pool, None).await?;
            } else {
                let folder =
                    Arc::new(open_instance_folder(&self.folder(instance))?);
                before_change();
                rows::begin(&self.pool, &instance.id).await?;
                let done = files
                    .with_transaction(async |tx| {
                        place(tx, &plan, &sources).await?;
                        // After the transaction noted each file: what changes from here on it sees itself.
                        unchanged(&folder, current, &plan).await?;
                        let id = tx.apply().await.map_err(or_edited_last)?;
                        change.write(&self.pool, Some(id)).await
                    })
                    .await;
                let is_half_done = matches!(
                    done,
                    Err(ContentError::Transaction(TxError::Unfinished(_)))
                );
                if !is_half_done
                    && let Err(error) =
                        rows::end(&self.pool, &instance.id).await
                {
                    tracing::warn!(instance_id = %instance.id, %error, "A change of files is over, but still noted");
                }
                done?;
            }
            self.tell(instance, &plan);
            Ok(())
        })
    }

    /// Puts each mod or pack that goes in the library, which may have the only other one. It asks
    /// Modrinth before it deletes one for good.
    async fn keep_last_copies(
        &self,
        instance: &Instance,
        plan: &Plan,
    ) -> Result<Vec<StoredFileHandle>, ContentError> {
        let gone = plan.taken().into_iter().filter(|(path, old)| {
            *old == Old::Gone && (is_content_path(path) || is_archive(path))
        });
        let gone: Vec<_> = gone.map(|(path, _)| path).collect();
        let mut kept = Vec::new();
        if gone.is_empty() {
            return Ok(kept);
        }
        let folder = Arc::new(open_instance_folder(&self.folder(instance))?);
        for path in gone {
            let stored = self.content_store.store_file_in(&folder, path).await;
            kept.push(stored.map_err(|error| match error {
                StoreError::ChangedOutside(_) => {
                    ContentError::EditedMeanwhile(path.to_owned())
                }
                StoreError::Io(error)
                    if error.kind() == ErrorKind::NotFound =>
                {
                    ContentError::EditedMeanwhile(path.to_owned())
                }
                error => error.into(),
            })?);
        }
        Ok(kept)
    }

    fn tell(&self, instance: &Instance, plan: &Plan) {
        let paths = plan.files.iter().flat_map(|change| {
            [Some(change.path()), change.takes().map(|(path, _)| path)]
        });
        let paths: BTreeSet<_> = paths.flatten().map(str::to_owned).collect();
        changes::paths(
            &self.pool,
            &self.changed_paths,
            &instance.id,
            paths.into_iter().collect(),
        );
        if !plan.worlds.is_empty() {
            changes::worlds(&self.pool, &instance.id);
        }
        changes::instance(&self.pool, &instance.id);
    }
}

/// See [`ContentFiles::settle`].
// Boxed, as `tokio::spawn` cannot see otherwise that it is `Send`.
pub(crate) fn settle<'a>(
    content: &'a ContentFiles,
    instance: &'a Instance,
) -> BoxFuture<'a, Result<(), ContentError>> {
    Box::pin(async move {
        let unfinished = rows::unfinished(&content.pool).await?;
        if unfinished.contains(&instance.id) {
            let root = content.folder(instance);
            // Else it may be a link to a disk that is not connected now, and the note is for later.
            if tokio::fs::try_exists(&root).await? {
                match content.open(instance, open_instance_folder(&root)?).await
                {
                    // The rest is settled, and what someone changed since stays.
                    Err(ContentError::Transaction(
                        error @ TxError::Conflict { .. },
                    )) => {
                        tracing::warn!(instance_id = %instance.id, %error, "A change that was cut short is undone but for one file");
                    }
                    settled => drop(settled?),
                }
                rows::end(&content.pool, &instance.id).await?;
            }
        }
        Ok(())
    })
}

/// Runs `work` to its end, also when nobody waits for it any more.
async fn to_its_end<T: Send + 'static>(
    work: impl Future<Output = T> + Send + 'static,
) -> T {
    match tokio::spawn(work).await {
        Ok(done) => done,
        Err(error) => std::panic::resume_unwind(error.into_panic()),
    }
}

async fn blocking<
    T: Send + 'static,
    E: From<std::io::Error> + Send + 'static,
>(
    work: impl FnOnce() -> Result<T, E> + Send + 'static,
) -> Result<T, E> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(std::io::Error::other)?
}

/// Someone took away the file at `path` since it was read, or put one there.
fn or_edited(path: &str) -> impl FnOnce(TxError) -> ContentError {
    move |error| match &error {
        TxError::Platform(platform)
            if matches!(
                platform.tag(),
                Some(SystemErrorTag::NotFound | SystemErrorTag::AlreadyExists)
            ) =>
        {
            ContentError::EditedMeanwhile(path.to_owned())
        }
        _ => error.into(),
    }
}

/// Someone changed a file after this looked at it, and nothing changed.
fn or_edited_last(error: TxError) -> ContentError {
    match error {
        TxError::Conflict { path, undone: true } => {
            ContentError::EditedMeanwhile(path)
        }
        error => error.into(),
    }
}

/// Whether the file at `path` is a mod or a pack by its name, in any folder, on or off.
fn is_archive(path: &str) -> bool {
    let path = path.to_ascii_lowercase();
    let path = path.strip_suffix(".disabled").unwrap_or(&path);
    path.ends_with(".jar") || path.ends_with(".zip")
}

/// Fails when `plan` takes away what is not a file, or puts something where there is a file that it
/// does not take away: that would be gone, and nobody has it.
fn nothing_is_lost(current: &Current, plan: &Plan) -> Result<(), ContentError> {
    let mut taken = BTreeSet::new();
    for (path, _) in plan.taken() {
        let key = current.key(path);
        if matches!(
            current.disk.get(&key),
            Some(OnDisk::Folder | OnDisk::Other)
        ) {
            return Err(ContentError::InTheWay(path.to_owned()));
        }
        taken.insert(key);
    }
    for world in &plan.worlds {
        if current.world_of(&world.folder).is_some() {
            return Err(ContentError::InWorld(world.folder.clone()));
        }
    }
    let files = plan.files.iter().filter_map(|change| match change {
        FileChange::Add { path, .. } | FileChange::Replace { path, .. } => {
            Some(path.clone())
        }
        FileChange::Switch { path, on } => Some(place_on_disk(path, *on)),
        FileChange::Remove { .. } => None,
    });
    let worlds = plan.worlds.iter().map(|world| world.folder.clone());
    for path in files.chain(worlds) {
        if current.is_there(&path) && !taken.contains(&current.key(&path)) {
            return Err(ContentError::InTheWay(path));
        }
        for above in folders_of(&path) {
            let key = current.key(above);
            let found = current.disk.get(&key);
            if matches!(found, Some(OnDisk::File { .. } | OnDisk::Other))
                && !taken.contains(&key)
            {
                return Err(ContentError::InTheWay(above.to_owned()));
            }
        }
    }
    Ok(())
}

/// Plans every move of `plan`. What goes comes first: a new file may get the name of an old one.
async fn place(
    tx: &mut Transaction,
    plan: &Plan,
    sources: &Sources,
) -> Result<(), ContentError> {
    for (path, old) in plan.taken() {
        match old {
            Old::Gone => tx.remove(path).await,
            Old::Aside => {
                tx.rename(path, &format!("{}/{path}", plan.aside)).await
            }
        }
        .map_err(or_edited(path))?;
    }
    for change in &plan.files {
        match change {
            FileChange::Add { path, file }
            | FileChange::Replace { path, file, .. } => {
                let (sources, file) = (sources.clone(), file.clone());
                let content = blocking(move || sources.open(&file)).await?;
                tx.write_file(path, content).await?;
            }
            FileChange::Switch { path, on } => {
                tx.rename(path, &place_on_disk(path, *on))
                    .await
                    .map_err(or_edited(path))?;
            }
            FileChange::Remove { .. } => {}
        }
    }
    for world in &plan.worlds {
        let (sources, files) = (sources.clone(), world.files.clone());
        tx.write_directory(&world.folder, move |folder| {
            for (path, file) in files {
                folder.write(&path, &mut sources.open(&file)?)?;
            }
            Ok::<_, ContentError>(())
        })
        .await
        .map_err(|error| match error {
            ContentError::Transaction(error) => or_edited(&world.folder)(error),
            error => error,
        })?;
    }
    Ok(())
}

/// Fails when a file that `plan` is about is no longer as it was read for it.
async fn unchanged(
    folder: &Arc<Folder>,
    current: &Current,
    plan: &Plan,
) -> Result<(), ContentError> {
    let mut read = Vec::new();
    for change in &plan.files {
        let switched = match change {
            FileChange::Switch { path, on } => Some(place_on_disk(path, *on)),
            _ => None,
        };
        let taken = change.takes().map(|(path, _)| path.to_owned());
        for path in [Some(change.path().to_owned()), taken, switched] {
            let Some(path) = path else { continue };
            let was = match current.disk.get(&current.key(&path)) {
                Some(OnDisk::File { size, modified, .. }) => {
                    Some(Some((*size, *modified)))
                }
                Some(OnDisk::Folder | OnDisk::Other) => Some(None),
                None => None,
            };
            read.push((path, was));
        }
    }
    let folder = Arc::clone(folder);
    blocking(move || {
        for (path, was) in read {
            let is = look(&folder, &path)?.map(|found| {
                found.is_file().then(|| {
                    let modified = found.modified().ok();
                    (found.len(), modified.map(|time| time.into_std()))
                })
            });
            if is != was {
                return Err(ContentError::EditedMeanwhile(path));
            }
        }
        Ok(())
    })
    .await
}

struct RowsToWrite<'a> {
    instance: &'a Instance,
    current: &'a Current,
    plan: &'a Plan,
}

impl RowsToWrite<'_> {
    /// All of them, and `id` last: with it in the database the files stay.
    async fn write(
        &self,
        pool: &SqliteClient,
        id: Option<TxId>,
    ) -> Result<(), ContentError> {
        // Tells an owner that their friends do not have this yet.
        let stale = if self.plan.changes_what_is_shared() {
            stale_sync_state(&self.instance.id, pool).await?
        } else {
            None
        };
        before_change();
        pool.with_transaction(async |tx| {
            write_rows(&mut *tx, self.instance, self.current, self.plan)
                .await?;
            if let Some(stale) = &stale {
                content_rows::upsert_content_set_sync_state(stale, &mut *tx)
                    .await?;
            }
            if let Some(id) = id {
                rows::commit(&mut *tx, &self.instance.id, id).await?;
            }
            Ok::<_, ContentError>(())
        })
        .await
    }
}

async fn write_rows(
    tx: &mut SqlTransaction<Sqlite>,
    instance: &Instance,
    current: &Current,
    plan: &Plan,
) -> Result<(), ContentError> {
    let id = instance.id.as_str();
    let content_set_id =
        instance.applied_content_set_id.as_deref().ok_or_else(|| {
            RecordError::Stored(format!(
                "instance {id} has no applied content set"
            ))
        })?;
    let written: HashMap<String, &Ready> = plan
        .files
        .iter()
        .filter_map(|change| {
            Some((place_on_disk(change.path(), true), change.writes()?))
        })
        .collect();
    let rows = &plan.rows;
    for (from, to) in &rows.moved {
        let sides = match rows.tracked.get(to) {
            Some(Some((_, sides))) => Some(sides),
            _ => current
                .rows
                .iter()
                .find(|(row, _)| row.relative_path == *from)
                .map(|(_, sides)| sides),
        };
        content_rows::rename_instance_file(
            id,
            from,
            to,
            to.rsplit('/').next().unwrap_or(to),
            sides.is_none_or(content_rows::EntrySides::runs),
            &mut *tx,
        )
        .await?;
    }
    for (path, row) in &rows.tracked {
        let Some((file, sides)) = row else {
            content_rows::forget_tracked_file(&mut *tx, id, path).await?;
            continue;
        };
        let mut file = file.clone();
        let ready = written.get(path);
        if let Some(ready) = ready {
            file.size = ready.size;
        }
        let project_type = if instance.kind.is_server() {
            server_addon_type(path)
        } else {
            project_type_from_relative_path(path)
        };
        let file_id = content_rows::write_tracked_file(
            &mut *tx,
            id,
            content_set_id,
            &file,
            project_type,
        )
        .await?;
        content_rows::write_entry_sides(&mut *tx, &file_id, sides).await?;
        match ready.map(|ready| &ready.from) {
            Some(Bytes::Library(sha512)) => {
                let sha512 = sha512.to_string();
                let copy = FileStorageKind::Copy;
                set_file_storage(&mut *tx, &file_id, &sha512, copy).await?;
            }
            // The one there before may have been a link into the library.
            Some(_) => {
                content_rows::remove_file_storage(&mut *tx, &file_id)
                    .await
                    .map_err(RecordError::from)?;
            }
            None => {}
        }
    }
    for (path, placed) in &rows.placed {
        rows::set_placed_file(&mut *tx, id, path, placed.as_ref()).await?;
    }
    if let Some(skipped) = &rows.skipped {
        let skipped: Vec<_> =
            skipped.iter().map(|(by, file)| (*by, file)).collect();
        content_rows::write_skipped_files(
            &mut *tx,
            id,
            content_set_id,
            skipped,
        )
        .await?;
    }
    write_edit(&mut *tx, id, rows.details.clone()).await?;
    Ok(())
}
