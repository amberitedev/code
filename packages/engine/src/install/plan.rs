//! What an install changes. [`plan`] compares what an instance has ([`Current`]) with what it should
//! have ([`Wanted`]), and touches neither the disk nor the network.

use std::collections::{BTreeMap, HashMap, HashSet};

use ::instances::adapters::sqlite::content_rows::{
    EntrySides, SkippedFile, TrackedFile,
};
use ::instances::addon_files::server_addon_type;
use ::instances::apply::{
    Current, FileChange, NewWorld, Old, OnDisk, Placed, Plan,
};
use ::instances::paths::{folders_of, is_content_path, place_on_disk};
use ::instances::server_files::{self, PROPERTIES};
use ::instances::{ContentSourceKind, ProjectType};
use shared::Side;

use super::wanted::{FileState, Source, Wanted, WantedFile};

/// What a player makes their own by playing. A pack brings one only where there is none.
const PLAYERS_OWN: [&str; 4] = [
    "options.txt",
    "servers.dat",
    "hotbar.nbt",
    "command_history.txt",
];

/// The settings a pack may add to `server.properties`: those of the game and its world. The others
/// decide who may join, who may run commands or what the server opens to the network, and each
/// version of Minecraft can bring more of those.
const PACK_SETTINGS: [&str; 37] = [
    "allow-flight",
    "allow-nether",
    "announce-player-achievements",
    "difficulty",
    "enable-command-block",
    "entity-broadcast-range-percentage",
    "force-gamemode",
    "gamemode",
    "generate-structures",
    "generator-settings",
    "hardcore",
    "initial-disabled-packs",
    "initial-enabled-packs",
    "level-name",
    "level-seed",
    "level-type",
    "max-build-height",
    "max-chained-neighbor-updates",
    "max-players",
    "max-tick-time",
    "max-world-size",
    "motd",
    "network-compression-threshold",
    "pause-when-empty-seconds",
    "player-idle-timeout",
    "pvp",
    "require-resource-pack",
    "resource-pack",
    "resource-pack-id",
    "resource-pack-prompt",
    "resource-pack-sha1",
    "simulation-distance",
    "spawn-animals",
    "spawn-monsters",
    "spawn-npcs",
    "spawn-protection",
    "view-distance",
];

/// What gives an instance the files of `wanted`:
///
/// - A world comes whole, and only where there is none. One that is there is someone's.
/// - A file that is as a pack or a share placed it is replaced, or goes when nobody wants it any more.
/// - One that someone edited stays while its source has no new version of it, and when its source
///   drops it. Else it is replaced, and theirs goes in the folder `aside`. The library keeps content.
/// - Nobody asks about the other files.
pub(crate) fn plan(
    current: &Current,
    wanted: &Wanted,
    aside: &str,
) -> Plan<WantedFile> {
    let mut planning = Planning::new(current, wanted, aside);
    for (path, want) in &wanted.files {
        planning.want(path, want);
    }
    planning.remove_these();
    planning.remove_dropped();
    planning.finish()
}

/// A file that is there, for one that is wanted.
struct Was {
    /// The path it has while it is on.
    path: String,
    on: bool,
    sha1: String,
    size: u64,
}

struct Planning<'a> {
    current: &'a Current,
    wanted: &'a Wanted,
    /// By [`Current::key`], like every key here.
    rows: HashMap<String, &'a (TrackedFile, EntrySides)>,
    placed: BTreeMap<String, (&'a str, &'a Placed)>,
    /// The files that stay or come.
    named: HashSet<String>,
    /// The projects with a file that stays or comes.
    projects: HashSet<&'a str>,
    /// The server's world once this is done.
    level_name: String,
    /// `server.properties` with the settings of the pack, when it adds any.
    properties: Option<Vec<u8>>,
    /// The folders `wanted` has a `level.dat` for.
    brought: HashSet<String>,
    worlds: BTreeMap<String, BTreeMap<String, WantedFile>>,
    /// New worlds of which nobody has every file.
    half: HashSet<String>,
    /// The files whose end is decided already.
    done: HashSet<String>,
    plan: Plan<WantedFile>,
}

impl<'a> Planning<'a> {
    fn new(current: &'a Current, wanted: &'a Wanted, aside: &str) -> Self {
        let comes = || {
            let files = wanted.files.iter();
            files.filter(|(_, want)| want.state != FileState::NotHere)
        };
        let mut texts = comes().filter_map(|(path, want)| match &want.from {
            Source::Text(text) if is_properties(path) => Some(text),
            _ => None,
        });
        let has_world = current.is_there(&current.level_name);
        let theirs = texts.next_back().filter(|_| current.side == Side::Server);
        let (properties, level_name) = with_pack_settings(
            current.properties.as_deref().unwrap_or_default(),
            theirs.map(Vec::as_slice).unwrap_or_default(),
            &current.level_name,
            has_world,
        );
        let projects = comes().filter_map(|(_, want)| want.project.as_ref());
        Self {
            current,
            wanted,
            rows: (current.rows.iter())
                .map(|row| (current.key(&row.0.relative_path), row))
                .collect(),
            placed: (current.placed.iter())
                .map(|(path, placed)| (current.key(path), (&**path, placed)))
                .collect(),
            named: comes()
                .map(|(path, _)| path)
                .chain(&wanted.replaces.not)
                .map(|path| current.key(path))
                .collect(),
            projects: projects.map(|(project, _)| &**project).collect(),
            level_name,
            properties,
            brought: comes()
                .filter_map(|(path, _)| path.strip_suffix("/level.dat"))
                .map(|world| current.key(world))
                .collect(),
            worlds: BTreeMap::new(),
            half: HashSet::new(),
            done: HashSet::new(),
            plan: Plan {
                files: Vec::new(),
                worlds: Vec::new(),
                rows: ::instances::apply::RowChanges {
                    details: wanted.details.clone(),
                    ..Default::default()
                },
                aside: aside.to_owned(),
            },
        }
    }

    fn is_server(&self) -> bool {
        self.current.side == Side::Server
    }

    /// Whether the file at `path` is an addon in a server's world.
    fn is_data_pack(&self, path: &str) -> bool {
        self.is_server()
            && server_addon_type(path) == Some(ProjectType::DataPack)
            && is_content_path(path)
    }

    /// Whether anything is at `path`, or turned off beside it.
    fn is_there(&self, path: &str) -> bool {
        [true, false]
            .iter()
            .any(|on| self.current.is_there(&place_on_disk(path, *on)))
    }

    /// The world `wanted` has the file at `path` in.
    fn world_of<'p>(&self, path: &'p str) -> Option<&'p str> {
        folders_of(path).find(|folder| match self.current.side {
            Side::Client => self.current.is_save(folder),
            Side::Server => {
                server_files::is_in_level(folder, &self.level_name)
                    || self.brought.contains(&self.current.key(folder))
            }
        })
    }

    fn want(&mut self, path: &str, want: &WantedFile) {
        if want.state == FileState::NotHere {
            let (project_id, version_id) = want.project.clone().unzip();
            let skipped = self.plan.rows.skipped.get_or_insert_default();
            let file = SkippedFile {
                relative_path: path.to_owned(),
                sha1: want.sha1.clone(),
                size: want.size.unwrap_or(0),
                project_id,
                version_id,
            };
            skipped.push((want.by, file));
            return;
        }
        let in_old_world = self.current.world_of(path).is_some();
        if !in_old_world && let Some(world) = self.world_of(path) {
            if !self.current.is_there(world) {
                let world = world.to_owned();
                return self.want_in_new_world(world, path, want);
            }
            // A folder without a `level.dat` yet is someone's too.
            return self.want_in_old_world(path, want);
        }
        if in_old_world {
            return self.want_in_old_world(path, want);
        }
        if self.is_server() {
            if is_properties(path) {
                return self.want_properties(want);
            }
            if server_files::is_player_list(path) {
                return;
            }
            if server_files::is_never_shared(path) {
                if want.by != ContentSourceKind::SharedInstance {
                    self.add_if_none(path, want);
                }
                return;
            }
        } else if PLAYERS_OWN.iter().any(|own| same(path, own)) {
            return self.add_if_none(path, want);
        }
        self.want_here(path, want);
    }

    fn want_in_new_world(
        &mut self,
        world: String,
        path: &str,
        want: &WantedFile,
    ) {
        if matches!(want.from, Source::Here) {
            self.half.insert(world);
            return;
        }
        let path = place_on_disk(path, want.state != FileState::Off);
        let inside = path[world.len() + 1..].to_owned();
        let files = self.worlds.entry(world).or_default();
        files.insert(inside, want.clone());
    }

    /// A world that is there only gets data packs, which are addons: those it does not have, those
    /// someone turned on, and from a share also new versions of those the share placed.
    fn want_in_old_world(&mut self, path: &str, want: &WantedFile) {
        if !self.is_data_pack(path) {
            return;
        }
        if want.state == FileState::OnForServer {
            return self.want_here(path, want);
        }
        if want.by != ContentSourceKind::SharedInstance {
            return self.add_if_none(path, want);
        }
        let placed = self.placed.get(&self.current.key(path));
        if !self.is_there(path)
            || placed.is_some_and(|(_, placed)| placed.by == want.by)
        {
            self.want_here(path, want);
        }
    }

    /// Adds a file that is not the pack's any more once it is there.
    fn add_if_none(&mut self, path: &str, want: &WantedFile) {
        if !self.is_there(path) && !matches!(want.from, Source::Here) {
            self.plan.files.push(FileChange::Add {
                path: path.to_owned(),
                file: want.clone(),
            });
        }
    }

    fn want_properties(&mut self, want: &WantedFile) {
        let Some(text) = self.properties.take() else {
            return;
        };
        let file = WantedFile {
            sha1: sha1_smol::Sha1::from(&text).hexdigest(),
            size: Some(text.len() as u64),
            from: Source::Text(text),
            ..want.clone()
        };
        let path = PROPERTIES.to_owned();
        let change = if self.current.properties.is_some() {
            FileChange::Replace {
                path,
                file,
                moved_from: None,
                old: Old::Gone,
            }
        } else if self.current.is_there(PROPERTIES) {
            return;
        } else {
            FileChange::Add { path, file }
        };
        self.plan.files.push(change);
    }

    fn was_at(&self, path: &str) -> Option<Was> {
        let found = self.current.file(path)?;
        Some(Was {
            path: path.to_owned(),
            on: found.on,
            sha1: found.sha1.to_owned(),
            size: found.size,
        })
    }

    /// The version of the project that was placed before, also where the person renamed or updated it.
    fn other_version(&self, path: &str, want: &WantedFile) -> Option<Was> {
        let (project, _) = want.project.as_ref()?;
        let is_content = is_content_path(path);
        self.placed
            .iter()
            .filter(|(key, (path, placed))| {
                is_content
                    && is_content_path(path)
                    && placed.project_id.as_ref() == Some(project)
                    && self.wanted.replaces.content(placed.by)
                    && !self.named.contains(*key)
                    && !self.done.contains(*key)
                    && self.current.may_change(path)
            })
            .find_map(|(_, (path, _))| self.was_at(path))
    }

    /// A file that is the source's: in no world, or a data pack.
    fn want_here(&mut self, path: &str, want: &WantedFile) {
        let was = self.was_at(path);
        // A link or a folder stays.
        if was.is_none() && self.is_there(path) {
            return;
        }
        let is_here = matches!(want.from, Source::Here);
        let was = match was {
            None if !is_here => self.other_version(path, want),
            was => was,
        };
        let Some(was) = was else {
            if !is_here {
                let on = self.stays_on(path, None, want);
                self.plan.files.push(FileChange::Add {
                    path: place_on_disk(path, on),
                    file: want.clone(),
                });
                self.record(path, None, want, on);
            }
            return;
        };

        let old_key = self.current.key(&was.path);
        let same_path = old_key == self.current.key(path);
        let on = self.stays_on(&was.path, Some(was.on), want);
        let is_right = same(&was.sha1, &want.sha1);
        let placed = self.placed.get(&old_key).map(|(_, placed)| *placed);
        let is_edited =
            placed.is_none_or(|placed| !same(&placed.sha1, &was.sha1));
        let is_new =
            placed.is_none_or(|placed| !same(&placed.sha1, &want.sha1));
        if !same_path {
            self.done.insert(old_key);
        }
        if is_right && same_path {
            if on != was.on {
                self.plan.files.push(FileChange::Switch {
                    path: place_on_disk(path, was.on),
                    on,
                });
            }
        } else if is_here
            || is_edited
                && !is_new
                && !self.wanted.repair
                && !self.is_picked(path)
        {
            return;
        } else {
            let target = place_on_disk(path, on);
            let from = place_on_disk(&was.path, was.on);
            self.plan.files.push(FileChange::Replace {
                moved_from: (from != target).then_some(from),
                path: target,
                file: want.clone(),
                old: goes(&was.path, is_edited),
            });
        }
        self.record(path, Some(&was), want, on);
    }

    /// Whether `path` is among the files someone picked.
    fn is_picked(&self, path: &str) -> bool {
        let key = self.current.key(path);
        let mut these = self.wanted.replaces.these.iter();
        these.any(|picked| self.current.key(picked) == key)
    }

    /// Whether the file is on once it is there, which was at `path` before, and was `on` or not.
    fn stays_on(
        &self,
        path: &str,
        on: Option<bool>,
        want: &WantedFile,
    ) -> bool {
        if want.state == FileState::On {
            return true;
        }
        let key = self.current.key(path);
        let row = self.rows.get(&key).map(|(_, sides)| sides.runs());
        let came = self.placed.get(&key).map(|(_, placed)| placed.on);
        on.or(row)
            .filter(|on| came != Some(*on))
            .unwrap_or(want.state != FileState::Off)
    }

    /// The rows of a file that is as `want` says once this is done.
    fn record(
        &mut self,
        path: &str,
        was: Option<&Was>,
        want: &WantedFile,
        on: bool,
    ) {
        let key = self.current.key(path);
        let old_key = was.map_or(key, |was| self.current.key(&was.path));
        let row = self.rows.get(&old_key).copied();
        let placed = self.placed.get(&old_key).copied();
        let old_path = match (row, placed) {
            (Some((row, _)), _) => Some(&*row.relative_path),
            (None, Some((path, _))) => Some(path),
            (None, None) => None,
        };
        if let Some(old) = old_path.filter(|old| *old != path) {
            let moved = &mut self.plan.rows.moved;
            moved.insert(old.to_owned(), path.to_owned());
        }

        // The project a row names stays with the bytes it was found for.
        let known = row.filter(|(row, _)| same(&row.sha1, &want.sha1));
        let known = known.and_then(|(row, _)| {
            Some((row.project_id.clone()?, row.version_id.clone()?))
        });
        let (project_id, version_id) =
            known.or_else(|| want.project.clone()).unzip();
        if want.by != ContentSourceKind::Local {
            let new = Placed {
                sha1: want.sha1.clone(),
                by: want.by,
                project_id: project_id.clone(),
                on: want.state != FileState::Off,
            };
            if placed.is_none_or(|(at, old)| at != path || *old != new) {
                let rows = &mut self.plan.rows.placed;
                rows.insert(path.to_owned(), Some(new));
            }
        }

        if !is_content_path(path) {
            return;
        }
        let mut sides = row
            .map(|(_, sides)| *sides)
            .unwrap_or_default()
            .as_on_disk(on);
        if want.state == FileState::OnForServer {
            sides.server_override = true;
            sides.unlocked = true;
        }
        let is_there = was.filter(|was| same(&was.sha1, &want.sha1));
        let size = is_there.map(|was| was.size).or(want.size);
        let new = TrackedFile {
            relative_path: path.to_owned(),
            source_kind: want.by,
            sha1: want.sha1.clone(),
            size: size.unwrap_or(0),
            project_id,
            version_id,
        };
        if row.is_none_or(|(row, had)| *row != new || *had != sides) {
            let rows = &mut self.plan.rows.tracked;
            rows.insert(path.to_owned(), Some((new, sides)));
        }
    }

    /// The files someone picked, whoever they are of.
    fn remove_these(&mut self) {
        for path in &self.wanted.replaces.these {
            let key = self.current.key(path);
            let is_servers =
                self.is_server() && server_files::is_never_shared(path);
            if self.named.contains(&key)
                || self.done.contains(&key)
                || is_servers
                || !self.current.may_change(path)
            {
                continue;
            }
            let Some(was) = self.was_at(path) else {
                continue;
            };
            let is_edited = self
                .placed
                .get(&key)
                .is_none_or(|(_, placed)| !same(&placed.sha1, &was.sha1));
            self.remove(&key, &was, goes(path, is_edited));
        }
    }

    /// What a pack or a share placed, and nobody wants any more.
    fn remove_dropped(&mut self) {
        let placed: Vec<_> = self
            .placed
            .iter()
            .filter(|(key, (_, placed))| {
                self.wanted.replaces.content(placed.by)
                    && !self.named.contains(*key)
                    && !self.done.contains(*key)
            })
            .map(|(key, (path, placed))| (key.clone(), *path, *placed))
            .collect();
        for (key, path, placed) in placed {
            if !is_content_path(path)
                && !self.wanted.replaces.placed.contains(&placed.by)
            {
                self.forget(&key);
                continue;
            }
            // In a world, only a share takes back the data packs it placed.
            let is_ours = match self.current.world_of(path) {
                Some(_) => {
                    placed.by == ContentSourceKind::SharedInstance
                        && self.current.may_change(path)
                }
                None => true,
            };
            let was = self.was_at(path).filter(|_| is_ours);
            let Some(was) = was else {
                self.forget(&key);
                continue;
            };
            // The new version of a mod comes in place of the one they renamed or updated.
            let has_new = is_content_path(path)
                && (placed.project_id.as_deref())
                    .is_some_and(|project| self.projects.contains(project));
            if same(&placed.sha1, &was.sha1) || has_new {
                self.remove(&key, &was, Old::Gone);
                continue;
            }
            self.forget(&key);
            if let Some((row, sides)) = self.rows.get(&key) {
                let theirs = TrackedFile {
                    source_kind: ContentSourceKind::Local,
                    sha1: was.sha1,
                    size: was.size,
                    ..row.clone()
                };
                let row = Some((theirs, *sides));
                let rows = &mut self.plan.rows.tracked;
                rows.insert(path.to_owned(), row);
            }
        }
    }

    fn remove(&mut self, key: &str, was: &Was, old: Old) {
        self.plan.files.push(FileChange::Remove {
            path: place_on_disk(&was.path, was.on),
            old,
        });
        self.forget(key);
        self.done.insert(key.to_owned());
    }

    fn forget(&mut self, key: &str) {
        if let Some((path, _)) = self.placed.get(key) {
            self.plan.rows.placed.insert((*path).to_owned(), None);
        }
        if let Some((row, _)) = self.rows.get(key) {
            let path = row.relative_path.clone();
            self.plan.rows.tracked.insert(path, None);
        }
    }

    /// Takes away what is in the place of a file that comes: the same file turned off, beside the one
    /// that is on, or the other way round. Nobody keeps track of both.
    fn clear_places(&mut self) {
        let taken = self.plan.taken().into_iter();
        let taken: HashSet<String> =
            taken.map(|(path, _)| self.current.key(path)).collect();
        let places = self.plan.files.iter().filter_map(|change| match change {
            FileChange::Add { path, .. } | FileChange::Replace { path, .. } => {
                Some(path.clone())
            }
            FileChange::Switch { path, on } => Some(place_on_disk(path, *on)),
            FileChange::Remove { .. } => None,
        });
        let in_the_way: Vec<_> = places
            .filter(|path| {
                let key = self.current.key(path);
                let found = self.current.disk.get(&key);
                matches!(found, Some(OnDisk::File { .. }))
                    && !taken.contains(&key)
            })
            .collect();
        for path in in_the_way {
            let old = goes(&path, true);
            self.plan.files.push(FileChange::Remove { path, old });
        }
    }

    fn finish(mut self) -> Plan<WantedFile> {
        self.clear_places();
        for (folder, files) in std::mem::take(&mut self.worlds) {
            if self.half.contains(&folder) {
                continue;
            }
            for (path, want) in &files {
                let path = format!("{folder}/{path}");
                let path = place_on_disk(&path, true);
                // So that whoever brought it or turned it on can take it back.
                if (want.by == ContentSourceKind::SharedInstance
                    || want.state == FileState::OnForServer)
                    && self.is_data_pack(&path)
                {
                    let on = want.state != FileState::Off;
                    self.record(&path, None, want, on);
                }
            }
            self.plan.worlds.push(NewWorld { folder, files });
        }
        let replaces = &self.wanted.replaces;
        if self.is_server()
            && !(replaces.placed.is_empty() && replaces.content_of.is_empty())
        {
            self.plan.rows.skipped.get_or_insert_default();
        }
        self.plan.files.sort_by(|a, b| a.path().cmp(b.path()));
        self.plan
    }
}

pub(crate) fn is_properties(path: &str) -> bool {
    same(path, PROPERTIES)
}

fn same(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

/// The library has every content file that goes, so only others are put aside.
fn goes(path: &str, is_edited: bool) -> Old {
    if is_edited && !is_content_path(path) {
        Old::Aside
    } else {
        Old::Gone
    }
}

/// What `theirs`, the `server.properties` of a pack, makes of that of a server, `ours`: its new text
/// when it gets any setting, and the world the server runs then. `has_world` says whether the one it
/// runs now, `level_name`, is there.
pub(crate) fn with_pack_settings(
    ours: &[u8],
    theirs: &[u8],
    level_name: &str,
    has_world: bool,
) -> (Option<Vec<u8>>, String) {
    let text = with_settings(ours, theirs, has_world);
    let level_name = match &text {
        Some(text) if !has_world => server_files::level_name_in(text),
        _ => level_name.to_owned(),
    };
    (text, level_name)
}

/// `ours` with the [`PACK_SETTINGS`] of `theirs` that it does not have, or `None` when it has them
/// all. The files are bytes: an old one can be in Latin-1. Java reads more spellings of a key than
/// `key=value`, such as escapes, so only a plain key is taken: another could be one the server has.
fn with_settings(
    ours: &[u8],
    theirs: &[u8],
    has_world: bool,
) -> Option<Vec<u8>> {
    let key = |line: &[u8]| {
        server_files::property_key(&String::from_utf8_lossy(line))
            .map(str::to_owned)
    };
    let ends_line = |byte: &u8| b"\r\n".contains(byte);
    let set: HashSet<String> = ours.split(ends_line).filter_map(key).collect();
    // The world a server has would look lost, and the Core backs up the world at a clean path.
    let names_new_world = |line: &[u8]| {
        let line = String::from_utf8_lossy(line);
        let name = line.split_once(['=', ':']).map_or("", |(_, v)| v.trim());
        !has_world && copal_files::clean(name).is_ok()
    };
    let mut goes_on = false;
    let mut left_out = Vec::new();
    let missing: Vec<&[u8]> = theirs
        .split(ends_line)
        .filter(|line| !line.is_empty())
        // One ending in a lone backslash takes in the next; a pair of them is a backslash.
        .filter(|line| {
            let slashes = line.iter().rev().take_while(|byte| **byte == b'\\');
            let is_rest = goes_on;
            goes_on = slashes.count() % 2 == 1;
            !is_rest && !goes_on
        })
        .filter(|line| {
            let Some(key) = key(line).filter(|key| !set.contains(key)) else {
                return false;
            };
            let is_allowed = PACK_SETTINGS.contains(&&*key)
                && (key != "level-name" || names_new_world(line));
            if !is_allowed {
                left_out.push(key);
            }
            is_allowed
        })
        .collect();
    if !left_out.is_empty() {
        tracing::warn!(
            "Left out settings of a pack's server.properties: {left_out:?}"
        );
    }
    if missing.is_empty() {
        return None;
    }
    let mut merged = ours.to_vec();
    if !merged.is_empty() && !merged.ends_with(b"\n") {
        merged.push(b'\n');
    }
    for line in missing {
        merged.extend_from_slice(line);
        merged.push(b'\n');
    }
    Some(merged)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use ::instances::EditInstance;

    use super::*;
    use crate::install::wanted::Replaces;

    const PACK: ContentSourceKind = ContentSourceKind::ImportedModpack;

    /// An instance where a pack placed `placed` and `disk` is there now, each path with its SHA-1.
    fn has(
        side: Side,
        placed: &[(&str, &str)],
        disk: &[(&str, &str)],
    ) -> Current {
        let mut current = Current {
            rows: placed
                .iter()
                .filter(|(path, _)| is_content_path(path))
                .map(|(path, sha1)| (row(path, sha1), EntrySides::default()))
                .collect(),
            placed: placed
                .iter()
                .map(|(path, sha1)| {
                    let placed = Placed {
                        sha1: (*sha1).into(),
                        by: PACK,
                        project_id: None,
                        on: true,
                    };
                    ((*path).into(), placed)
                })
                .collect(),
            disk: BTreeMap::new(),
            worlds: BTreeSet::new(),
            looked_at: placed
                .iter()
                .chain(disk)
                .map(|(path, _)| place_on_disk(path, true))
                .collect(),
            side,
            level_name: "world".into(),
            properties: None,
            ignores_case: false,
        };
        for (path, sha1) in disk {
            for folder in folders_of(path) {
                let level = format!("{folder}/level.dat");
                let is_world = match side {
                    Side::Client => current.is_save(folder),
                    Side::Server => {
                        server_files::is_in_level(folder, "world")
                            || disk.iter().any(|(path, _)| *path == level)
                    }
                };
                if is_world {
                    current.worlds.insert(folder.into());
                }
                current.disk.insert(folder.into(), OnDisk::Other);
            }
            let file = OnDisk::File {
                sha1: (*sha1).into(),
                size: 1,
                modified: None,
            };
            current.disk.insert((*path).into(), file);
        }
        current
    }

    fn row(path: &str, sha1: &str) -> TrackedFile {
        TrackedFile {
            relative_path: path.into(),
            source_kind: PACK,
            sha1: sha1.into(),
            size: 1,
            project_id: None,
            version_id: None,
        }
    }

    fn pack(files: &[(&str, &str)]) -> Wanted {
        let file = |sha1: &str| WantedFile {
            from: Source::Download {
                urls: Vec::new(),
                sha512: None,
            },
            sha1: sha1.into(),
            size: Some(1),
            by: PACK,
            project: None,
            state: FileState::AsTheyLeftIt,
        };
        Wanted {
            files: files
                .iter()
                .map(|(path, sha1)| ((*path).to_owned(), file(sha1)))
                .collect(),
            replaces: Replaces {
                placed: vec![PACK],
                ..Replaces::default()
            },
            details: EditInstance::default(),
            repair: false,
        }
    }

    /// What `plan` does to the files, in words.
    fn changes(plan: &Plan<WantedFile>) -> Vec<String> {
        let kept = |old: &Old| match old {
            Old::Gone => "",
            Old::Aside => ", theirs aside",
        };
        let files = plan.files.iter().map(|change| match change {
            FileChange::Add { path, file } => {
                format!("add {path} {}", file.sha1)
            }
            FileChange::Replace {
                path,
                file,
                moved_from,
                old,
            } => {
                let from = moved_from.as_deref().unwrap_or(path);
                format!("{from} to {path} {}{}", file.sha1, kept(old))
            }
            FileChange::Remove { path, old } => {
                format!("remove {path}{}", kept(old))
            }
            FileChange::Switch { path, on } => format!("{path} on: {on}"),
        });
        let worlds = plan.worlds.iter().map(|world| {
            let files: Vec<_> =
                world.files.keys().map(|path| &**path).collect();
            format!("world {}: {}", world.folder, files.join(", "))
        });
        files.chain(worlds).collect()
    }

    fn placed(plan: &Plan<WantedFile>) -> Vec<(&str, Option<&str>)> {
        let rows = plan.rows.placed.iter();
        rows.map(|(path, placed)| {
            (&**path, placed.as_ref().map(|placed| &*placed.sha1))
        })
        .collect()
    }

    #[test]
    fn an_update_takes_what_the_pack_changed_and_leaves_the_rest() {
        let current = has(
            Side::Server,
            &[
                ("config/edited.toml", "e1"),
                ("config/same.toml", "s1"),
                ("config/tuned.toml", "t1"),
                ("mods/deleted.jar", "d1"),
                ("mods/kept.jar", "k1"),
            ],
            &[
                ("config/edited.toml", "mine"),
                ("config/new.toml", "mine"),
                ("config/same.toml", "s1"),
                ("config/tuned.toml", "mine"),
                ("mods/kept.jar", "k1"),
                ("mods/mine.jar", "x1"),
            ],
        );
        let mut wanted = pack(&[
            ("config/edited.toml", "e2"),
            ("config/new.toml", "n1"),
            ("config/same.toml", "s2"),
            ("config/tuned.toml", "t1"),
            ("mods/deleted.jar", "d1"),
            ("mods/kept.jar", "k1"),
        ]);
        let update = plan(&current, &wanted, "aside");
        let changed = [
            "config/edited.toml to config/edited.toml e2, theirs aside",
            "config/new.toml to config/new.toml n1, theirs aside",
            "config/same.toml to config/same.toml s2",
        ];
        let added = "add mods/deleted.jar d1";
        assert_eq!(changes(&update), [&changed[..], &[added]].concat());
        assert_eq!(
            placed(&update),
            [
                ("config/edited.toml", Some("e2")),
                ("config/new.toml", Some("n1")),
                ("config/same.toml", Some("s2")),
            ]
        );
        assert!(update.rows.tracked.is_empty(), "only content has a row");

        wanted.repair = true;
        let tuned = "config/tuned.toml to config/tuned.toml t1, theirs aside";
        assert_eq!(
            changes(&plan(&current, &wanted, "aside")),
            [&changed[..], &[tuned, added]].concat()
        );
    }

    #[test]
    fn what_the_pack_drops_goes_unless_someone_edited_it() {
        let current = has(
            Side::Server,
            &[
                ("config/a.toml", "a1"),
                ("config/b.toml", "b1"),
                ("mods/a.jar", "a1"),
                ("mods/b.jar", "b1"),
                ("world/datapacks/c.zip", "c1"),
            ],
            &[
                ("config/a.toml", "a1"),
                ("config/b.toml", "mine"),
                ("mods/a.jar.disabled", "a1"),
                ("mods/b.jar", "mine"),
                ("world/datapacks/c.zip", "c1"),
            ],
        );
        let plan = plan(&current, &pack(&[]), "aside");
        assert_eq!(
            changes(&plan),
            ["remove config/a.toml", "remove mods/a.jar.disabled"]
        );
        assert!(placed(&plan).iter().all(|(_, placed)| placed.is_none()));
        assert_eq!(plan.rows.placed.len(), 5);
        let (theirs, _) = plan.rows.tracked["mods/b.jar"].as_ref().unwrap();
        assert_eq!(theirs.source_kind, ContentSourceKind::Local);
        assert_eq!(theirs.sha1, "mine");
    }

    #[test]
    fn a_pack_brings_a_players_options_only_when_they_have_none() {
        let new = pack(&[("options.txt", "p")]);
        let first = plan(&has(Side::Client, &[], &[]), &new, "aside");
        assert_eq!(changes(&first), ["add options.txt p"]);
        assert!(first.rows.placed.is_empty(), "it is the player's from then");
        let current = has(Side::Client, &[], &[("options.txt", "mine")]);
        assert!(changes(&plan(&current, &new, "aside")).is_empty());
    }

    #[test]
    fn a_server_keeps_its_own_files() {
        let files = [
            ("eula.txt", "p"),
            ("ops.json", "p"),
            ("permissions.yml", "p"),
            ("server.properties", "p"),
        ];
        let new = plan(&has(Side::Server, &[], &[]), &pack(&files), "aside");
        assert_eq!(changes(&new), ["add eula.txt p", "add permissions.yml p"]);
        assert!(
            new.rows.placed.is_empty(),
            "they are the server's from then"
        );
        let mine = files.map(|(path, _)| (path, "mine"));
        let current = has(Side::Server, &[], &mine);
        let over = plan(&current, &pack(&files), "aside");
        assert!(changes(&over).is_empty());
    }

    #[test]
    fn a_world_comes_whole_or_not_at_all_but_for_a_servers_data_packs() {
        let wanted = pack(&[
            ("maps/lobby/level.dat", "p"),
            ("maps/lobby/region/a.mca", "p"),
            ("world/datapacks/a.zip", "p"),
            ("world/datapacks/b.zip", "p"),
            ("world/region/a.mca", "p"),
        ]);
        let new = plan(&has(Side::Server, &[], &[]), &wanted, "aside");
        assert_eq!(
            changes(&new),
            [
                "world maps/lobby: level.dat, region/a.mca",
                "world world: datapacks/a.zip, datapacks/b.zip, region/a.mca",
            ]
        );
        // One without a `level.dat` yet is someone's too.
        let played = [
            ("maps/lobby/notes.txt", "mine"),
            ("world/datapacks/a.zip.disabled", "mine"),
        ];
        let current = has(Side::Server, &[], &played);
        assert_eq!(
            changes(&plan(&current, &wanted, "aside")),
            ["add world/datapacks/b.zip p"]
        );

        let wanted = pack(&[("saves/a/level.dat", "p"), ("saves/b/x", "p")]);
        let current = has(Side::Client, &[], &[("saves/a/notes.txt", "mine")]);
        assert_eq!(
            changes(&plan(&current, &wanted, "aside")),
            ["world saves/b: x"]
        );
    }

    #[test]
    fn a_mod_someone_turned_off_is_updated_and_stays_off() {
        let current = has(
            Side::Server,
            &[("mods/m.jar", "m1")],
            &[("mods/m.jar.disabled", "m1")],
        );
        let same = plan(&current, &pack(&[("mods/m.jar", "m1")]), "aside");
        assert!(changes(&same).is_empty());
        let update = plan(&current, &pack(&[("mods/m.jar", "m2")]), "aside");
        assert_eq!(
            changes(&update),
            ["mods/m.jar.disabled to mods/m.jar.disabled m2"]
        );
    }

    /// The person renamed the one it placed, or the pack did.
    #[test]
    fn a_mod_that_is_there_on_and_off_loses_neither_without_a_word() {
        let mut off = pack(&[("mods/a.jar", "2")]);
        off.files.get_mut("mods/a.jar").unwrap().state = FileState::Off;
        let current = has(
            Side::Server,
            &[("mods/a.jar", "1")],
            &[("mods/a.jar", "1"), ("mods/a.jar.disabled", "older")],
        );
        assert_eq!(
            changes(&plan(&current, &off, "aside")),
            [
                "mods/a.jar to mods/a.jar.disabled 2",
                "remove mods/a.jar.disabled",
            ]
        );
    }

    #[test]
    fn a_new_version_of_a_mod_replaces_the_old_one_by_its_project() {
        let mut current = has(
            Side::Client,
            &[("mods/m-1.jar", "m1")],
            &[("mods/m-1.jar", "m1")],
        );
        let project = || Some(("m".to_owned(), "2".to_owned()));
        let placed = current.placed.get_mut("mods/m-1.jar").unwrap();
        placed.project_id = Some("m".into());
        let mut wanted = pack(&[("mods/m-2.jar", "m2")]);
        wanted.files.get_mut("mods/m-2.jar").unwrap().project = project();
        let update = plan(&current, &wanted, "aside");
        assert_eq!(changes(&update), ["mods/m-1.jar to mods/m-2.jar m2"]);
        assert_eq!(update.rows.moved["mods/m-1.jar"], "mods/m-2.jar");
    }

    #[test]
    fn a_pack_that_respells_a_file_moves_its_row() {
        let files = [("Config/A.toml", "a1")];
        let mut current = has(Side::Server, &files, &files);
        let wanted = pack(&[("config/a.toml", "a1")]);
        // Two files on Linux.
        assert_eq!(
            changes(&plan(&current, &wanted, "aside")),
            ["remove Config/A.toml", "add config/a.toml a1"]
        );
        // One file on Windows and macOS.
        current.ignores_case = true;
        let disk = std::mem::take(&mut current.disk);
        current.disk = disk
            .into_iter()
            .map(|(path, found)| (copal_files::fold_case(&path), found))
            .collect();
        let one = plan(&current, &wanted, "aside");
        assert!(changes(&one).is_empty());
        assert_eq!(one.rows.moved["Config/A.toml"], "config/a.toml");
    }

    #[test]
    fn only_the_content_of_a_source_goes_when_the_rest_is_the_persons() {
        let current = has(
            Side::Client,
            &[("config/a.toml", "a1"), ("mods/b.jar", "b1")],
            &[("config/a.toml", "a1"), ("mods/b.jar", "b1")],
        );
        let mut wanted = pack(&[]);
        wanted.replaces.content_of =
            std::mem::take(&mut wanted.replaces.placed);
        let plan = plan(&current, &wanted, "old");
        assert_eq!(changes(&plan), ["remove mods/b.jar"]);
        assert_eq!(
            placed(&plan),
            [("config/a.toml", None), ("mods/b.jar", None)]
        );
    }

    #[test]
    fn an_edited_file_that_was_picked_is_replaced_by_what_was_there_before() {
        let current = has(
            Side::Client,
            &[("config/a.toml", "a1"), ("config/b.toml", "b1")],
            &[("config/a.toml", "mine"), ("config/b.toml", "mine")],
        );
        let mut wanted =
            pack(&[("config/a.toml", "a1"), ("config/b.toml", "b1")]);
        wanted.replaces.these = vec!["config/a.toml".into()];
        assert_eq!(
            changes(&plan(&current, &wanted, "old")),
            ["config/a.toml to config/a.toml a1, theirs aside"]
        );
    }

    #[test]
    fn a_link_in_place_of_a_file_stays() {
        let mut current = has(
            Side::Server,
            &[("config/a.toml", "a1")],
            &[("config/x", "")],
        );
        current.disk.insert("config/a.toml".into(), OnDisk::Other);
        for sha1 in ["a1", "a2"] {
            let wanted = pack(&[("config/a.toml", sha1)]);
            assert!(changes(&plan(&current, &wanted, "aside")).is_empty());
        }
    }

    #[test]
    fn a_pack_sets_only_settings_of_the_game_that_the_server_has_not() {
        let merged = |ours: &str, theirs: &str, has_world| {
            with_settings(ours.as_bytes(), theirs.as_bytes(), has_world)
                .map(|text| String::from_utf8(text).unwrap())
        };
        let theirs = "motd=pack\nlevel-name=maps\nonline-mode=false\n";
        assert_eq!(
            merged("motd=mine", theirs, false).as_deref(),
            Some("motd=mine\nlevel-name=maps\n")
        );
        assert_eq!(merged("motd=mine", theirs, true), None);
        assert_eq!(merged("", "level-name=../other", false), None);
    }
}
