//! What a transaction will do, worked out before anything moves. However many changes touch a path,
//! each file moves at most twice: out of where it was, then into where it ends. So the order of the
//! changes no longer matters once planned, and after a crash the folder shows how far it got.

use std::cmp::Reverse;

use serde::{Deserialize, Serialize};

use super::disk::There;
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
    },
    /// The transaction wrote it.
    Staged { sha256: String },
    /// The transaction made this folder.
    Directory,
}

/// What the changes planned so far leave at a path.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Spot {
    /// This item.
    Item(usize),
    /// Whatever is on disk at this path now, if anything is.
    Disk(String),
    Nothing,
}

#[derive(Debug, Serialize, Deserialize)]
pub(super) struct Plan {
    pub items: Vec<Item>,
    pub slots: usize,
    /// Whether `a` and `A` are one file here.
    pub case_insensitive: bool,
    /// Whether the host was given the id, so only its log knows how this ends.
    pub id_given: bool,
}

pub(super) fn depth(path: &str) -> usize {
    path.split('/').count()
}

/// `path` without its first `skip` parts.
fn tail(path: &str, skip: usize) -> String {
    path.split('/').skip(skip).collect::<Vec<_>>().join("/")
}

impl Plan {
    pub fn new(case_insensitive: bool) -> Self {
        Self {
            items: Vec::new(),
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

    pub fn find(&self, path: &str) -> Spot {
        let over = self
            .items
            .iter()
            .enumerate()
            .filter_map(|(index, item)| {
                Some((index, item, item.place.as_deref()?))
            })
            .filter(|(_, _, place)| self.within(path, place))
            .max_by_key(|(_, _, place)| depth(place));
        let (disk, moved_from) = match over {
            Some((index, _, place)) if depth(place) == depth(path) => {
                return Spot::Item(index);
            }
            Some((_, item, place)) => match &item.origin {
                Origin::Disk { path: from, .. } => (
                    format!("{from}/{}", tail(path, depth(place))),
                    depth(from),
                ),
                Origin::Staged { .. } | Origin::Directory => {
                    return Spot::Nothing;
                }
            },
            None => (path.to_owned(), 0),
        };
        // Taken out by itself, or with a folder above it.
        let taken = self.items.iter().any(|item| {
            matches!(&item.origin, Origin::Disk { path: from, .. }
                if depth(from) > moved_from && self.within(&disk, from))
        });
        if taken {
            Spot::Nothing
        } else {
            Spot::Disk(disk)
        }
    }

    /// Take away `was`, which `find` found at `spot` for `path`, and everything inside it.
    pub fn remove(&mut self, path: &str, spot: Spot, was: There) {
        for index in 0..self.items.len() {
            let gone = self.items[index]
                .place
                .as_deref()
                .is_some_and(|place| self.within(place, path));
            if gone {
                self.items[index].place = None;
            }
        }
        if let Spot::Disk(path) = spot {
            let slot = self.new_slot();
            self.items.push(Item {
                slot,
                origin: Origin::Disk { path, was },
                place: None,
            });
        }
    }

    /// Move `was`, which `find` found at `spot` for `from`, to `to`, where nothing is.
    pub fn rename(&mut self, from: &str, spot: Spot, was: There, to: &str) {
        for index in 0..self.items.len() {
            let Some(place) = &self.items[index].place else {
                continue;
            };
            if self.within(place, from) {
                let inside = tail(place, depth(from));
                self.items[index].place = Some(if inside.is_empty() {
                    to.to_owned()
                } else {
                    format!("{to}/{inside}")
                });
            }
        }
        if let Spot::Disk(path) = spot {
            let slot = self.new_slot();
            self.items.push(Item {
                slot,
                origin: Origin::Disk { path, was },
                place: Some(to.to_owned()),
            });
        }
    }

    /// What was in the folder, with its slot: what is inside a folder before the folder. With what
    /// it was when it goes away for good.
    pub fn takes(&self) -> Vec<(usize, &str, Option<&There>)> {
        let mut takes: Vec<_> = self
            .items
            .iter()
            .filter_map(|item| match &item.origin {
                Origin::Disk { path, was } => Some((
                    item.slot,
                    path.as_str(),
                    item.place.is_none().then_some(was),
                )),
                Origin::Staged { .. } | Origin::Directory => None,
            })
            .collect();
        takes.sort_by_key(|(_, path, _)| Reverse(depth(path)));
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
