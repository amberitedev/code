//! Changes an instance all at once: every file and every row, or nothing. The engine plans from what
//! the instance has now ([`Current`]) and what it should have. Every path is inside the instance's
//! folder, with `/` between its parts.

mod change;
mod current;
mod rows;
mod sources;

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::time::SystemTime;

use copal_library::Sha512;
use serde::{Deserialize, Serialize};
use shared::Side;

use crate::adapters::sqlite::content_rows::{
    EntrySides, SkippedFile, TrackedFile,
};
use crate::instances::EditInstance;
use crate::{ContentEntry, ContentSourceKind, InstanceFile};

pub(crate) use self::change::settle;
pub use self::rows::{placed_files, set_placed_file, set_placed_files};
pub use self::sources::Sources;

/// What an instance has, read without changing anything.
#[derive(Debug)]
pub struct Current {
    pub rows: Vec<(TrackedFile, EntrySides)>,
    /// By the path each file has while it is on.
    pub placed: BTreeMap<String, Placed>,
    /// By [`Current::key`].
    pub disk: BTreeMap<String, OnDisk>,
    /// The folders of the worlds that are there, by [`Current::key`].
    pub worlds: BTreeSet<String>,
    /// The paths that were read, each as it is while it is on, by [`Current::key`].
    pub looked_at: BTreeSet<String>,
    pub side: Side,
    pub level_name: String,
    /// The bytes of `server.properties`: an old one can be in Latin-1.
    pub properties: Option<Vec<u8>>,
    /// Whether the disk takes `Config/a.toml` and `config/a.toml` for one file.
    pub ignores_case: bool,
}

/// A row of the instance's content with where it came from, also when its file is missing.
#[derive(Debug)]
pub(crate) struct Listed {
    pub file: InstanceFile,
    pub entry: Option<ContentEntry>,
}

impl Listed {
    /// As a plan writes it.
    pub fn tracked(&self) -> (TrackedFile, EntrySides) {
        let (file, entry) = (&self.file, self.entry.as_ref());
        let tracked = TrackedFile {
            relative_path: file.relative_path.clone(),
            source_kind: entry
                .map_or(ContentSourceKind::Local, |entry| entry.source_kind),
            sha1: file.sha1.clone(),
            size: file.size,
            project_id: entry.and_then(|entry| entry.project_id.clone()),
            version_id: entry.and_then(|entry| entry.version_id.clone()),
        };
        let sides = entry.map_or_else(
            || EntrySides::default().as_on_disk(file.enabled),
            |entry| EntrySides {
                enabled: entry.enabled,
                server_requirement: entry.server_requirement,
                client_requirement: entry.client_requirement,
                unlocked: entry.sides_unlocked,
                server_override: entry.server_override,
            },
        );
        (tracked, sides)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OnDisk {
    File {
        sha1: String,
        size: u64,
        modified: Option<SystemTime>,
    },
    Folder,
    /// A link, or anything in a world, which is not read.
    Other,
}

/// The file a pack or a share last sent to a path, also when the same bytes were there already. Not
/// one the owner added themselves, which stays theirs when a pack has the same. A file on disk that
/// differs from it was edited.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Placed {
    pub sha1: String,
    pub by: ContentSourceKind,
    pub project_id: Option<String>,
    /// Whether it came turned on. Otherwise someone turned it on or off since.
    pub on: bool,
}

/// What changes. `F` is where a file comes from: what is wanted while it is planned, and [`Ready`]
/// once every file is on this PC.
#[derive(Debug)]
pub struct Plan<F = Ready> {
    pub files: Vec<FileChange<F>>,
    pub worlds: Vec<NewWorld<F>>,
    pub rows: RowChanges,
    /// The folder for the files that are [`Old::Aside`], one of its own for each change.
    pub aside: String,
}

impl<F> FileChange<F> {
    /// Where the file is once this is done, or was, when it goes.
    pub fn path(&self) -> &str {
        match self {
            Self::Add { path, .. }
            | Self::Replace { path, .. }
            | Self::Remove { path, .. }
            | Self::Switch { path, .. } => path,
        }
    }

    /// The file it writes, if it does.
    pub fn writes(&self) -> Option<&F> {
        match self {
            Self::Add { file, .. } | Self::Replace { file, .. } => Some(file),
            Self::Remove { .. } | Self::Switch { .. } => None,
        }
    }

    /// The file it takes away, and what happens to that.
    fn takes(&self) -> Option<(&str, Old)> {
        match self {
            Self::Replace {
                path,
                moved_from,
                old,
                ..
            } => Some((moved_from.as_ref().unwrap_or(path), *old)),
            Self::Remove { path, old } => Some((path, *old)),
            Self::Add { .. } | Self::Switch { .. } => None,
        }
    }
}

impl<F> Plan<F> {
    /// Every file it takes away. A list, as an iterator of these cannot cross an `await` in a spawned
    /// task.
    pub fn taken(&self) -> Vec<(&str, Old)> {
        self.files.iter().filter_map(FileChange::takes).collect()
    }

    /// Whether the friends an instance is shared with get something else once this is done.
    fn changes_what_is_shared(&self) -> bool {
        !self.files.is_empty()
            || !self.worlds.is_empty()
            || !self.rows.moved.is_empty()
            || !self.rows.tracked.is_empty()
            || self.rows.details.changes_what_is_shared()
    }

    /// Every file it writes.
    pub fn writes(&self) -> impl Iterator<Item = &F> {
        let worlds = self.worlds.iter().flat_map(|world| world.files.values());
        self.files
            .iter()
            .filter_map(FileChange::writes)
            .chain(worlds)
    }

    /// The same plan with each file turned into what `get` gives for its path in the instance and it.
    pub fn try_map<G, E>(
        self,
        mut get: impl FnMut(&str, F) -> Result<G, E>,
    ) -> Result<Plan<G>, E> {
        let files = self.files.into_iter().map(|change| {
            Ok(match change {
                FileChange::Add { path, file } => FileChange::Add {
                    file: get(&path, file)?,
                    path,
                },
                FileChange::Replace {
                    path,
                    file,
                    moved_from,
                    old,
                } => FileChange::Replace {
                    file: get(&path, file)?,
                    path,
                    moved_from,
                    old,
                },
                FileChange::Remove { path, old } => {
                    FileChange::Remove { path, old }
                }
                FileChange::Switch { path, on } => {
                    FileChange::Switch { path, on }
                }
            })
        });
        let files = files.collect::<Result<_, E>>()?;
        let worlds =
            self.worlds.into_iter().map(|NewWorld { folder, files }| {
                let files = files.into_iter().map(|(path, file)| {
                    let file = get(&format!("{folder}/{path}"), file)?;
                    Ok((path, file))
                });
                let files = files.collect::<Result<_, E>>()?;
                Ok(NewWorld { folder, files })
            });
        Ok(Plan {
            files,
            worlds: worlds.collect::<Result<_, E>>()?,
            rows: self.rows,
            aside: self.aside,
        })
    }
}

/// Paths are as on disk, so they end in `.disabled` while a file is off.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileChange<F = Ready> {
    Add {
        path: String,
        file: F,
    },
    Replace {
        path: String,
        file: F,
        /// Where the file it replaces is, when that has another name.
        moved_from: Option<String>,
        old: Old,
    },
    Remove {
        path: String,
        old: Old,
    },
    /// Turns the file that is at `path` on or off.
    Switch {
        path: String,
        on: bool,
    },
}

/// What happens to the file that was there.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Old {
    Gone,
    /// Kept in the folder of files this update replaced.
    Aside,
}

/// A whole world. Refused when its folder is there by the time it is placed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewWorld<F = Ready> {
    pub folder: String,
    /// By the path inside `folder`.
    pub files: BTreeMap<String, F>,
}

/// By the path each file has while it is on. `None` forgets the row.
#[derive(Debug, Default)]
pub struct RowChanges {
    /// From one path to another, before the rest: the row keeps its id, and so its lock.
    pub moved: BTreeMap<String, String>,
    pub tracked: BTreeMap<String, Option<(TrackedFile, EntrySides)>>,
    pub placed: BTreeMap<String, Option<Placed>>,
    /// The client-only files of a server's pack, in place of those it has. `None` leaves them.
    pub skipped: Option<Vec<(ContentSourceKind, SkippedFile)>>,
    /// The name, icon, link, versions and install stage.
    pub details: EditInstance,
}

/// A file that is on this PC.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ready {
    pub from: Bytes,
    pub sha1: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Bytes {
    Library(Sha512),
    /// An entry of a zip, by its decoded name.
    Archive {
        file: PathBuf,
        entry: String,
    },
    Text(Vec<u8>),
}
