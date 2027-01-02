use std::collections::{BTreeMap, BTreeSet};
use std::io::{self, ErrorKind, Read};

use copal_files::{Folder, fold_case, held_elsewhere};
use shared::Side;

use super::{Current, OnDisk, Placed};
use crate::adapters::sqlite::content_rows::{EntrySides, TrackedFile};
use crate::addon_files::server_addon_type;
use crate::paths::{folders_of, place_on_disk};
use crate::server_files::{self, PROPERTIES};
use crate::{ProjectType, paths};

/// The most of a `server.properties` that is read.
const MAX_PROPERTIES: u64 = 1024 * 1024;

/// What is at `path`, without its bytes: nothing when there is a file where it has a folder. An error
/// when that is a link.
pub(super) fn look(
    folder: &Folder,
    path: &str,
) -> io::Result<Option<cap_std::fs::Metadata>> {
    match folder.metadata(path) {
        Ok(found) => Ok(Some(found)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error)
            if error.kind() == ErrorKind::InvalidInput
                && folders_of(path).any(|above| {
                    folder.metadata(above).is_ok_and(|found| found.is_file())
                }) =>
        {
            Ok(None)
        }
        Err(error) => {
            Err(io::Error::new(error.kind(), format!("{path}: {error}")))
        }
    }
}

/// What is there, when its bytes are not read.
fn unread(found: &cap_std::fs::Metadata) -> OnDisk {
    if found.is_dir() {
        OnDisk::Folder
    } else {
        OnDisk::Other
    }
}

fn read_file(folder: &Folder, path: &str) -> io::Result<Option<OnDisk>> {
    // Before the bytes: whoever changes the file meanwhile is then noticed.
    let Some(found) = look(folder, path)? else {
        return Ok(None);
    };
    if !found.is_file() {
        return Ok(Some(unread(&found)));
    }
    let sha1 = folder
        .sha1(path)
        .map_err(|error| held_elsewhere(error, path))?;
    Ok(sha1.map(|sha1| OnDisk::File {
        sha1,
        size: found.len(),
        modified: found.modified().ok().map(|time| time.into_std()),
    }))
}

fn is_data_pack(path: &str) -> bool {
    server_addon_type(path) == Some(ProjectType::DataPack)
}

/// A file as a plan finds it, on or turned off.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Found<'a> {
    pub on: bool,
    pub sha1: &'a str,
    pub size: u64,
}

impl Current {
    /// Reads `folder` at the paths `asked`, and with `of_packs` also where a pack or a share placed
    /// something.
    pub(super) fn read(
        folder: &Folder,
        side: Side,
        rows: Vec<(TrackedFile, EntrySides)>,
        placed: BTreeMap<String, Placed>,
        asked: &BTreeSet<String>,
        of_packs: bool,
    ) -> io::Result<Self> {
        let mut current = Self {
            rows,
            placed,
            disk: BTreeMap::new(),
            worlds: BTreeSet::new(),
            looked_at: BTreeSet::new(),
            side,
            level_name: server_files::level_name(folder),
            properties: None,
            ignores_case: folder.case_insensitive()?,
        };
        let properties = match side {
            Side::Server => read_file(folder, PROPERTIES)?,
            Side::Client => None,
        };
        let is_file = matches!(properties, Some(OnDisk::File { .. }));
        if let Some(found) = properties {
            current.disk.insert(current.key(PROPERTIES), found);
        }
        if is_file && let Some(file) = folder.open_file(PROPERTIES)? {
            let mut text = Vec::new();
            file.take(MAX_PROPERTIES + 1).read_to_end(&mut text)?;
            if text.len() as u64 > MAX_PROPERTIES {
                return Err(io::Error::new(
                    ErrorKind::FileTooLarge,
                    format!("{PROPERTIES} is too large"),
                ));
            }
            current.properties = Some(text);
        }

        let mut paths = asked.clone();
        if of_packs {
            let rows = current.rows.iter().filter(|(row, _)| row.by_pack());
            let rows = rows.map(|(row, _)| &row.relative_path);
            paths.extend(current.placed.keys().chain(rows).cloned());
        }
        current.looked_at = paths
            .iter()
            .map(|path| current.key(&place_on_disk(path, true)))
            .collect();
        let level_name = current.level_name.clone();
        let folders: BTreeSet<&str> = paths
            .iter()
            .flat_map(|path| folders_of(path))
            .chain([&*level_name])
            .collect();
        // Sorted, so a world comes before the folders in it.
        for path in folders {
            let found = match look(folder, path) {
                Ok(None) => continue,
                // Behind a link, where nothing is looked at or changed.
                Err(error) if error.kind() == ErrorKind::InvalidInput => {
                    OnDisk::Other
                }
                found => found?.as_ref().map_or(OnDisk::Other, unread),
            };
            let key = current.key(path);
            let is_world = current.world_of(path).is_none()
                && match side {
                    Side::Client => current.is_save(path),
                    Side::Server => {
                        server_files::is_in_level(path, &level_name)
                            || folder.exists(&format!("{path}/level.dat"))
                    }
                };
            if is_world {
                current.worlds.insert(key.clone());
            }
            current.disk.insert(key, found);
        }
        for path in &paths {
            // A world can be many gigabytes, and no plan compares its files.
            let is_compared = current.world_of(path).is_none()
                || (side == Side::Server && is_data_pack(path));
            // Of a path in a world that is there, only that matters.
            let is_asked =
                asked.contains(path) && current.world_of(path).is_none();
            // One path, when it is not an addon.
            for path in
                BTreeSet::from([path.clone(), place_on_disk(path, false)])
            {
                let found = if is_compared {
                    read_file(folder, &path)
                } else {
                    look(folder, &path)
                        .map(|found| found.map(|_| OnDisk::Other))
                };
                let found = match found {
                    // One placed before, behind a link that someone made since.
                    Err(error)
                        if error.kind() == ErrorKind::InvalidInput
                            && !is_asked =>
                    {
                        Some(OnDisk::Other)
                    }
                    found => found?,
                };
                if let Some(found) = found {
                    current.disk.insert(current.key(&path), found);
                }
            }
        }
        Ok(current)
    }

    /// `path` as the disk compares it.
    pub fn key(&self, path: &str) -> String {
        if self.ignores_case {
            fold_case(path)
        } else {
            path.to_owned()
        }
    }

    /// Whether anything is at `path`, one of those that were read.
    pub fn is_there(&self, path: &str) -> bool {
        self.disk.contains_key(&self.key(path))
    }

    /// The file at `path`, or turned off beside it.
    pub fn file(&self, path: &str) -> Option<Found<'_>> {
        [true, false].into_iter().find_map(|on| {
            let path = self.key(&place_on_disk(path, on));
            match self.disk.get(&path)? {
                OnDisk::File { sha1, size, .. } => Some(Found {
                    on,
                    sha1,
                    size: *size,
                }),
                OnDisk::Folder | OnDisk::Other => None,
            }
        })
    }

    /// Whether `folder` is directly in `saves`, where each folder is a player's world.
    pub fn is_save(&self, folder: &str) -> bool {
        folder.split_once('/').is_some_and(|(saves, world)| {
            self.key(saves) == self.key("saves") && !world.contains('/')
        })
    }

    /// The world that is there and has `path` in it. A player's worlds are the folders in `saves`. A
    /// server's are the one it runs, with its nether and end, and every folder with a `level.dat`.
    pub fn world_of<'a>(&self, path: &'a str) -> Option<&'a str> {
        folders_of(path).find(|folder| self.worlds.contains(&self.key(folder)))
    }

    /// Whether an install may change the file at `path`: not one in a world that is there, but for a
    /// server's data packs, which are addons. Of a path that was not read, nobody knows.
    pub fn may_change(&self, path: &str) -> bool {
        let on = self.key(&place_on_disk(path, true));
        let is_addon = self.side == Side::Server
            && is_data_pack(path)
            && paths::is_content_path(path);
        self.looked_at.contains(&on)
            && (is_addon || self.world_of(path).is_none())
    }
}
