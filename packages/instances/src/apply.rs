//! Changes an instance all at once: every file and every row, or nothing. The engine plans from what
//! the instance has now ([`Current`]) and what it should have. Every path is inside the instance's
//! folder, with `/` between its parts.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;

use copal_library::Sha512;
use shared::Side;

use crate::ContentSourceKind;
use crate::adapters::sqlite::content_rows::{
    EntrySides, SkippedFile, TrackedFile,
};
use crate::instances::EditInstance;

/// What an instance has, read without changing anything.
#[derive(Debug)]
pub struct Current {
    pub rows: Vec<(TrackedFile, EntrySides)>,
    /// By the path each file has while it is on.
    pub placed: BTreeMap<String, Placed>,
    pub disk: BTreeMap<String, OnDisk>,
    /// The folders of the worlds that are there.
    pub worlds: BTreeSet<String>,
    pub side: Side,
    pub level_name: String,
    /// The bytes of `server.properties`: an old one can be in Latin-1.
    pub properties: Option<Vec<u8>>,
    /// Whether the disk takes `Config/a.toml` and `config/a.toml` for one file.
    pub ignores_case: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OnDisk {
    File {
        sha1: String,
        size: u64,
    },
    /// A folder, a link, or what cannot be read.
    Other,
}

/// The file a pack or a share last sent to a path, also when the same bytes were there already. A
/// file on disk that differs from it was edited.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Placed {
    pub sha1: String,
    pub by: ContentSourceKind,
    pub project_id: Option<String>,
}

/// What changes. `F` is where a file comes from: what is wanted while it is planned, and [`Ready`]
/// once every file is on this PC.
#[derive(Debug)]
pub struct Plan<F = Ready> {
    pub files: Vec<FileChange<F>>,
    pub worlds: Vec<NewWorld<F>>,
    pub rows: RowChanges,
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
    pub skipped: Option<Vec<SkippedFile>>,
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
    Archive { file: PathBuf, entry: String },
    Text(Vec<u8>),
}
