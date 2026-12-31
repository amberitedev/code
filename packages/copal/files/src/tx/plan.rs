//! What a transaction will do, worked out before anything moves. However many changes touch a path,
//! each file moves at most twice: out of where it was, then into where it ends. So the order of the
//! changes no longer matters once planned, and after a crash the folder shows how far it got.

use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashMap, HashSet},
};

use serde::{Deserialize, Serialize};

use super::disk::{Contents, There};
use crate::fold_case;

/// One file or folder of the transaction.
#[derive(Debug, Serialize, Deserialize)]
pub(super) struct Item {
    /// Where it waits while it is in neither place.
    pub slot: usize,
    pub origin: Origin,
    /// Where it ends, or `None` when it goes away.
    pub place: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub(super) enum Origin {
    /// It was in the folder before.
    Disk {
        path: String,
        /// What was there when the change was planned. Going back does not need it.
        #[serde(skip)]
        was: There,
        /// What was in it when it was planned to go for good. Only for a folder.
        #[serde(skip)]
        inside: Option<Contents>,
    },
    /// The transaction wrote it.
    Staged { sha256: String },
    /// The transaction made this folder.
    Directory,
    /// The transaction made this folder and what is in it, which moves as one.
    Filled {
        /// What [`Contents`] hashed to when it was written.
        listing: String,
    },
}

/// What the changes planned so far leave at a path.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Spot {
    /// This item.
    Item(usize),
    /// Whatever is on disk at this path now, if anything is.
    Disk(String),
    /// Inside a folder that moves as one.
    InFilled,
    Nothing,
}

#[derive(Debug, Serialize, Deserialize)]
pub(super) struct Plan {
    items: Vec<Item>,
    /// Which item ends at a path, and which paths one was taken from, so that a change need not look
    /// at every item. By [`Self::key`], and only filled while planning.
    #[serde(skip)]
    placed: BTreeMap<String, usize>,
    #[serde(skip)]
    taken: HashSet<String>,
    pub slots: usize,
    /// Whether `a` and `A` are one file here. Asked again after a crash.
    #[serde(skip)]
    pub case_insensitive: bool,
    /// Whether the host was given the id, so only its log knows how this ends.
    pub id_given: bool,
}

pub(super) fn depth(path: &str) -> usize {
    path.split('/').count()
}

/// `path` and each folder above it, the deepest first.
fn upwards(path: &str) -> impl Iterator<Item = &str> {
    std::iter::successors(Some(path), |path| {
        path.rsplit_once('/').map(|(parent, _)| parent)
    })
}

/// `path` without its first `skip` parts.
fn tail(path: &str, skip: usize) -> String {
    path.split('/').skip(skip).collect::<Vec<_>>().join("/")
}

impl Plan {
    pub fn new(case_insensitive: bool) -> Self {
        Self {
            items: Vec::new(),
            placed: BTreeMap::new(),
            taken: HashSet::new(),
            slots: 0,
            case_insensitive,
            id_given: false,
        }
    }

    /// A slot no item has.
    pub fn new_slot(&mut self) -> usize {
        self.slots += 1;
        self.slots
    }

    /// Whether `path` is `folder` or is inside it.
    pub fn within(&self, path: &str, folder: &str) -> bool {
        let mut parts = path.split('/');
        folder.split('/').all(|expected| {
            parts.next().is_some_and(|part| {
                part == expected
                    || (self.case_insensitive
                        && fold_case(part) == fold_case(expected))
            })
        })
    }

    /// `path` in the one spelling that all names of that file share.
    fn key(&self, path: &str) -> String {
        if self.case_insensitive {
            fold_case(path)
        } else {
            path.to_owned()
        }
    }

    pub fn items(&self) -> &[Item] {
        &self.items
    }

    pub fn add(&mut self, item: Item) {
        if let Some(place) = &item.place {
            self.placed.insert(self.key(place), self.items.len());
        }
        if let Origin::Disk { path, .. } = &item.origin {
            self.taken.insert(self.key(path));
        }
        self.items.push(item);
    }

    /// Forget all but the first `count` items.
    pub fn truncate(&mut self, count: usize) {
        for item in self.items.split_off(count) {
            if let Some(place) = &item.place {
                self.placed.remove(&self.key(place));
            }
            if let Origin::Disk { path, .. } = &item.origin {
                self.taken.remove(&self.key(path));
            }
        }
    }

    /// The items that end at `path` or inside it.
    pub fn inside(&self, path: &str) -> Vec<usize> {
        let key = self.key(path);
        // `0` comes right after `/`.
        let below = format!("{key}/")..format!("{key}0");
        self.placed
            .get(&key)
            .into_iter()
            .chain(self.placed.range(below).map(|(_, index)| index))
            .copied()
            .collect()
    }

    /// Whether an item ends inside `path`, not counting one that ends at `path` itself.
    pub fn has_inside(&self, path: &str) -> bool {
        let key = self.key(path);
        self.placed
            .range(format!("{key}/")..format!("{key}0"))
            .next()
            .is_some()
    }

    /// Whether `path` on disk was taken out by itself, or with a folder above it that is deeper than
    /// `level`.
    pub fn is_taken(&self, path: &str, level: usize) -> bool {
        upwards(&self.key(path))
            .take_while(|above| depth(above) > level)
            .any(|above| self.taken.contains(above))
    }

    pub fn find(&self, path: &str) -> Spot {
        let over = upwards(&self.key(path))
            .find_map(|above| Some((*self.placed.get(above)?, depth(above))));
        let (disk, moved_from) = match over {
            Some((index, level)) if level == depth(path) => {
                return Spot::Item(index);
            }
            Some((index, level)) => match &self.items[index].origin {
                Origin::Disk { path: from, .. } => {
                    (format!("{from}/{}", tail(path, level)), depth(from))
                }
                Origin::Staged { .. } | Origin::Directory => {
                    return Spot::Nothing;
                }
                Origin::Filled { .. } => return Spot::InFilled,
            },
            None => (path.to_owned(), 0),
        };
        if self.is_taken(&disk, moved_from) {
            Spot::Nothing
        } else {
            Spot::Disk(disk)
        }
    }

    /// Take away `was`, which `find` found at `spot` for `path`, and everything inside it.
    /// `insides` is what is in the folders that go for good with it.
    pub fn remove(
        &mut self,
        path: &str,
        spot: Spot,
        was: There,
        mut insides: HashMap<String, Contents>,
    ) {
        for index in self.inside(path) {
            let item = &mut self.items[index];
            let place = item.place.take();
            if let Origin::Disk { path, inside, .. } = &mut item.origin {
                *inside = insides.remove(path);
            }
            if let Some(place) = place {
                self.placed.remove(&self.key(&place));
            }
        }
        if let Spot::Disk(path) = spot {
            let slot = self.new_slot();
            self.add(Item {
                slot,
                origin: Origin::Disk {
                    inside: insides.remove(&path),
                    path,
                    was,
                },
                place: None,
            });
        }
    }

    /// Move `was`, which `find` found at `spot` for `from`, to `to`, where nothing is.
    pub fn rename(&mut self, from: &str, spot: Spot, was: There, to: &str) {
        let moved = self.inside(from);
        for index in &moved {
            if let Some(place) = &self.items[*index].place {
                self.placed.remove(&self.key(place));
            }
        }
        for index in moved {
            let Some(place) = &self.items[index].place else {
                continue;
            };
            let inside = tail(place, depth(from));
            let place = if inside.is_empty() {
                to.to_owned()
            } else {
                format!("{to}/{inside}")
            };
            self.placed.insert(self.key(&place), index);
            self.items[index].place = Some(place);
        }
        if let Spot::Disk(path) = spot {
            let slot = self.new_slot();
            self.add(Item {
                slot,
                origin: Origin::Disk {
                    path,
                    was,
                    inside: None,
                },
                place: Some(to.to_owned()),
            });
        }
    }

    /// What was in the folder, with its slot: what is inside a folder before the folder.
    pub fn takes(&self) -> Vec<(&Item, &str)> {
        let mut takes: Vec<_> = self
            .items
            .iter()
            .filter_map(|item| match &item.origin {
                Origin::Disk { path, .. } => Some((item, path.as_str())),
                Origin::Staged { .. }
                | Origin::Directory
                | Origin::Filled { .. } => None,
            })
            .collect();
        takes.sort_by_key(|(_, path)| Reverse(depth(path)));
        takes
    }

    /// What ends in the folder, with its slot: a folder before what goes inside it.
    pub fn places(&self) -> Vec<(usize, &str, &Origin)> {
        let mut places: Vec<_> = self
            .items
            .iter()
            .filter_map(|item| {
                Some((item.slot, item.place.as_deref()?, &item.origin))
            })
            .collect();
        places.sort_by_key(|(_, place, _)| depth(place));
        places
    }
}
