//! Fills a new instance with the files of another one, or of another launcher's: all of them or none.
//! The folder they come from is only read. Whatever cannot be read whole is an error, so a copy never
//! misses a part of a world without anyone knowing.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt::Display;
use std::io::{self, ErrorKind};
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
use copal_files::{Folder, TX_FOLDER, held_elsewhere, is_held_elsewhere};
use tokio_util::sync::CancellationToken;

use super::new_worlds::{GATHERING, saved_world};
use super::ready::ReadyError;
use super::recovery::{name_on_disk, settle_files};
use crate::api::pack::sandboxed_install::{
    aside, instance_dir, instance_metadata,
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
        if let Some(source) = &self.instance {
            settle_files(state, &source.id).await?;
        }
        let (listed, links) = self.list(Part::Files).await?;
        // Also before the files: a world that cannot be copied ends this before anything is.
        let (worlds, _) = self.list(Part::Worlds).await?;
        self.check_room(state, to, [&listed, &worlds]).await?;

        let known = Known::of(state, self.instance.as_ref()).await?;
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
        let asked = files.keys().cloned().collect();
        let (placed, aside) = (known.placed, aside("copy"));
        state
            .content_files
            .apply_plan(to, asked, move |current| {
                Ok::<_, crate::Error>(Plan {
                    files: changes(current, &files),
                    worlds: Vec::new(),
                    rows: RowChanges {
                        tracked: tracked.clone(),
                        placed: placed.clone(),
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
        let root = self.root.clone();
        Ok(tokio::task::spawn_blocking(move || {
            list(&open_instance_folder(&root)?, part)
        })
        .await??)
    }

    async fn check_room(
        &self,
        state: &Engine,
        to: &str,
        parts: [&Listed; 2],
    ) -> crate::Result<()> {
        let folder = instance_dir(state, &instance_metadata(state, to).await?);
        let sizes = parts.into_iter().flat_map(BTreeMap::values);
        let needed =
            sizes.fold(0, |all: u64, file| all.saturating_add(file.size));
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
                if cancelled.is_cancelled() {
                    return Err(ErrorKind::Interrupted.into());
                }
                let sha1 = folder
                    .sha1(&path)
                    .map_err(|error| about(&path, &error))?
                    .ok_or_else(|| {
                        let why = "it is gone, or became a link";
                        unreadable(&path, ErrorKind::InvalidData, why)
                    })?;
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
        folder
            .metadata(&format!("{world}/{path}"))
            .is_ok_and(|found| found.is_file() && found.len() == file.size)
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
            Some(OnDisk::Other) | None => Some(FileChange::Add { path, file }),
        }
    };
    files.iter().filter_map(change).collect()
}
