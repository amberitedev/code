//! What an instance should have once an install is done. Every install answers only this; planning
//! the changes, getting the files and applying them is the same for all.
#![allow(dead_code, reason = "the installs move over one by one")]

pub(crate) mod pack;
pub(crate) mod share;

use std::collections::{BTreeMap, BTreeSet};

use ::instances::ContentSourceKind;
use ::instances::EditInstance;
use copal_library::Sha512;

use crate::install::SharedInstanceExternalFileData;

#[derive(Debug)]
pub(crate) struct Wanted {
    /// By the path each has in the instance while it is on.
    pub files: BTreeMap<String, WantedFile>,
    pub replaces: Replaces,
    /// The name, icon, link and versions the instance gets.
    pub details: EditInstance,
    /// Puts the files of `files` back also where someone edited them.
    pub repair: bool,
}

impl Wanted {
    /// The paths a plan for this asks about.
    pub(crate) fn asks(&self) -> BTreeSet<String> {
        self.files
            .keys()
            .chain(&self.replaces.these)
            .cloned()
            .collect()
    }
}

/// Which files of today go when [`Wanted::files`] does not name them.
#[derive(Debug, Default)]
pub(crate) struct Replaces {
    /// Every file one of these placed.
    pub placed: Vec<ContentSourceKind>,
    /// Only the content one of these placed. Its other files are the person's own from then on: an
    /// owner who stops sharing a config keeps it.
    pub content_of: Vec<ContentSourceKind>,
    /// These files, which may be the person's own, as when an owner restores a share. One that
    /// [`Wanted::files`] does name is replaced also where someone edited it.
    pub these: Vec<String>,
    /// None of these, and what is known about them stays too: they are behind a link.
    pub not: Vec<String>,
}

impl Replaces {
    /// Whether content that `by` placed goes.
    pub(crate) fn content(&self, by: ContentSourceKind) -> bool {
        self.placed.contains(&by) || self.content_of.contains(&by)
    }
}

#[derive(Debug, Clone)]
pub(crate) struct WantedFile {
    pub from: Source,
    pub sha1: String,
    /// As the index or the share says, before the file is here.
    pub size: Option<u64>,
    /// Who brings it. `Local` when the person picked it.
    pub by: ContentSourceKind,
    /// Its Modrinth project and version.
    pub project: Option<(String, String)>,
    pub state: FileState,
}

#[derive(Debug, Clone)]
pub(crate) enum Source {
    /// The first of `urls` that works. Not every pack says the SHA-512.
    Download {
        urls: Vec<String>,
        sha512: Option<Sha512>,
    },
    Shared(SharedInstanceExternalFileData),
    /// An entry of a `.mrpack` that the library has.
    Pack {
        pack: Sha512,
        entry: String,
    },
    /// `server.properties`, whose settings are added to those the server has.
    Text(Vec<u8>),
    /// It is in the instance, if it still is. There is nowhere else to get it.
    Here,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FileState {
    On,
    /// Off, unless they turned it on since.
    Off,
    /// On, unless they turned it off since.
    AsTheyLeftIt,
    /// A client-only file of a server's pack: it has a row and no file.
    NotHere,
    /// One of those that someone turned on for the server: as they left it.
    OnForServer,
}
