//! Fills a new instance with the files of another one, or of another launcher's: all of them or none.
//! The folder they come from is only read. Whatever cannot be read whole is an error, so a copy never
//! misses a part of a world without anyone knowing. Only empty folders are left out.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt::Display;
use std::io::{self, ErrorKind, Read};
use std::path::{Path, PathBuf};

use ::instances::adapters::sqlite::content_rows::{
    self, EntrySides, TrackedFile,
};
use ::instances::apply::{
    Bytes, Current, FileChange, NewWorld, Old, OnDisk, Placed, Plan, Ready,
    RowChanges, placed_files,
};
use ::instances::content_store::{FileContent, StoredFileHandle};
use ::instances::io::open_instance_folder;
use ::instances::paths::{
    content_file_path, is_managed_content_path, place_on_disk,
};
use ::instances::{ContentSourceKind, Instance};
use anyhow::bail;
use cap_std::time::SystemTime;
use copal_files::{
    Folder, TX_FOLDER, clean, held_elsewhere, is_held_elsewhere,
};
use tokio_util::sync::CancellationToken;

use super::new_worlds::{GATHERING, saved_world};
use super::ready::ReadyError;
use super::recovery::{name_on_disk, settle_files};
use crate::api::pack::sandboxed_install::{
    REPLACED_FILES, aside, instance_dir, instance_metadata,
};
use crate::install::{
    InstallPhaseDetails, InstallPhaseId, InstallProgress,
    InstallProgressReporter,
};
use crate::util::disk_room;
use crate::{Engine, ErrorKind as Kind};

/// Where the files come from.
#[derive(Debug)]
pub(crate) struct Source {
    root: PathBuf,
    /// The instance whose folder this is, or `None` for another launcher's.
    instance: Option<Instance>,
}

/// Each file of a folder by its path, as it was when it was listed.
type Listed = BTreeMap<String, Stamp>;

#[derive(Debug, Clone, PartialEq, Eq)]
struct Stamp {
    size: u64,
    modified: Option<SystemTime>,
}

/// The worlds are copied last, so a cancel before that finds none in the new instance.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Part {
    /// Everything but `saves`.
    Files,
    /// Everything in `saves`.
    Worlds,
}

impl Part {
    fn has(self, path: &str) -> bool {
        let mut parts = path.split('/');
        let first = parts.next().unwrap_or_default();
        let in_saves = name_on_disk(first) == name_on_disk("saves");
        match self {
            Self::Files => !in_saves && first != TX_FOLDER,
            Self::Worlds => in_saves && parts.next() != Some(GATHERING),
        }
    }
}

impl Source {
    pub(crate) async fn folder(root: &Path) -> crate::Result<Self> {
        Ok(Self {
            root: tokio::fs::canonicalize(root).await?,
            instance: None,
        })
    }

    pub(crate) async fn instance(
        state: &Engine,
        instance_id: &str,
    ) -> crate::Result<Self> {
        let metadata = instance_metadata(state, instance_id).await?;
        let root = instance_dir(state, &metadata);
        Ok(Self {
            root: tokio::fs::canonicalize(root).await?,
            instance: Some(metadata.instance),
        })
    }

    /// Everything but the worlds, for the instance `to`. One that an earlier try copied stays.
    pub(crate) async fn copy_files(
        &self,
        state: &Engine,
        to: &str,
        reporter: &InstallProgressReporter,
        details: &InstallPhaseDetails,
    ) -> crate::Result<()> {
        self.not_running(state)?;
        let (listed, links) = match &self.instance {
            // Not while a change of it has a file in neither its old nor its new place.
            Some(Instance { id, .. }) => {
                settle_files(state, id).await?;
                let list = self.list(Part::Files);
                state.instance_locks.content(id, list).await?
            }
            None => self.list(Part::Files).await?,
        };
        // Also before the files: a world that cannot be copied ends this before anything is.
        let (worlds, _) = self.list(Part::Worlds).await?;
        self.check_room(state, to, [&listed, &worlds]).await?;

        let known = Known::of(state, self.instance.as_ref());
        let known = Box::pin(known).await?;
        let mut files = self.hash(&listed, reporter, details).await?;
        // While these are held, the library deletes none of them.
        let mut held = Vec::new();
        for (path, file) in &mut files {
            if is_managed_content_path(path) {
                let source = self.root.join(path);
                let stored = state.content_store.store_file(&source).await?;
                file.from = Bytes::Library(stored.sha512.parse()?);
                held.push(stored);
            }
        }
        // The others are links into the library, or in a folder that is a link.
        for (path, stored) in &known.stored {
            if files.contains_key(path) {
                continue;
            }
            let Stored::Here { sha1, file } = stored else {
                bail!(Kind::InputError(format!(
                    "repair {path} before duplicating this instance"
                )));
            };
            let ready = Ready {
                from: Bytes::Library(file.sha512.parse()?),
                sha1: sha1.clone(),
                size: file.size(),
            };
            files.insert(path.clone(), ready);
        }
        for path in links {
            if !files.contains_key(&path) {
                tracing::warn!(
                    path,
                    "Left out a link while copying an instance"
                );
            }
        }

        let tracked = known.rows_of(&files);
        // An earlier try may have copied a file that the source has no more, or has under another name.
        let metadata = instance_metadata(state, to).await?;
        let into = instance_dir(state, &metadata);
        let (before, _) = list_in(into, Part::Files).await?;
        let before: Vec<_> = before
            .into_keys()
            .filter(|path| path.split('/').next() != Some(REPLACED_FILES))
            .collect();
        let asked = files.keys().chain(&before).cloned().collect();
        let (placed, aside) = (known.placed, aside("copy"));
        state
            .content_files
            .apply_plan(to, asked, move |current| {
                let mut tracked = tracked.clone();
                for (row, _) in &current.rows {
                    tracked.entry(row.relative_path.clone()).or_insert(None);
                }
                let mut changes = changes(current, &files);
                changes.extend(left_over(current, &before, &files));
                let mut placed = placed.clone();
                for path in current.placed.keys() {
                    placed.entry(path.clone()).or_insert(None);
                }
                Ok::<_, crate::Error>(Plan {
                    files: changes,
                    worlds: Vec::new(),
                    rows: RowChanges {
                        tracked,
                        placed,
                        ..Default::default()
                    },
                    aside: aside.clone(),
                })
            })
            .await?;
        for path in &known.locked {
            if tracked_is_there(state, to, path).await? {
                state
                    .content_files
                    .set_project_locked(to, path, true)
                    .await?;
            }
        }
        Ok(())
    }

    /// The worlds and whatever else is in `saves`, for the instance `to`.
    pub(crate) async fn copy_worlds(
        &self,
        state: &Engine,
        to: &str,
        reporter: &InstallProgressReporter,
        details: &InstallPhaseDetails,
    ) -> crate::Result<()> {
        self.not_running(state)?;
        let (listed, _) = self.list(Part::Worlds).await?;
        if listed.is_empty() {
            return Ok(());
        }
        let files = self.hash(&listed, reporter, details).await?;
        self.place_worlds(state, to, listed, files).await
    }

    /// Fails when anything in `saves` is no longer as it was `listed` and read. As each file is checked
    /// again while it is written, the copy is how all of it was at one moment.
    async fn place_worlds(
        &self,
        state: &Engine,
        to: &str,
        listed: Listed,
        files: BTreeMap<String, Ready>,
    ) -> crate::Result<()> {
        let mut worlds: BTreeMap<String, BTreeMap<String, Ready>> =
            BTreeMap::new();
        let mut loose = BTreeMap::new();
        for (path, file) in files {
            match saved_world(&path).map(str::len) {
                Some(end) if end < path.len() => {
                    let (world, inside) = (&path[..end], &path[end + 1..]);
                    worlds
                        .entry(world.to_owned())
                        .or_default()
                        .insert(inside.to_owned(), file);
                }
                _ => {
                    loose.insert(path, file);
                }
            }
        }
        let levels = worlds.keys().map(|world| format!("{world}/level.dat"));
        let asked: BTreeSet<String> =
            loose.keys().cloned().chain(levels).collect();

        let metadata = instance_metadata(state, to).await?;
        let (from, into) = (self.root.clone(), instance_dir(state, &metadata));
        let aside = aside("copy");
        state
            .content_files
            .apply_plan(to, asked, move |current| -> crate::Result<Plan> {
                let (now, _) = list(&open_instance_folder(&from)?, Part::Worlds)?;
                if let Some(path) = differs(&listed, &now) {
                    bail!(Kind::InputError(format!(
                        "{path} changed while it was copied. Close whatever uses it and try again."
                    )));
                }
                let into = open_instance_folder(&into)?;
                // One that is there is from an earlier try of this, or else someone's and in the way.
                let new = worlds.iter().filter(|(world, files)| {
                    !current.is_there(world) || !is_whole(&into, world, files)
                });
                Ok(Plan {
                    files: changes(current, &loose),
                    worlds: new
                        .map(|(folder, files)| NewWorld {
                            folder: folder.clone(),
                            files: files.clone(),
                        })
                        .collect(),
                    rows: RowChanges::default(),
                    aside: aside.clone(),
                })
            })
            .await
    }

    fn not_running(&self, state: &Engine) -> crate::Result<()> {
        if let Some(source) = &self.instance
            && state.process_manager.is_running(&source.id)
        {
            bail!(Kind::InputError(
                "stop the source instance before duplicating it".to_owned()
            ));
        }
        Ok(())
    }

    async fn list(&self, part: Part) -> crate::Result<(Listed, Vec<String>)> {
        list_in(self.root.clone(), part).await
    }

    async fn check_room(
        &self,
        state: &Engine,
        to: &str,
        parts: [&Listed; 2],
    ) -> crate::Result<()> {
        let folder = instance_dir(state, &instance_metadata(state, to).await?);
        let (into, parts) = (folder.clone(), parts.map(Clone::clone));
        let needed = tokio::task::spawn_blocking(move || {
            let into = open_instance_folder(&into)?;
            Ok::<_, io::Error>(still_to_copy(&into, &parts))
        })
        .await??;
        let room = disk_room::room(&folder)?;
        if needed > room {
            bail!(ReadyError::NoRoom {
                folder,
                needed,
                room,
            });
        }
        Ok(())
    }

    /// Reads every file that was `listed`, for what the copy of each has to be.
    async fn hash(
        &self,
        listed: &Listed,
        reporter: &InstallProgressReporter,
        details: &InstallPhaseDetails,
    ) -> crate::Result<BTreeMap<String, Ready>> {
        let (root, listed) = (self.root.clone(), listed.clone());
        let (reporter, details) = (reporter.clone(), details.clone());
        let cancelled = CancellationToken::new();
        let _cancels = cancelled.clone().drop_guard();
        let hashed = tokio::task::spawn_blocking(move || {
            let folder = open_instance_folder(&root)?;
            let total = listed.len() as u64;
            let mut files = BTreeMap::new();
            for (path, stamp) in listed {
                let sha1 = sha1_of(&folder, &path, stamp.size, &cancelled)
                    .map_err(|error| about(&path, &error))?;
                let from = Bytes::File {
                    root: root.clone(),
                    path: path.clone(),
                };
                let size = stamp.size;
                files.insert(path, Ready { from, sha1, size });
                let progress = InstallProgress {
                    current: files.len() as u64,
                    total,
                    secondary: None,
                };
                reporter.show(
                    InstallPhaseId::PreparingInstance,
                    Some(progress),
                    details.clone(),
                );
            }
            Ok::<_, io::Error>(files)
        });
        Ok(hashed.await??)
    }
}

/// What the database says about the files of an instance that is copied.
#[derive(Default)]
struct Known {
    /// By the path each file has while it is on.
    rows: HashMap<String, (TrackedFile, EntrySides)>,
    /// What the library has of them, by the path on disk.
    stored: HashMap<String, Stored>,
    placed: BTreeMap<String, Option<Placed>>,
    locked: Vec<String>,
}

enum Stored {
    Here {
        sha1: String,
        file: StoredFileHandle,
    },
    Damaged,
}

impl Known {
    async fn of(
        state: &Engine,
        source: Option<&Instance>,
    ) -> crate::Result<Self> {
        let Some(Instance { id, .. }) = source else {
            return Ok(Self::default());
        };
        let pool = &state.pool;
        let files = state.content_files.sync_content_files(id).await?;
        let locked = content_rows::get_locked_instance_file_ids(id, pool);
        let locked = locked.await?;
        let mut known = Self {
            rows: content_rows::tracked_files(pool, id)
                .await?
                .into_iter()
                .map(|(row, sides)| (row.relative_path.clone(), (row, sides)))
                .collect(),
            placed: placed_files(pool, id)
                .await?
                .into_iter()
                .map(|(path, placed)| (path, Some(placed)))
                .collect(),
            ..Self::default()
        };
        for file in files.into_iter().filter(|file| !file.missing) {
            if locked.contains(&file.id) {
                known.locked.push(file.relative_path.clone());
            }
            let stored = match state.content_store.file_content(&file).await? {
                FileContent::Stored { stored_file, .. } => Stored::Here {
                    sha1: file.sha1.clone(),
                    file: stored_file,
                },
                FileContent::Damaged(_) => Stored::Damaged,
                FileContent::Unmanaged => continue,
            };
            known.stored.insert(content_file_path(&file), stored);
        }
        Ok(known)
    }

    /// The rows for the mods and packs among `files`. One that is there both on and off has the row of
    /// the one that is on.
    fn rows_of(
        &self,
        files: &BTreeMap<String, Ready>,
    ) -> BTreeMap<String, Option<(TrackedFile, EntrySides)>> {
        let mut rows = BTreeMap::new();
        for (path, file) in files {
            let when_on = place_on_disk(path, true);
            let on = when_on == *path;
            if !is_managed_content_path(path)
                || (!on && files.contains_key(&when_on))
            {
                continue;
            }
            let known = self.rows.get(&when_on);
            let sides = known.map(|(_, sides)| *sides).unwrap_or_default();
            let row = match known {
                Some((row, _)) if row.sha1 == file.sha1 => row.clone(),
                _ => TrackedFile {
                    relative_path: when_on.clone(),
                    source_kind: ContentSourceKind::Local,
                    sha1: file.sha1.clone(),
                    size: file.size,
                    project_id: None,
                    version_id: None,
                },
            };
            rows.insert(when_on, Some((row, sides.as_on_disk(on))));
        }
        rows
    }
}

async fn tracked_is_there(
    state: &Engine,
    instance_id: &str,
    path: &str,
) -> crate::Result<bool> {
    let row = content_rows::tracked_file(&state.pool, instance_id, path);
    Ok(row.await?.is_some())
}

async fn list_in(
    root: PathBuf,
    part: Part,
) -> crate::Result<(Listed, Vec<String>)> {
    Ok(tokio::task::spawn_blocking(move || {
        list(&open_instance_folder(&root)?, part)
    })
    .await??)
}

/// Every file of `part`, and the links outside of worlds. In `saves`, a link is an error: nothing behind
/// it is read, so the copy would miss that.
fn list(folder: &Folder, part: Part) -> io::Result<(Listed, Vec<String>)> {
    let mut files = Listed::new();
    let mut links = Vec::new();
    let mut folders: Vec<Option<String>> = vec![None];
    while let Some(at) = folders.pop() {
        let name_of = |name: &str| match &at {
            Some(at) => format!("{at}/{name}"),
            None => name.to_owned(),
        };
        let here = at.as_deref().unwrap_or("the instance's folder");
        let dir = folder
            .open_dir(at.as_deref())
            .map_err(|error| about(here, &error))?;
        for entry in dir.entries().map_err(|error| about(here, &error))? {
            let name = entry.map_err(|error| about(here, &error))?.file_name();
            let Some(name) = name.to_str() else {
                let path = name_of(&name.to_string_lossy());
                let why = "its name is not valid text";
                return Err(unreadable(&path, ErrorKind::InvalidData, why));
            };
            let path = name_of(name);
            if !part.has(&path) {
                continue;
            }
            let found = match dir.symlink_metadata(name) {
                // Deleted since, such as an old log.
                Err(error)
                    if error.kind() == ErrorKind::NotFound
                        && part == Part::Files =>
                {
                    continue;
                }
                found => found.map_err(|error| about(&path, &error))?,
            };
            is_allowed(&path, part)?;
            let is_link = found.file_type().is_symlink();
            if found.is_dir() && !is_link {
                folders.push(Some(path));
            } else if found.is_file() && !is_link {
                let stamp = Stamp {
                    size: found.len(),
                    modified: found.modified().ok(),
                };
                files.insert(path, stamp);
            } else if part == Part::Worlds {
                return Err(io::Error::new(
                    ErrorKind::InvalidInput,
                    format!(
                        "{path} is a link to somewhere else, so the worlds cannot be copied whole. Put the real folder or file there and try again."
                    ),
                ));
            } else {
                links.push(path);
            }
        }
    }
    Ok((files, links))
}

/// Refuses a name that `apply` does not place, before anything is read. Inside of a world every name is
/// fine.
fn is_allowed(path: &str, part: Part) -> io::Result<()> {
    let placed = match part {
        Part::Files => path,
        Part::Worlds => saved_world(path).unwrap_or(path),
    };
    clean(placed).map(drop).map_err(|_| {
        io::Error::new(
            ErrorKind::InvalidInput,
            format!(
                "{path} has a name that cannot be copied. Rename it and try again."
            ),
        )
    })
}

/// The SHA-1 of the first `size` bytes of the file at `path`, which can be of any size.
fn sha1_of(
    folder: &Folder,
    path: &str,
    size: u64,
    cancelled: &CancellationToken,
) -> io::Result<String> {
    let file = folder.open_file(path)?.ok_or(ErrorKind::NotFound)?;
    let mut file = file.take(size);
    let mut sha1 = sha1_smol::Sha1::new();
    let mut buffer = vec![0; 256 * 1024];
    loop {
        if cancelled.is_cancelled() {
            return Err(io::Error::other("the copy was cancelled"));
        }
        match file.read(&mut buffer)? {
            0 => return Ok(sha1.digest().to_string()),
            read => sha1.update(&buffer[..read]),
        }
    }
}

/// The bytes of `parts` that an earlier try did not copy into `into`.
fn still_to_copy(into: &Folder, parts: &[Listed]) -> u64 {
    parts
        .iter()
        .flatten()
        .filter(|(path, file)| !is_copied(into, path, file.size))
        .fold(0_u64, |all, (_, file)| all.saturating_add(file.size))
}

fn is_copied(into: &Folder, path: &str, size: u64) -> bool {
    into.metadata(path)
        .is_ok_and(|found| found.is_file() && found.len() == size)
}

/// `error` reading `path`, which it names.
fn about(path: &str, error: &io::Error) -> io::Error {
    if is_held_elsewhere(error) {
        return held_elsewhere(ErrorKind::ResourceBusy.into(), path);
    }
    unreadable(path, error.kind(), error)
}

fn unreadable(path: &str, kind: ErrorKind, why: impl Display) -> io::Error {
    io::Error::new(kind, format!("{path} cannot be read: {why}"))
}

/// A file that is not the same in both, if any.
fn differs<'a>(before: &'a Listed, now: &'a Listed) -> Option<&'a str> {
    let changed = before
        .iter()
        .find(|(path, stamp)| now.get(*path) != Some(*stamp));
    let new = || now.iter().find(|(path, _)| !before.contains_key(*path));
    changed.or_else(new).map(|(path, _)| path.as_str())
}

/// Whether the world that is in `folder` has all of `files`, as large as they are.
fn is_whole(
    folder: &Folder,
    world: &str,
    files: &BTreeMap<String, Ready>,
) -> bool {
    files.iter().all(|(path, file)| {
        is_copied(folder, &format!("{world}/{path}"), file.size)
    })
}

/// What it takes for the instance to have `files`. A file that is there and differs is kept aside.
fn changes(
    current: &Current,
    files: &BTreeMap<String, Ready>,
) -> Vec<FileChange> {
    let change = |(path, file): (&String, &Ready)| {
        let (path, file) = (path.clone(), file.clone());
        match current.disk.get(&current.key(&path)) {
            Some(OnDisk::File { sha1, .. }) if *sha1 == file.sha1 => None,
            Some(OnDisk::File { .. }) => Some(FileChange::Replace {
                path,
                file,
                moved_from: None,
                old: Old::Aside,
            }),
            Some(OnDisk::Folder | OnDisk::Other) | None => {
                Some(FileChange::Add { path, file })
            }
        }
    };
    files.iter().filter_map(change).collect()
}

/// Takes away what an earlier try copied, of the files that were there `before`, when it is not among
/// `files`. Someone may have changed it since, so it is kept aside.
fn left_over(
    current: &Current,
    before: &[String],
    files: &BTreeMap<String, Ready>,
) -> Vec<FileChange> {
    let wanted: BTreeSet<_> =
        files.keys().map(|path| current.key(path)).collect();
    before
        .iter()
        .filter(|path| {
            let key = current.key(path);
            let found = current.disk.get(&key);
            matches!(found, Some(OnDisk::File { .. })) && !wanted.contains(&key)
        })
        .map(|path| FileChange::Remove {
            path: path.clone(),
            old: Old::Aside,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::sync::Arc;

    use ::instances::adapters::sqlite::content_rows::{
        set_entry_sides, upsert_tracked_file,
    };
    use ::instances::apply::set_placed_file;

    use super::*;
    use crate::install::plan::plan;
    use crate::install::wanted::{
        self, FileState, Replaces, Wanted, WantedFile,
    };
    use crate::state::tests::{add_instance, engine, link_dir};

    const FROM: &str = "local:from";
    const TO: &str = "local:to";
    const LEVEL: &str = "saves/Mine/level.dat";

    struct Copying {
        engine: Arc<Engine>,
        _dir: tempfile::TempDir,
    }

    impl Copying {
        /// An instance with `files`, and an empty one to copy it into.
        async fn of(files: &[(&str, &str)]) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let engine = engine(dir.path().to_owned()).await;
            let copying = Self { engine, _dir: dir };
            for (id, folder) in [(FROM, "From"), (TO, "To")] {
                add_instance(&copying.engine, id, folder).await;
                fs::create_dir_all(copying.folder(folder)).unwrap();
            }
            for (path, text) in files {
                copying.write("From", path, text);
            }
            copying
        }

        fn folder(&self, name: &str) -> PathBuf {
            self.engine.directories.instances_dir().join(name)
        }

        fn write(&self, folder: &str, path: &str, text: &str) {
            let path = self.folder(folder).join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }

        fn files(&self, folder: &str) -> BTreeMap<String, String> {
            let root = open_instance_folder(&self.folder(folder)).unwrap();
            let mut all = BTreeMap::new();
            for part in [Part::Files, Part::Worlds] {
                for (path, _) in list(&root, part).unwrap().0 {
                    let text =
                        fs::read_to_string(self.folder(folder).join(&path));
                    all.insert(path, text.unwrap());
                }
            }
            all
        }

        fn reporter(&self) -> InstallProgressReporter {
            let runs = &self.engine.workflows.runs;
            InstallProgressReporter::run(runs.progress("copy"))
        }

        async fn copy_files(&self, source: &Source) -> crate::Result<()> {
            let details = InstallPhaseDetails::Empty;
            source
                .copy_files(&self.engine, TO, &self.reporter(), &details)
                .await
        }

        async fn copy_worlds(&self, source: &Source) -> crate::Result<()> {
            let details = InstallPhaseDetails::Empty;
            source
                .copy_worlds(&self.engine, TO, &self.reporter(), &details)
                .await
        }

        async fn copy(&self, source: &Source) -> crate::Result<()> {
            self.copy_files(source).await?;
            self.copy_worlds(source).await
        }

        async fn source(&self) -> Source {
            Source::instance(&self.engine, FROM).await.unwrap()
        }
    }

    #[tokio::test]
    async fn a_copy_has_every_file_and_what_is_known_of_it() {
        let files = [
            ("config/a.toml", "edited"),
            ("mods/off.jar.disabled", "off"),
            ("mods/own.jar", "own"),
            (LEVEL, "level"),
            ("saves/Mine/region/r.0.0.mca", "region"),
            ("saves/notes.txt", "notes"),
        ];
        let copying = Copying::of(&files).await;
        let pool = &copying.engine.pool;
        let by = ContentSourceKind::ModrinthModpack;
        let row = TrackedFile {
            relative_path: "mods/off.jar".into(),
            source_kind: by,
            sha1: sha1_smol::Sha1::from("off").hexdigest(),
            size: 3,
            project_id: Some("project".into()),
            version_id: Some("version".into()),
        };
        let set = format!("content-set:{FROM}");
        upsert_tracked_file(pool, FROM, &set, &row).await.unwrap();
        let off = EntrySides::default().as_on_disk(false);
        set_entry_sides(pool, FROM, "mods/off.jar", &off)
            .await
            .unwrap();
        let placed = Placed {
            sha1: sha1_smol::Sha1::from("of the pack").hexdigest(),
            by,
            project_id: None,
            on: true,
        };
        pool.with_transaction(async |tx| {
            set_placed_file(&mut *tx, FROM, "config/a.toml", Some(&placed))
                .await
        })
        .await
        .unwrap();
        let content = &copying.engine.content_files;
        content
            .set_project_locked(FROM, "mods/off.jar", true)
            .await
            .unwrap();
        // What a change that runs or stopped has there is not the instance's.
        copying.write("From", "saves/.amberite-installing/New/a", "half");

        let source = copying.source().await;
        copying.copy(&source).await.unwrap();
        // Nothing is left to do when it runs again after a stop.
        copying.copy(&source).await.unwrap();

        let all = files.map(|(path, text)| (path.to_owned(), text.to_owned()));
        let all = BTreeMap::from(all);
        assert_eq!(copying.files("To"), all);
        assert_eq!(copying.files("From"), all);
        assert!(!copying.folder("To").join("saves").join(GATHERING).exists());
        content.sync_content_files(TO).await.unwrap();
        let rows = content_rows::tracked_files(pool, TO).await.unwrap();
        let paths: Vec<_> =
            rows.iter().map(|(row, _)| &*row.relative_path).collect();
        assert_eq!(paths, ["mods/off.jar", "mods/own.jar"]);
        assert_eq!(rows[0], (row, off));
        assert!(content.is_project_locked(TO, "mods/off.jar").await.unwrap());
        assert!(!content.is_project_locked(TO, "mods/own.jar").await.unwrap());
        let of_pack = placed_files(pool, TO).await.unwrap();
        assert_eq!(
            of_pack,
            BTreeMap::from([("config/a.toml".to_owned(), placed)])
        );
    }

    /// A file without a row in `placed_files` counts as the person's own, and no update takes it.
    #[tokio::test]
    async fn an_update_of_a_copy_takes_what_the_pack_dropped_and_leaves_their_own()
     {
        const DROPPED: &str = "mods/dropped.jar";
        const KEPT: &str = "mods/kept.jar";
        const OWN: &str = "mods/own.jar";
        let all = [(DROPPED, "dropped"), (KEPT, "kept"), (OWN, "own")];
        let copying = Copying::of(&all).await;
        let pool = &copying.engine.pool;
        let by = ContentSourceKind::ModrinthModpack;
        let sha1_of = |text: &str| sha1_smol::Sha1::from(text).hexdigest();
        for (path, text) in [(DROPPED, "dropped"), (KEPT, "kept")] {
            let row = TrackedFile {
                relative_path: path.into(),
                source_kind: by,
                sha1: sha1_of(text),
                size: text.len() as u64,
                project_id: None,
                version_id: None,
            };
            let placed = Placed {
                sha1: sha1_of(text),
                by,
                project_id: None,
                on: true,
            };
            let set = format!("content-set:{FROM}");
            upsert_tracked_file(pool, FROM, &set, &row).await.unwrap();
            pool.with_transaction(async |tx| {
                set_placed_file(&mut *tx, FROM, path, Some(&placed)).await
            })
            .await
            .unwrap();
        }
        copying.copy(&copying.source().await).await.unwrap();

        let kept = WantedFile {
            from: wanted::Source::Here,
            sha1: sha1_of("kept"),
            size: None,
            by,
            project: None,
            state: FileState::AsTheyLeftIt,
        };
        let new = Wanted {
            files: BTreeMap::from([(KEPT.to_owned(), kept)]),
            replaces: Replaces {
                placed: vec![by],
                these: Vec::new(),
            },
            details: Default::default(),
            repair: false,
        };
        let content = &copying.engine.content_files;
        let update = move |current: &Current| -> crate::Result<Plan> {
            plan(current, &new, "aside")
                .try_map(|path, _| unreachable!("{path} is there already"))
        };
        content
            .apply_plan(TO, BTreeSet::from([KEPT.to_owned()]), update)
            .await
            .unwrap();

        let files = copying.files("To");
        let paths: Vec<_> = files.keys().map(String::as_str).collect();
        assert_eq!(paths, [KEPT, OWN]);
        assert_eq!(copying.files("From").len(), all.len());
    }

    #[tokio::test]
    async fn a_world_that_goes_through_a_link_is_an_error_and_nothing_is_copied()
     {
        let copying =
            Copying::of(&[("config/a.toml", "a"), (LEVEL, "level")]).await;
        let elsewhere = tempfile::tempdir().unwrap();
        // `mklink` takes no other slashes.
        let world = copying.folder("From").join("saves").join("Mine");
        let link = world.join("region");
        link_dir(elsewhere.path(), &link);

        let source = copying.source().await;
        let error = copying.copy(&source).await.unwrap_err().to_string();
        assert!(error.contains("saves/Mine/region"), "{error}");
        assert_eq!(copying.files("To"), BTreeMap::new());
    }

    #[tokio::test]
    async fn a_world_that_changes_while_it_is_copied_is_an_error() {
        const REGION: &str = "saves/Mine/region/r.0.0.mca";
        for (path, text) in [
            (REGION, "longer than before"),
            ("saves/Mine/region/r.0.1.mca", "new"),
        ] {
            let copying =
                Copying::of(&[(LEVEL, "level"), (REGION, "region")]).await;
            let root = copying.folder("From");
            let source = Source::folder(&root).await.unwrap();
            let (listed, _) = source.list(Part::Worlds).await.unwrap();
            let details = InstallPhaseDetails::Empty;
            let files = source
                .hash(&listed, &copying.reporter(), &details)
                .await
                .unwrap();
            copying.write("From", path, text);

            let placed =
                source.place_worlds(&copying.engine, TO, listed, files);
            let error = placed.await.unwrap_err().to_string();
            assert!(error.contains(path), "{error}");
            assert_eq!(copying.files("To"), BTreeMap::new());
        }
    }

    /// A program can keep a file's size and time as they were, so the list alone does not show this.
    #[tokio::test]
    async fn a_world_file_with_other_bytes_than_were_read_is_an_error() {
        let copying = Copying::of(&[(LEVEL, "level")]).await;
        let root = copying.folder("From");
        let source = Source::folder(&root).await.unwrap();
        let (listed, _) = source.list(Part::Worlds).await.unwrap();
        let details = InstallPhaseDetails::Empty;
        let mut files = source
            .hash(&listed, &copying.reporter(), &details)
            .await
            .unwrap();
        files.get_mut(LEVEL).unwrap().sha1 =
            sha1_smol::Sha1::from("other").hexdigest();

        let placed = source.place_worlds(&copying.engine, TO, listed, files);
        let error = placed.await.unwrap_err();
        let error = format!("{error:#}");
        assert!(error.contains(LEVEL), "{error}");
        assert_eq!(copying.files("To"), BTreeMap::new());
    }

    #[tokio::test]
    async fn a_world_that_is_there_stays_and_is_never_taken_for_the_copy() {
        let copying = Copying::of(&[(LEVEL, "level")]).await;
        copying.write("To", LEVEL, "someone's");
        let source = copying.source().await;
        let error = copying.copy(&source).await.unwrap_err().to_string();
        assert!(error.contains("saves/Mine"), "{error}");
        assert_eq!(copying.files("To")[LEVEL], "someone's");
    }

    #[tokio::test]
    async fn a_retry_copies_what_the_source_has_now() {
        const SCRIPT: &str = "kubejs/dropped.js";
        let copying = Copying::of(&[
            (SCRIPT, "dropped"),
            ("mods/a-1.jar", "one"),
            ("mods/b.jar", "b"),
            ("mods/both.jar", "newer"),
            ("mods/both.jar.disabled", "old"),
            ("options.txt", "fov:0.5"),
        ])
        .await;
        let pool = &copying.engine.pool;
        let set_script = async |placed: Option<&Placed>| {
            pool.with_transaction(async |tx| {
                set_placed_file(&mut *tx, FROM, SCRIPT, placed).await
            })
            .await
            .unwrap();
        };
        let placed = Placed {
            sha1: sha1_smol::Sha1::from("dropped").hexdigest(),
            by: ContentSourceKind::ModrinthModpack,
            project_id: None,
            on: true,
        };
        set_script(Some(&placed)).await;
        let size_of_both = async || {
            let both = content_rows::tracked_file(pool, TO, "mods/both.jar");
            both.await.unwrap().unwrap().0.size
        };
        let source = copying.source().await;
        copying.copy_files(&source).await.unwrap();
        assert_eq!(size_of_both().await, 5, "the row is of the one that is on");
        assert_eq!(placed_files(pool, TO).await.unwrap().len(), 1);

        let mods = copying.folder("From").join("mods");
        fs::rename(mods.join("a-1.jar"), mods.join("a-2.jar")).unwrap();
        fs::rename(mods.join("b.jar"), mods.join("b.jar.disabled")).unwrap();
        copying.write("From", "mods/both.jar.disabled", "older one");
        copying.write("From", "options.txt", "fov:1.0");
        fs::remove_file(copying.folder("From").join(SCRIPT)).unwrap();
        set_script(None).await;
        copying.write("To", "mods/a-1.jar", "theirs");
        copying.copy_files(&source).await.unwrap();

        let (kept, files): (BTreeMap<_, _>, BTreeMap<_, _>) = copying
            .files("To")
            .into_iter()
            .partition(|(path, _)| path.starts_with(REPLACED_FILES));
        assert_eq!(files, copying.files("From"));
        let theirs = kept.iter().find(|(path, _)| path.ends_with("a-1.jar"));
        assert_eq!(theirs.unwrap().1, "theirs");
        assert_eq!(placed_files(pool, TO).await.unwrap(), BTreeMap::new());
        assert_eq!(size_of_both().await, 5, "only the one that is off changed");
        let rows = content_rows::tracked_files(pool, TO).await.unwrap();
        let paths: Vec<_> =
            rows.iter().map(|(row, _)| &*row.relative_path).collect();
        assert_eq!(paths, ["mods/a-2.jar", "mods/b.jar", "mods/both.jar"]);
    }

    #[tokio::test]
    async fn only_what_is_not_copied_yet_needs_room() {
        let copying = Copying::of(&[("a.txt", "four"), (LEVEL, "level")]).await;
        let source = copying.source().await;
        let (files, _) = source.list(Part::Files).await.unwrap();
        let (worlds, _) = source.list(Part::Worlds).await.unwrap();
        let parts = [files, worlds];
        let into = open_instance_folder(&copying.folder("To")).unwrap();
        assert_eq!(still_to_copy(&into, &parts), 9);
        copying.copy_files(&source).await.unwrap();
        assert_eq!(still_to_copy(&into, &parts), 5);
    }

    #[test]
    fn a_name_that_cannot_be_placed_is_refused_but_not_inside_a_world() {
        for (path, part, allowed) in [
            ("schematics/big?.nbt", Part::Files, false),
            ("config/a b.toml", Part::Files, true),
            ("saves/what?/level.dat", Part::Worlds, false),
            ("saves/Mine/data/what?.dat", Part::Worlds, true),
        ] {
            assert_eq!(is_allowed(path, part).is_ok(), allowed, "{path}");
        }
    }

    #[tokio::test]
    async fn another_launchers_mods_are_the_persons_own() {
        let copying = Copying::of(&[]).await;
        let launcher = tempfile::tempdir().unwrap();
        for path in ["mods/a.jar", "options.txt", LEVEL] {
            crate::state::tests::write(&launcher.path().join(path));
        }
        let source = Source::folder(launcher.path()).await.unwrap();
        copying.copy(&source).await.unwrap();

        let files = copying.files("To");
        let paths: Vec<_> = files.keys().map(String::as_str).collect();
        assert_eq!(paths, ["mods/a.jar", "options.txt", LEVEL]);
        let pool = &copying.engine.pool;
        let rows = content_rows::tracked_files(pool, TO).await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].0.source_kind, ContentSourceKind::Local);
    }
}
