//! One transaction on disk. Everything in it is in `.copal-tx/<id>`: a slot for each item of the
//! plan, and the journal, whose name says how far the transaction got.
//!
//! | Journal     | The folder                                        | After a crash       |
//! | ----------- | ------------------------------------------------- | ------------------- |
//! | none        | as it was; new files may be in their slots        | drop the slots      |
//! | `taking`    | what was there moves into its slot                | go back             |
//! | `placing`   | what is new moves out of its slot                 | go back             |
//! | `placed`    | all new                                           | ask, or go back     |
//! | `committed` | all new                                           | drop the slots      |
//!
//! Within a phase a slot that is empty or full says whether its item moved, so going back can stop
//! anywhere and start over. Each phase is on disk before the next one starts, and so is a move into
//! or out of a folder before one of the folder itself, or the other way around: a power cut may keep
//! any of the moves nobody waited for, and lose the rest.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io::{self, Read},
    path::Path,
    sync::Arc,
};

use rsfx::{PlatformError, SystemErrorTag};

use super::{
    HOME, TxError, TxId,
    disk::{Contents, Disk, Lock, There, Touched, patient},
    plan::{Item, Origin, Plan, Spot, depth},
};
use crate::{Folder, clean};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Phase {
    Planning,
    Taking,
    Placing,
    Placed,
    Committed,
    /// It went back, or its end failed and is left for the next transaction.
    Ended,
}

impl Phase {
    const ON_DISK: [Self; 4] =
        [Self::Taking, Self::Placing, Self::Placed, Self::Committed];

    fn journal(self) -> &'static str {
        match self {
            Self::Taking => "taking",
            Self::Placing => "placing",
            Self::Placed => "placed",
            Self::Committed => "committed",
            Self::Planning | Self::Ended => {
                unreachable!("only a phase on disk has a journal")
            }
        }
    }
}

pub(super) struct Open {
    pub disk: Arc<Disk>,
    pub id: TxId,
    pub phase: Phase,
    pub plan: Plan,
    /// Held until this is dropped.
    _lock: Arc<Lock>,
}

fn io_error(
    method: &'static str,
    path: &str,
) -> impl FnOnce(io::Error) -> TxError {
    move |error| {
        TxError::Platform(
            PlatformError::from_io("TxFileSystem", method, error)
                .with_path(path),
        )
    }
}

pub(super) fn bad_argument(
    method: &'static str,
    description: impl Into<String>,
) -> TxError {
    TxError::Platform(PlatformError::bad_argument(
        "TxFileSystem",
        method,
        description,
    ))
}

fn failed(
    tag: SystemErrorTag,
    method: &'static str,
    path: &str,
    description: &str,
) -> TxError {
    TxError::Platform(
        PlatformError::system_error(tag, "TxFileSystem", method, description)
            .with_path(path),
    )
}

fn parent(path: &str) -> Option<&str> {
    path.rsplit_once('/').map(|(parent, _)| parent)
}

impl Open {
    /// Nothing is on disk yet: see [`Self::start`].
    pub fn new(disk: Arc<Disk>, lock: Arc<Lock>, id: TxId) -> Self {
        Self {
            phase: Phase::Planning,
            plan: Plan::new(disk.case_insensitive()),
            disk,
            id,
            _lock: lock,
        }
    }

    pub fn start(&self) -> Result<(), TxError> {
        self.disk
            .create_dir_all(&self.home())
            .map_err(io_error("withTransaction", &self.home()))
    }

    fn home(&self) -> String {
        format!("{HOME}/{}", self.id)
    }

    fn slot(&self, slot: usize) -> String {
        format!("{HOME}/{}/{slot}", self.id)
    }

    fn journal(&self, phase: Phase) -> String {
        format!("{HOME}/{}/{}", self.id, phase.journal())
    }

    /// What `path` names, checked: a path in the folder that is not the transactions' own.
    fn path(
        &self,
        method: &'static str,
        path: &str,
    ) -> Result<String, TxError> {
        if self.phase != Phase::Planning {
            return Err(bad_argument(
                method,
                "the changes are applied already, so no more can be added",
            ));
        }
        let path = clean(path)
            .map_err(|error| bad_argument(method, error.to_string()))?;
        if self.plan.within(&path, HOME) {
            return Err(bad_argument(method, format!("{path} is reserved")));
        }
        Ok(path)
    }

    /// What is at `path` as the changes so far leave it. For something of the transaction's own it
    /// is what the plan says; the disk is not asked.
    fn found(
        &self,
        method: &'static str,
        path: &str,
    ) -> Result<(There, Spot), TxError> {
        let spot = self.plan.find(path);
        let on_disk = match &spot {
            Spot::Nothing => return Ok((There::Nothing, spot)),
            Spot::InFilled => {
                return Err(bad_argument(
                    method,
                    format!("{path} is in a folder that was written whole"),
                ));
            }
            Spot::Disk(on_disk) => on_disk,
            Spot::Item(index) => match &self.plan.items()[*index].origin {
                Origin::Staged { .. } => {
                    let written = There::File {
                        size: 0,
                        modified: None,
                    };
                    return Ok((written, spot));
                }
                Origin::Directory | Origin::Filled { .. } => {
                    return Ok((There::Directory, spot));
                }
                Origin::Disk { path, .. } => path,
            },
        };
        let there = self.disk.look(on_disk).map_err(io_error(method, path))?;
        if there == There::Blocked {
            return Err(failed(
                SystemErrorTag::BadResource,
                method,
                path,
                "a folder above it is a link or a file",
            ));
        }
        Ok((there, spot))
    }

    /// Plan one change, or none of it when it fails: the caller may go on without it.
    fn change<E>(
        &mut self,
        change: impl FnOnce(&mut Self) -> Result<(), E>,
    ) -> Result<(), E> {
        let planned = self.plan.items().len();
        let result = change(self);
        if result.is_err() {
            self.plan.truncate(planned);
        }
        result
    }

    /// Plan `path` as a folder, and those above it that are missing.
    fn make_dirs(
        &mut self,
        method: &'static str,
        path: &str,
    ) -> Result<(), TxError> {
        if let Some(parent) = parent(path) {
            self.make_dirs(method, parent)?;
        }
        match self.found(method, path)?.0 {
            There::Directory => Ok(()),
            There::Nothing => {
                let slot = self.plan.new_slot();
                self.disk
                    .create_dir(&self.slot(slot))
                    .map_err(io_error(method, path))?;
                self.plan.add(Item {
                    slot,
                    origin: Origin::Directory,
                    place: Some(path.to_owned()),
                });
                Ok(())
            }
            There::File { .. } | There::Other | There::Blocked => Err(failed(
                SystemErrorTag::BadResource,
                method,
                path,
                "it is not a folder",
            )),
        }
    }

    pub fn make_directory(&mut self, path: &str) -> Result<(), TxError> {
        const METHOD: &str = "makeDirectory";
        let path = self.path(METHOD, path)?;
        self.change(|open| open.make_dirs(METHOD, &path))
    }

    pub fn write_directory<E: From<TxError>>(
        &mut self,
        path: &str,
        fill: impl FnOnce(&Folder) -> Result<(), E>,
    ) -> Result<(), E> {
        const METHOD: &str = "writeDirectory";
        let path = self.path(METHOD, path)?;
        self.change(|open| {
            if let Some(parent) = parent(&path) {
                open.make_dirs(METHOD, parent)?;
            }
            if open.found(METHOD, &path)?.0 != There::Nothing {
                return Err(taken(METHOD, &path).into());
            }
            let slot = open.plan.new_slot();
            let at = open.slot(slot);
            open.disk.create_dir(&at).map_err(io_error(METHOD, &path))?;
            // Closed again before the folder moves.
            fill(
                &open
                    .disk
                    .folder
                    .folder(&at)
                    .map_err(io_error(METHOD, &path))?,
            )?;
            let listing =
                open.disk.listing(&at).map_err(io_error(METHOD, &path))?;
            open.plan.add(Item {
                slot,
                origin: Origin::Filled { listing },
                place: Some(path.clone()),
            });
            Ok(())
        })
    }

    pub fn write_file(
        &mut self,
        path: &str,
        reader: &mut impl Read,
    ) -> Result<(), TxError> {
        const METHOD: &str = "writeFile";
        let path = self.path(METHOD, path)?;
        self.change(|open| {
            if let Some(parent) = parent(&path) {
                open.make_dirs(METHOD, parent)?;
            }
            let (there, spot) = open.found(METHOD, &path)?;
            if there == There::Directory {
                return Err(failed(
                    SystemErrorTag::BadResource,
                    METHOD,
                    &path,
                    "it is a folder",
                ));
            }
            let slot = open.plan.new_slot();
            let sha256 = open
                .disk
                .write(&open.slot(slot), reader, None)
                .map_err(io_error(METHOD, &path))?;
            if there != There::Nothing {
                open.plan.remove(&path, spot, there, HashMap::new());
            }
            open.plan.add(Item {
                slot,
                origin: Origin::Staged { sha256 },
                place: Some(path.clone()),
            });
            Ok(())
        })
    }

    pub fn renew(&mut self, path: &str) -> Result<(), TxError> {
        const METHOD: &str = "renew";
        let path = self.path(METHOD, path)?;
        self.change(|open| {
            let (there, spot) = open.found(METHOD, &path)?;
            let on_disk = match &spot {
                Spot::Disk(on_disk) => Some(on_disk.clone()),
                Spot::Item(index) => match &open.plan.items()[*index].origin {
                    Origin::Disk { path, .. } => Some(path.clone()),
                    _ => None,
                },
                Spot::Nothing | Spot::InFilled => None,
            };
            match (there, on_disk) {
                (There::Nothing, _) => Err(missing(METHOD, &path)),
                (There::File { size, modified }, Some(on_disk)) => {
                    let there = There::File { size, modified };
                    open.renew_file(METHOD, &path, &on_disk, spot, there)
                }
                (There::Directory, Some(on_disk))
                    if !open.plan.has_inside(&path) =>
                {
                    open.renew_folder(METHOD, &path, &on_disk, spot)
                }
                (There::File { .. } | There::Directory, _) => {
                    Err(bad_argument(
                        METHOD,
                        format!(
                            "{path} was changed by this transaction before"
                        ),
                    ))
                }
                (There::Other | There::Blocked, _) => Err(failed(
                    SystemErrorTag::BadResource,
                    METHOD,
                    &path,
                    "it is a link, or something no one can read whole",
                )),
            }
        })
    }

    fn renew_file(
        &mut self,
        method: &'static str,
        path: &str,
        on_disk: &str,
        spot: Spot,
        there: There,
    ) -> Result<(), TxError> {
        let slot = self.plan.new_slot();
        let copy = self.slot(slot);
        let mut original =
            patient(on_disk, || self.disk.folder.open_file(on_disk))
                .map_err(io_error(method, path))?
                .ok_or_else(|| missing(method, path))?
                .into_std();
        let like = original.metadata().map_err(io_error(method, path))?;
        let sha256 = self
            .disk
            .write(&copy, &mut original, Some(&like))
            .map_err(io_error(method, path))?;
        drop(original);
        // Whoever changes the original from here on is noticed when it is taken.
        if !self
            .disk
            .is_file(&copy, &sha256)
            .map_err(io_error(method, path))?
        {
            return Err(failed(
                SystemErrorTag::InvalidData,
                method,
                path,
                "its copy is not the same",
            ));
        }
        self.plan.remove(path, spot, there, HashMap::new());
        self.plan.add(Item {
            slot,
            origin: Origin::Staged { sha256 },
            place: Some(path.to_owned()),
        });
        Ok(())
    }

    /// Everything in it moves into a new one, so nothing is copied.
    fn renew_folder(
        &mut self,
        method: &'static str,
        path: &str,
        on_disk: &str,
        spot: Spot,
    ) -> Result<(), TxError> {
        let names = self
            .disk
            .folder
            .open_dir(Some(on_disk))
            .and_then(|dir| {
                dir.entries()?
                    .map(|entry| {
                        entry?.file_name().into_string().map_err(|name| {
                            io::Error::other(format!(
                                "{} is not a name in Unicode",
                                name.display()
                            ))
                        })
                    })
                    .collect::<io::Result<Vec<_>>>()
            })
            .map_err(io_error(method, path))?;
        // Only in the plan: nothing gets this name on disk.
        let old = format!("{path}.{}", self.id);
        let renewed = self.change(|open| {
            open.rename(path, &old)?;
            open.make_dirs(method, path)?;
            for name in &names {
                open.rename(
                    &format!("{old}/{name}"),
                    &format!("{path}/{name}"),
                )?;
            }
            let (there, spot) = open.found(method, &old)?;
            let insides = open
                .insides(&old, &spot, &there)
                .map_err(io_error(method, path))?;
            let moved: HashSet<_> = names.iter().map(Path::new).collect();
            // Someone put it there after the names were listed, so it would go with the old folder.
            let missed = insides
                .get(on_disk)
                .into_iter()
                .flat_map(Contents::keys)
                .find(|inner| {
                    inner.components().count() == 1
                        && !moved.contains(inner.as_path())
                });
            if let Some(missed) = missed {
                return Err(TxError::Conflict {
                    path: format!("{path}/{}", missed.display()),
                    undone: true,
                });
            }
            open.plan.remove(&old, spot, there, insides);
            Ok(())
        });
        // Its own item is from an earlier change, so it is still there under the other name.
        if renewed.is_err() && matches!(spot, Spot::Item(_)) {
            self.plan.rename(&old, spot, There::Directory, path);
        }
        renewed
    }

    pub fn remove(&mut self, path: &str) -> Result<(), TxError> {
        const METHOD: &str = "remove";
        let path = self.path(METHOD, path)?;
        let (there, spot) = self.found(METHOD, &path)?;
        if there == There::Nothing {
            return Err(missing(METHOD, &path));
        }
        let insides = self
            .insides(&path, &spot, &there)
            .map_err(io_error(METHOD, &path))?;
        self.plan.remove(&path, spot, there, insides);
        Ok(())
    }

    /// What is in each folder that goes for good when `path` does, by where it was.
    fn insides(
        &self,
        path: &str,
        spot: &Spot,
        there: &There,
    ) -> io::Result<HashMap<String, Contents>> {
        let itself = match spot {
            Spot::Disk(on_disk) if *there == There::Directory => Some(on_disk),
            _ => None,
        };
        self.plan
            .inside(path)
            .into_iter()
            .filter_map(|index| match &self.plan.items()[index].origin {
                Origin::Disk {
                    path: from,
                    was: There::Directory,
                    ..
                } => Some(from),
                _ => None,
            })
            .chain(itself)
            .map(|from| Ok((from.clone(), self.disk.contents(from)?)))
            .collect()
    }

    pub fn rename(&mut self, from: &str, to: &str) -> Result<(), TxError> {
        const METHOD: &str = "rename";
        let from = self.path(METHOD, from)?;
        let to = self.path(METHOD, to)?;
        self.change(|open| {
            let (there, spot) = open.found(METHOD, &from)?;
            if there == There::Nothing {
                return Err(missing(METHOD, &from));
            }
            // Only the case changes, on a disk where both names are one file.
            let same =
                open.plan.within(&to, &from) && open.plan.within(&from, &to);
            if !same {
                if open.plan.within(&to, &from) {
                    return Err(bad_argument(
                        METHOD,
                        format!("{from} cannot move into itself"),
                    ));
                }
                if let Some(parent) = parent(&to) {
                    open.make_dirs(METHOD, parent)?;
                }
                if open.found(METHOD, &to)?.0 != There::Nothing {
                    return Err(taken(METHOD, &to));
                }
            }
            open.plan.rename(&from, spot, there, &to);
            Ok(())
        })
    }
}

fn taken(method: &'static str, path: &str) -> TxError {
    failed(
        SystemErrorTag::AlreadyExists,
        method,
        path,
        "something is there already",
    )
}

fn missing(method: &'static str, path: &str) -> TxError {
    failed(SystemErrorTag::NotFound, method, path, "nothing is there")
}

/// Changing the folder. Every step can be cut short and done again from what is on disk.
impl Open {
    /// Put every change in place, or none.
    /// `id_given` is whether the host gets the id.
    pub fn apply(&mut self, id_given: bool) -> Result<(), TxError> {
        const METHOD: &str = "apply";
        // Nothing moves while another program would stop a later file from moving.
        for (_, path) in self.plan.takes() {
            self.disk
                .check_movable(path)
                .map_err(io_error(METHOD, path))?;
        }
        self.plan.id_given = id_given;
        let journal = serde_json::to_vec(&self.plan)
            .map_err(|error| bad_argument(METHOD, error.to_string()))?;
        let part = format!("{}/journal", self.home());
        let mut touched = Touched::default();
        self.disk
            .write(&part, &mut journal.as_slice(), None)
            .and_then(|_| {
                let taking = self.journal(Phase::Taking);
                self.disk.rename(&part, &taking, &mut touched)
            })
            .map_err(io_error(METHOD, &self.home()))?;
        self.phase = Phase::Taking;
        self.move_all(touched).or_else(|error| {
            // A conflict or a second failure says more about how the folder is left.
            self.go_back().map_err(TxError::unfinished)?;
            Err(error)
        })
    }

    fn move_all(&mut self, journal: Touched) -> Result<(), TxError> {
        const METHOD: &str = "apply";
        self.disk
            .sync(journal)
            .map_err(io_error(METHOD, &self.home()))?;
        let mut touched = Touched::default();
        for (item, path) in self.plan.takes() {
            self.disk
                .rename(path, &self.slot(item.slot), &mut touched)
                .map_err(io_error(METHOD, path))?;
            if let Some(path) =
                self.edited(item).map_err(io_error(METHOD, path))?
            {
                return Err(TxError::Conflict { path, undone: true });
            }
        }
        self.enter(Phase::Placing, touched)
            .map_err(io_error(METHOD, &self.home()))?;

        let mut touched = Touched::default();
        let mut level = None;
        for (slot, path, _) in self.plan.places() {
            self.sync_level(&mut level, path, &mut touched)
                .map_err(io_error(METHOD, path))?;
            self.disk
                .rename(&self.slot(slot), path, &mut touched)
                .map_err(|error| match error.kind() {
                    // Not there when it was planned.
                    io::ErrorKind::AlreadyExists => TxError::Conflict {
                        path: path.to_owned(),
                        undone: true,
                    },
                    _ => io_error(METHOD, path)(error),
                })?;
        }
        self.enter(Phase::Placed, touched)
            .map_err(io_error(METHOD, &self.home()))
    }

    /// What someone changed since it was planned, of an item in its slot that goes for good.
    fn edited(&self, item: &Item) -> io::Result<Option<String>> {
        let (Origin::Disk { path, was, inside }, None) =
            (&item.origin, &item.place)
        else {
            return Ok(None);
        };
        let slot = self.slot(item.slot);
        if self.disk.look(&slot)? != *was {
            return Ok(Some(path.clone()));
        }
        let Some(before) = inside else {
            return Ok(None);
        };
        let named = |inner: &Path| {
            let inner = inner.to_string_lossy().replace('\\', "/");
            format!("{path}/{inner}")
        };
        // What this transaction took out before is not here. If something is, it is someone else's.
        let before: BTreeMap<_, _> = before
            .iter()
            .filter(|(inner, _)| {
                !self.plan.is_taken(&named(inner), depth(path))
            })
            .collect();
        let now = self.disk.contents(&slot)?;
        Ok(before
            .keys()
            .copied()
            .chain(now.keys())
            .find(|inner| before.get(inner).copied() != now.get(*inner))
            .map(|inner| named(inner)))
    }

    /// Before a move at another depth than the last one's, wait for those so far.
    fn sync_level(
        &self,
        level: &mut Option<usize>,
        path: &str,
        touched: &mut Touched,
    ) -> io::Result<()> {
        let depth = depth(path);
        if level.replace(depth).is_some_and(|last| last != depth) {
            self.disk.sync(std::mem::take(touched))?;
        }
        Ok(())
    }

    /// Start `phase`, with every rename of the last one on disk first.
    fn enter(&mut self, phase: Phase, touched: Touched) -> io::Result<()> {
        self.disk.sync(touched)?;
        let mut touched = Touched::default();
        self.disk.rename(
            &self.journal(self.phase),
            &self.journal(phase),
            &mut touched,
        )?;
        self.phase = phase;
        self.disk.sync(touched)
    }

    /// Keep the changes, also after a crash, and drop the old files. Only once all is placed.
    pub fn commit(&mut self) -> Result<(), TxError> {
        let committed = if self.phase == Phase::Committed {
            // The journal says so, but a crash may have come before it was on disk.
            self.disk.sync_dir(&self.home())
        } else {
            self.enter(Phase::Committed, Touched::default())
                .or_else(|error| {
                    // It may or may not survive a crash, so it is undone and the caller goes back.
                    if self.phase == Phase::Committed {
                        self.enter(Phase::Placed, Touched::default())?;
                    }
                    Err(error)
                })
        };
        committed.map_err(io_error("commit", &self.home()))?;
        self.discard();
        Ok(())
    }

    /// Put the folder back as it was. A file someone changed after us stays, and the old one is kept
    /// beside it.
    pub fn go_back(&mut self) -> Result<(), TxError> {
        let mut conflict = None;
        if self.phase == Phase::Placed {
            self.enter(Phase::Placing, Touched::default())
                .map_err(io_error("goBack", &self.home()))?;
        }
        if self.phase == Phase::Placing {
            let mut touched = Touched::default();
            let mut level = None;
            for (slot, path, origin) in self.plan.places().into_iter().rev() {
                if !self
                    .sync_level(&mut level, path, &mut touched)
                    .and_then(|()| {
                        self.take_back(
                            &self.slot(slot),
                            path,
                            origin,
                            &mut touched,
                        )
                    })
                    .map_err(io_error("goBack", path))?
                {
                    tracing::warn!("{path} was changed by someone else");
                    conflict.get_or_insert_with(|| path.to_owned());
                }
            }
            // From the next phase on, nothing looks at these places again.
            if let Some(path) = &conflict {
                self.note_conflict(path)
                    .map_err(io_error("goBack", &self.home()))?;
            }
            self.enter(Phase::Taking, touched)
                .map_err(io_error("goBack", &self.home()))?;
        }
        if self.phase == Phase::Taking {
            // Of an earlier try that was cut short, perhaps before the path was in it.
            let noted = self
                .noted_conflict()
                .map_err(io_error("goBack", &self.home()))?;
            conflict = conflict.or(noted);
            let mut touched = Touched::default();
            for (item, path) in self.plan.takes().into_iter().rev() {
                if !self
                    .put_back(&self.slot(item.slot), path, &mut touched)
                    .map_err(io_error("goBack", path))?
                {
                    conflict.get_or_insert_with(|| path.to_owned());
                }
            }
            if let (Some(path), Some(noted)) =
                (&conflict, &self.disk.on_conflict)
            {
                noted(path).map_err(io_error("goBack", path))?;
            }
            // The journal goes before the slots: without it, nothing reads them.
            self.disk
                .sync(touched)
                .and_then(|()| self.disk.remove(&self.journal(Phase::Taking)))
                .and_then(|()| self.disk.sync_dir(&self.home()))
                .map_err(io_error("goBack", &self.home()))?;
        }
        self.phase = Phase::Ended;
        self.discard();
        conflict.map_or(Ok(()), |path| {
            Err(TxError::Conflict {
                path,
                undone: false,
            })
        })
    }

    /// Move what is placed at `path` back into its slot. `false` when it is no longer ours.
    fn take_back(
        &self,
        slot: &str,
        path: &str,
        origin: &Origin,
        touched: &mut Touched,
    ) -> io::Result<bool> {
        // Whatever stays where it is has to be on disk before its slot goes.
        self.moved_before(slot, path, touched)?;
        if self.disk.look(slot)? == There::Nothing {
            let ours = match (self.disk.look(path)?, origin) {
                // Someone took our file or folder away, and there is nothing of theirs to keep.
                (
                    There::Nothing,
                    Origin::Staged { .. }
                    | Origin::Directory
                    | Origin::Filled { .. },
                ) => {
                    return Ok(true);
                }
                (There::Directory, Origin::Directory) => {
                    // What someone put in it since stays, and so does the folder. Or they removed it.
                    return match self.disk.remove_empty_dir(path, touched) {
                        Err(error)
                            if matches!(
                                error.kind(),
                                io::ErrorKind::DirectoryNotEmpty
                                    | io::ErrorKind::NotFound
                            ) =>
                        {
                            Ok(true)
                        }
                        result => result.map(|()| true),
                    };
                }
                (There::Nothing | There::Blocked, Origin::Disk { .. })
                | (_, Origin::Directory) => false,
                (_, Origin::Disk { .. }) => true,
                (_, Origin::Staged { sha256 }) => {
                    self.disk.is_file(path, sha256)?
                }
                (_, Origin::Filled { listing }) => {
                    self.disk.is_listed(path, listing)?
                }
            };
            if !ours {
                return Ok(false);
            }
            self.disk.rename(path, slot, touched)?;
        }
        // What is in the slot goes for good. An edit may have come just before the move, or a power
        // cut undid the move after someone used what was there.
        match origin {
            Origin::Staged { sha256 }
                if !self.disk.is_file(slot, sha256)? =>
            {
                self.put_back(slot, path, touched)?;
                Ok(false)
            }
            Origin::Directory if !self.disk.contents(slot)?.is_empty() => {
                self.put_back(slot, path, touched)
            }
            Origin::Filled { listing }
                if !self.disk.is_listed(slot, listing)? =>
            {
                self.put_back(slot, path, touched)?;
                Ok(false)
            }
            _ => Ok(true),
        }
    }

    /// Write down that `path` could not be undone, for when the rest of going back is cut short.
    fn note_conflict(&self, path: &str) -> io::Result<()> {
        let note = format!("{}/conflict", self.home());
        match self.disk.write(&note, &mut path.as_bytes(), None) {
            Err(error) if error.kind() != io::ErrorKind::AlreadyExists => {
                Err(error)
            }
            _ => self.disk.sync_dir(&self.home()),
        }
    }

    fn noted_conflict(&self) -> io::Result<Option<String>> {
        let note = format!("{}/conflict", self.home());
        let Some(file) = self.disk.folder.open_file(&note)? else {
            return Ok(None);
        };
        let mut path = Vec::new();
        file.take(4096).read_to_end(&mut path)?;
        // It may be cut off.
        Ok(Some(String::from_utf8_lossy(&path).into_owned()))
    }

    /// Have the next sync cover a move between `slot` and `path` that may be made already but not
    /// be on disk, as when the process that made it died.
    fn moved_before(
        &self,
        slot: &str,
        path: &str,
        touched: &mut Touched,
    ) -> io::Result<()> {
        self.disk.touch(path, touched)?;
        self.disk.touch(slot, touched)?;
        // `keep` may have moved it to the top of the folder.
        self.disk.touch(HOME, touched)
    }

    /// Move what was at `path` from its slot back there. `false` when something else is there now:
    /// then it is kept beside it.
    fn put_back(
        &self,
        slot: &str,
        path: &str,
        touched: &mut Touched,
    ) -> io::Result<bool> {
        if self.disk.look(slot)? == There::Nothing {
            self.moved_before(slot, path, touched)?;
            return Ok(true);
        }
        let back = parent(path)
            .map_or(Ok(()), |parent| self.disk.create_dir_all(parent))
            .and_then(|()| self.disk.rename(slot, path, touched));
        match back {
            Ok(()) => Ok(true),
            Err(error) if is_taken(&error) => {
                // Once it moved, its slot is empty as if it went back.
                self.note_conflict(path)?;
                self.keep(slot, path, touched)?;
                Ok(false)
            }
            Err(error) => Err(error),
        }
    }

    /// Move an old file whose place is taken to `<path>.old`, or to the top of the folder when it
    /// cannot be beside its place.
    fn keep(
        &self,
        slot: &str,
        path: &str,
        touched: &mut Touched,
    ) -> io::Result<()> {
        let name = path.rsplit('/').next().unwrap_or(path);
        // A name near the length limit has no room for the ending.
        let short: String = name.chars().take(60).collect();
        for beside in [path, &short] {
            for number in 0..100 {
                let kept = if number == 0 {
                    format!("{beside}.old")
                } else {
                    format!("{beside}.old{number}")
                };
                match self.disk.rename(slot, &kept, touched) {
                    Ok(()) => {
                        tracing::warn!("the old {path} is kept as {kept}");
                        return Ok(());
                    }
                    Err(error)
                        if error.kind() == io::ErrorKind::AlreadyExists => {}
                    Err(error) if beside == path && short != path => {
                        tracing::debug!("{kept} cannot be used: {error}");
                        break;
                    }
                    Err(error) => return Err(error),
                }
            }
        }
        Err(io::Error::other(format!(
            "no free name to keep {path} under"
        )))
    }

    /// Drop the slots. What cannot go now goes with a later transaction.
    pub fn discard(&self) {
        if let Err(error) = self.disk.remove(&self.home()) {
            tracing::debug!("{} is not removed yet: {error}", self.home());
        }
    }
}

/// Whether something else is where a file has to go: at its path, or as a folder above it.
fn is_taken(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::AlreadyExists
            | io::ErrorKind::InvalidInput
            | io::ErrorKind::NotADirectory
    )
}

impl Open {
    /// The transactions that did not end. Only while the lock is held, so none of them runs.
    pub fn left(
        disk: &Arc<Disk>,
        lock: &Arc<Lock>,
    ) -> Result<Vec<Self>, TxError> {
        const METHOD: &str = "make";
        let names = patient(HOME, || {
            disk.folder
                .open_dir(Some(HOME))?
                .entries()?
                .map(|entry| Ok(entry?.file_name()))
                .collect::<io::Result<Vec<_>>>()
        })
        .map_err(io_error(METHOD, HOME))?;
        names
            .iter()
            .filter_map(|name| name.to_str()?.parse().ok())
            .map(|id| Self::read(disk, lock, id))
            .collect()
    }

    /// See [`TxFileSystem::is_half_done`](super::TxFileSystem::is_half_done).
    pub fn is_half_done(folder: &Folder) -> io::Result<bool> {
        if !folder.exists(HOME) {
            return Ok(false);
        }
        let journals = [Phase::Taking, Phase::Placing, Phase::Placed];
        for entry in folder.open_dir(Some(HOME))?.entries()? {
            let name = entry?.file_name();
            let Some(id) = name.to_str().and_then(|id| id.parse::<TxId>().ok())
            else {
                continue;
            };
            for phase in journals {
                match folder
                    .metadata(&format!("{HOME}/{id}/{}", phase.journal()))
                {
                    Ok(_) => return Ok(true),
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error),
                }
            }
        }
        Ok(false)
    }

    fn read(
        disk: &Arc<Disk>,
        lock: &Arc<Lock>,
        id: TxId,
    ) -> Result<Self, TxError> {
        const METHOD: &str = "make";
        let mut open = Self::new(Arc::clone(disk), Arc::clone(lock), id);
        for phase in Phase::ON_DISK {
            let path = open.journal(phase);
            let Some(mut file) =
                patient(&path, || disk.folder.open_file(&path))
                    .map_err(io_error(METHOD, &path))?
            else {
                continue;
            };
            // The process that wrote it may have died before this name was on disk.
            disk.sync_dir(&open.home())
                .map_err(io_error(METHOD, &path))?;
            let mut text = Vec::new();
            file.read_to_end(&mut text)
                .map_err(io_error(METHOD, &path))?;
            // Programs that write in the folder can write this too, so its paths are checked again.
            let plan = serde_json::from_slice::<Plan>(&text)
                .map_err(io::Error::other)
                .and_then(|mut plan| {
                    plan.case_insensitive = open.plan.case_insensitive;
                    let ours = |path: &str| {
                        clean(path).is_ok_and(|clean| clean == path)
                            && !plan.within(path, HOME)
                    };
                    let good = plan.takes().iter().all(|(_, p)| ours(p))
                        && plan.places().iter().all(|(_, p, _)| ours(p));
                    good.then_some(plan).ok_or_else(|| {
                        io::Error::other("it names a path it may not")
                    })
                })
                .map_err(|error| {
                    failed(
                        SystemErrorTag::InvalidData,
                        METHOD,
                        &path,
                        &error.to_string(),
                    )
                })?;
            open.plan = plan;
            open.phase = phase;
            break;
        }
        Ok(open)
    }
}
