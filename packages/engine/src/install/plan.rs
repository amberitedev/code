//! What an install changes. [`plan`] compares what an instance has ([`Current`]) with what it should
//! have ([`Wanted`]), and touches neither the disk nor the network. A server's pack is the first
//! install that is planned with it.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io::ErrorKind;

use copal_files::{Folder, fold_case};

use ::instances::{
    ContentSourceKind, ProjectType,
    adapters::sqlite::content_rows::TrackedFile,
    addon_files::server_addon_type,
    server_files::{self, PROPERTIES},
};

/// The files an instance has once the install is done.
#[derive(Debug)]
pub(crate) struct Wanted {
    pub files: BTreeMap<String, WantedFile>,
    /// Who brings them. What a pack placed before goes when `files` does not name it.
    pub by: ContentSourceKind,
    /// They are the pack of a share: the share's own file stays over one of them, and none of them
    /// decides how the server runs.
    pub shared: bool,
    /// Puts the pack's files back also where the owner edited one.
    pub repair: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WantedFile {
    pub sha1: String,
    pub source: Source,
    /// Its size in bytes, as the index lists it or the archive holds it.
    pub size: u64,
    /// Its Modrinth project and version, when its download URL names them.
    pub project: Option<(String, String)>,
}

/// Where the pack gets a file from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Source {
    /// `files[n]` of the index.
    Download(usize),
    /// Entry `n` of the pack archive.
    Override(usize),
}

/// What an instance has at the paths a plan asks about.
#[derive(Debug)]
pub(crate) struct Current {
    pub rows: Vec<TrackedFile>,
    /// By [`Current::key`]. A folder is here too, so a plan can tell whether a world is there.
    disk: HashMap<String, OnDisk>,
    level_name: String,
    /// Whether the disk takes `Config/a.toml` and `config/a.toml` for one file.
    ignores_case: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum OnDisk {
    File {
        sha1: String,
        size: u64,
    },
    /// A folder, a link, what cannot be read, or anything in a world, which is not hashed.
    Other,
}

/// What an install does, by path.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Plan {
    pub files: Vec<FileChange>,
    /// The row each path gets, or `None` when it loses the one it has.
    pub rows: BTreeMap<String, Option<TrackedFile>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum FileChange {
    /// Where nothing is: what someone puts there after the plan is theirs. It has no row.
    Add { path: String, file: WantedFile },
    /// Over what is there. `off`: at `<path>.disabled`, because the owner turned it off.
    Write {
        path: String,
        file: WantedFile,
        off: bool,
    },
    /// Adds to the server's `server.properties` what only the one at `entry` of the pack sets.
    FillProperties { entry: usize },
    /// Deletes a file the pack no longer has, on or off, while it is still as its row says.
    Remove(TrackedFile),
}

impl FileChange {
    pub(crate) fn path(&self) -> &str {
        match self {
            Self::Add { path, .. } | Self::Write { path, .. } => path,
            Self::Remove(row) => &row.relative_path,
            Self::FillProperties { .. } => PROPERTIES,
        }
    }

    /// The file it writes, if it does.
    pub(crate) fn writes(&self) -> Option<&WantedFile> {
        match self {
            Self::Add { file, .. } | Self::Write { file, .. } => Some(file),
            Self::FillProperties { .. } | Self::Remove(_) => None,
        }
    }
}

/// A path as the file system compares it.
pub(crate) fn fold(path: &str, ignores_case: bool) -> String {
    if ignores_case {
        fold_case(path)
    } else {
        path.to_owned()
    }
}

/// The name a file has while it is turned off.
pub(crate) fn turned_off(path: &str) -> String {
    format!("{path}.disabled")
}

/// `row` for a file of the pack that its owner edited, which makes it theirs.
pub(crate) fn theirs(
    row: &TrackedFile,
    sha1: String,
    size: u64,
) -> TrackedFile {
    TrackedFile {
        source_kind: ContentSourceKind::Local,
        sha1,
        size,
        ..row.clone()
    }
}

/// The folders `path` is in, outermost first.
fn folders_of(path: &str) -> impl Iterator<Item = &str> {
    path.match_indices('/').map(|(end, _)| &path[..end])
}

impl Current {
    /// Reads what a plan for `wanted` over the server in `folder` asks about.
    pub(crate) fn read(
        folder: &Folder,
        rows: Vec<TrackedFile>,
        wanted: &Wanted,
    ) -> std::io::Result<Self> {
        let mut current = Self {
            rows,
            disk: HashMap::new(),
            level_name: server_files::level_name(folder),
            ignores_case: folder.case_insensitive()?,
        };
        // One behind a link cannot be looked at, and counts as there.
        let is_there = |path: &str| {
            !matches!(
                folder.metadata(path),
                Err(error) if error.kind() == ErrorKind::NotFound
            )
        };
        let placed = current.rows.iter().filter(|row| row.by_pack());
        let paths: BTreeSet<String> = wanted
            .files
            .keys()
            .chain(placed.map(|row| &row.relative_path))
            .cloned()
            .collect();

        let folders: BTreeSet<&str> =
            paths.iter().flat_map(|path| folders_of(path)).collect();
        for path in folders {
            if is_there(path) {
                current.disk.insert(current.key(path), OnDisk::Other);
            }
            let level = format!("{path}/level.dat");
            if folder.exists(&level) {
                current.disk.insert(current.key(&level), OnDisk::Other);
            }
        }
        let brought = current.worlds_in(wanted);
        for file in &paths {
            let in_world = current.world_of(file, &brought).is_some();
            for path in [file.clone(), turned_off(file)] {
                let hashed = if in_world {
                    Ok(None)
                } else {
                    folder.sha1(&path)
                };
                let sha1 = match hashed {
                    // Forgotten, an old mod would stay beside the new one. A wanted file is
                    // written over, or stays when the pack did not change it.
                    Err(error) if !wanted.files.contains_key(file) => {
                        return Err(error);
                    }
                    sha1 => sha1.ok().flatten(),
                };
                let found = match sha1 {
                    Some(sha1) => OnDisk::File {
                        sha1,
                        size: folder
                            .metadata(&path)
                            .map_or(0, |file| file.len()),
                    },
                    None if is_there(&path) => OnDisk::Other,
                    None => continue,
                };
                let is_file = matches!(found, OnDisk::File { .. });
                current.disk.insert(current.key(&path), found);
                if is_file {
                    break;
                }
            }
        }
        Ok(current)
    }

    fn key(&self, path: &str) -> String {
        fold(path, self.ignores_case)
    }

    fn is_there(&self, path: &str) -> bool {
        self.disk.contains_key(&self.key(path))
    }

    /// The file at `path`, or turned off beside it: whether it is off, its SHA-1 and its size.
    fn file(&self, path: &str) -> Option<(bool, &str, u64)> {
        [(false, path.to_owned()), (true, turned_off(path))]
            .into_iter()
            .find_map(|(off, path)| match self.disk.get(&self.key(&path))? {
                OnDisk::File { sha1, size } => Some((off, &**sha1, *size)),
                OnDisk::Other => None,
            })
    }

    /// The folders `wanted` brings a `level.dat` for, by [`Current::key`].
    fn worlds_in(&self, wanted: &Wanted) -> HashSet<String> {
        wanted
            .files
            .keys()
            .filter_map(|path| path.strip_suffix("/level.dat"))
            .map(|world| self.key(world))
            .collect()
    }

    /// The world the file at `path` is in: the one the server runs, with its nether and end, or a
    /// folder with a `level.dat`, there or among the worlds `brought`.
    fn world_of<'a>(
        &self,
        path: &'a str,
        brought: &HashSet<String>,
    ) -> Option<&'a str> {
        folders_of(path).find(|folder| {
            server_files::is_in_level(folder, &self.level_name)
                || brought.contains(&self.key(folder))
                || self.is_there(&format!("{folder}/level.dat"))
        })
    }

    /// Whether a file that is the server's own once it is there, and may be in `world`, is new. A
    /// world that is there only takes a data pack it does not have.
    fn takes_new(&self, path: &str, world: Option<&str>) -> bool {
        match world {
            Some(world) if self.is_there(world) => {
                server_addon_type(path) == Some(ProjectType::DataPack)
                    && !self.is_there(path)
                    && !self.is_there(&turned_off(path))
            }
            Some(_) => true,
            None => !self.is_there(path),
        }
    }
}

/// What gives a server the files of `wanted`. The pack's own files are overwritten, and stay turned
/// off. One its owner edited stays while the pack has no new version of it, and when the pack drops
/// it. A file that is the server's own, or in a world, is placed only where there is none.
pub(crate) fn plan(current: &Current, wanted: &Wanted) -> Plan {
    let rows: HashMap<String, &TrackedFile> = current
        .rows
        .iter()
        .map(|row| (current.key(&row.relative_path), row))
        .collect();
    let brought = current.worlds_in(wanted);
    let is_kept_out = |path: &str| {
        if wanted.shared {
            server_files::is_never_shared(path)
        } else {
            server_files::is_player_list(path)
        }
    };
    let mut plan = Plan::default();

    for (path, want) in &wanted.files {
        let row = rows.get(&current.key(path)).copied();
        if wanted.shared
            && row.is_some_and(|row| {
                row.source_kind == ContentSourceKind::SharedInstance
            })
        {
            continue;
        }
        // The pack spells a file it already placed another way: the row follows the new spelling,
        // and the old one is only forgotten, never deleted, since it is this file.
        if let Some(row) = row.filter(|row| row.relative_path != *path) {
            plan.rows.insert(row.relative_path.clone(), None);
        }
        let world = current.world_of(path, &brought);
        if world.is_some()
            || server_files::is_never_shared(path)
            || server_files::is_server_owned(path, &current.level_name)
        {
            if fold_case(path) == fold_case(PROPERTIES) {
                // One it would download is left out: none of its settings were looked at.
                if let Source::Override(entry) = want.source {
                    plan.files.push(FileChange::FillProperties { entry });
                }
            } else if !is_kept_out(path) && current.takes_new(path, world) {
                plan.files.push(FileChange::Add {
                    path: path.clone(),
                    file: want.clone(),
                });
            }
            if row.is_some() {
                plan.rows.insert(path.clone(), None);
            }
            continue;
        }

        let on_disk = current.file(path);
        // The project a row names stays with the file it was recorded for.
        let known = row.filter(|row| row.sha1 == want.sha1);
        let stays = !wanted.repair && known.is_some_and(TrackedFile::by_pack);
        // Also what could not be read: a link to a file the owner keeps elsewhere is an edit too.
        let is_there =
            current.is_there(path) || current.is_there(&turned_off(path));
        let is_right = (stays && is_there)
            || on_disk.is_some_and(|(_, sha1, _)| sha1 == want.sha1);
        let (project_id, version_id) = match &want.project {
            Some((project, version)) if !is_right => {
                (Some(project.clone()), Some(version.clone()))
            }
            _ => (
                known.and_then(|row| row.project_id.clone()),
                known.and_then(|row| row.version_id.clone()),
            ),
        };
        if !is_right {
            plan.files.push(FileChange::Write {
                path: path.clone(),
                file: want.clone(),
                off: on_disk.is_some_and(|(off, ..)| off),
            });
        }
        let recorded = TrackedFile {
            relative_path: path.clone(),
            source_kind: wanted.by,
            sha1: want.sha1.clone(),
            size: want.size,
            project_id,
            version_id,
        };
        plan.rows.insert(path.clone(), Some(recorded));
    }

    let wanted_keys: HashSet<String> =
        wanted.files.keys().map(|path| current.key(path)).collect();
    for (key, row) in rows {
        if !row.by_pack() || wanted_keys.contains(&key) {
            continue;
        }
        let path = &row.relative_path;
        let is_servers =
            server_files::is_server_owned(path, &current.level_name)
                || current.world_of(path, &brought).is_some();
        let left = match current.file(path).filter(|_| !is_servers) {
            Some((_, sha1, _)) if sha1 == row.sha1 => {
                plan.files.push(FileChange::Remove(row.clone()));
                None
            }
            Some((_, sha1, size)) => Some(theirs(row, sha1.to_owned(), size)),
            None => None,
        };
        plan.rows.insert(path.clone(), left);
    }
    plan.files.sort_by(|a, b| a.path().cmp(b.path()));
    plan
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The source kind of the pack the tests install.
    const KIND: ContentSourceKind = ContentSourceKind::ImportedModpack;

    fn row(
        path: &str,
        source_kind: ContentSourceKind,
        sha1: &str,
    ) -> TrackedFile {
        TrackedFile {
            relative_path: path.into(),
            source_kind,
            sha1: sha1.into(),
            size: 1,
            project_id: None,
            version_id: None,
        }
    }

    fn want(sha1: &str) -> WantedFile {
        WantedFile {
            sha1: sha1.into(),
            source: Source::Download(0),
            size: 1,
            project: None,
        }
    }

    fn write(path: &str, sha1: &str) -> FileChange {
        FileChange::Write {
            path: path.into(),
            file: want(sha1),
            off: false,
        }
    }

    fn add(path: &str, sha1: &str) -> FileChange {
        FileChange::Add {
            path: path.into(),
            file: want(sha1),
        }
    }

    /// The rows of `plan` that are the pack's or their owner's, and the paths that lose theirs.
    fn rows_of(plan: &Plan) -> (Vec<TrackedFile>, Vec<&str>) {
        let gone = plan.rows.iter().filter(|(_, row)| row.is_none());
        (
            plan.rows.values().flatten().cloned().collect(),
            gone.map(|(path, _)| &**path).collect(),
        )
    }

    fn run(
        rows: &[TrackedFile],
        wanted: &[(&str, &str)],
        on_disk: &[(&str, &str)],
    ) -> Plan {
        run_on(rows, wanted, on_disk, false)
    }

    /// As [`run`], on a disk that compares paths without case when `ignores_case`.
    fn run_on(
        rows: &[TrackedFile],
        wanted: &[(&str, &str)],
        on_disk: &[(&str, &str)],
        ignores_case: bool,
    ) -> Plan {
        let mut disk = HashMap::new();
        for (path, sha1) in on_disk {
            for folder in folders_of(path) {
                disk.insert(fold(folder, ignores_case), OnDisk::Other);
            }
            let file = OnDisk::File {
                sha1: (*sha1).into(),
                size: 1,
            };
            disk.insert(fold(path, ignores_case), file);
        }
        let current = Current {
            rows: rows.to_vec(),
            disk,
            level_name: "world".into(),
            ignores_case,
        };
        let files = wanted
            .iter()
            .map(|(path, sha1)| ((*path).to_owned(), want(sha1)))
            .collect();
        let wanted = Wanted {
            files,
            by: KIND,
            shared: false,
            repair: false,
        };
        plan(&current, &wanted)
    }

    #[test]
    fn a_first_install_places_everything_and_records_it_as_the_packs() {
        let plan =
            run(&[], &[("config/a.toml", "a1"), ("mods/m.jar", "m1")], &[]);
        assert_eq!(
            plan.files,
            [write("config/a.toml", "a1"), write("mods/m.jar", "m1")]
        );
        assert_eq!(
            rows_of(&plan).0,
            [
                row("config/a.toml", KIND, "a1"),
                row("mods/m.jar", KIND, "m1")
            ]
        );
    }

    #[test]
    fn an_update_overwrites_an_edited_file_only_when_the_pack_changed_it() {
        let rows = [
            row("config/edited.toml", KIND, "e1"),
            row("config/same.toml", KIND, "s1"),
            row("mods/deleted.jar", KIND, "d1"),
            row("mods/kept.jar", KIND, "k1"),
            row("mods/mine.jar", ContentSourceKind::Local, "x1"),
            row("config/tuned.toml", KIND, "t1"),
        ];
        let plan = run(
            &rows,
            &[
                ("config/edited.toml", "e2"),
                ("config/tuned.toml", "t1"),
                ("config/same.toml", "s2"),
                ("mods/deleted.jar", "d1"),
                ("mods/kept.jar", "k1"),
                ("mods/new.jar", "n1"),
            ],
            &[
                ("config/edited.toml", "owner"),
                ("config/same.toml", "s1"),
                ("config/tuned.toml", "owner"),
                ("mods/kept.jar", "k1"),
                ("mods/mine.jar", "x1"),
            ],
        );
        assert_eq!(
            plan.files,
            [
                write("config/edited.toml", "e2"),
                write("config/same.toml", "s2"),
                write("mods/deleted.jar", "d1"),
                write("mods/new.jar", "n1"),
            ]
        );
        assert_eq!(plan.rows["mods/kept.jar"], Some(rows[3].clone()));
        assert_eq!(plan.rows["config/tuned.toml"], Some(rows[5].clone()));
        assert!(!plan.rows.contains_key("mods/mine.jar"));
    }

    #[test]
    fn a_link_in_place_of_a_file_stays_while_the_pack_did_not_change_it() {
        let current = Current {
            rows: vec![row("config/a.toml", KIND, "a1")],
            disk: HashMap::from([("config/a.toml".into(), OnDisk::Other)]),
            level_name: "world".into(),
            ignores_case: false,
        };
        let plan = |sha1, repair| {
            let wanted = Wanted {
                files: [("config/a.toml".to_owned(), want(sha1))].into(),
                by: KIND,
                shared: false,
                repair,
            };
            plan(&current, &wanted).files
        };
        assert!(plan("a1", false).is_empty());
        assert_eq!(plan("a1", true), [write("config/a.toml", "a1")]);
        assert_eq!(plan("a2", false), [write("config/a.toml", "a2")]);
    }

    #[test]
    fn a_file_nobody_recorded_in_the_packs_way_is_replaced() {
        let wanted = [("config/a.toml", "a1")];
        let over = run(&[], &wanted, &[("config/a.toml", "owner")]);
        assert_eq!(over.files, [write("config/a.toml", "a1")]);
        let same = run(&[], &wanted, &[("config/a.toml", "a1")]);
        assert!(same.files.is_empty());
        assert_eq!(same.rows, over.rows);
    }

    #[test]
    fn the_pack_drops_only_its_own_files_and_leaves_an_edited_one_to_its_owner()
    {
        let rows = [
            row("config/edited.toml", KIND, "e1"),
            row("config/gone.toml", KIND, "g1"),
            row("config/off.toml", KIND, "o1"),
            row("mods/mine.jar", ContentSourceKind::Local, "x1"),
        ];
        let plan = run(
            &rows,
            &[],
            &[
                ("config/edited.toml", "owner"),
                ("config/gone.toml", "g1"),
                ("config/off.toml.disabled", "o1"),
                ("mods/mine.jar", "x1"),
            ],
        );
        assert_eq!(
            plan.files,
            [
                FileChange::Remove(rows[1].clone()),
                FileChange::Remove(rows[2].clone()),
            ]
        );
        let owners =
            row("config/edited.toml", ContentSourceKind::Local, "owner");
        assert_eq!(
            rows_of(&plan),
            (vec![owners], vec!["config/gone.toml", "config/off.toml"])
        );
    }

    #[test]
    fn server_owned_files_are_placed_only_where_none_exists() {
        let plan = run(
            &[],
            &[
                ("server.properties", "p1"),
                ("eula.txt", "b1"),
                ("ops.json", "o1"),
                ("world/level.dat", "w1"),
            ],
            &[("server.properties", "mine"), ("world/level.dat", "mine")],
        );
        assert_eq!(plan.files, [add("eula.txt", "b1")]);
        assert!(plan.rows.is_empty());
    }

    #[test]
    fn a_dropped_file_that_is_the_servers_or_in_a_world_is_only_forgotten() {
        let files = [
            ("eula.txt", "b1"),
            ("lobby/datapacks/a.zip", "a1"),
            ("world/datapacks/b.zip", "b1"),
        ];
        let rows = files.map(|(path, sha1)| row(path, KIND, sha1));
        let mut on_disk = files.to_vec();
        on_disk.push(("lobby/level.dat", "mine"));
        let plan = run(&rows, &[], &on_disk);
        assert!(plan.files.is_empty());
        assert_eq!(
            rows_of(&plan),
            (vec![], files.iter().map(|(path, _)| *path).collect())
        );
    }

    #[test]
    fn a_world_comes_whole_or_not_at_all_but_for_a_new_data_pack() {
        let world = [
            ("maps/lobby/level.dat", "l1"),
            ("maps/lobby/region/r.0.0.mca", "r1"),
            ("world/datapacks/a.zip", "a1"),
            ("world/datapacks/b.zip", "b1"),
            ("world/region/r.0.0.mca", "w1"),
        ];
        let new = run(&[], &world, &[]);
        assert_eq!(new.files, world.map(|(path, sha1)| add(path, sha1)));

        // One without a `level.dat` yet is someone's too.
        let played = [
            ("maps/lobby/notes.txt", "mine"),
            ("world/datapacks/a.zip.disabled", "mine"),
        ];
        let plan = run(&[], &world, &played);
        assert_eq!(plan.files, [add("world/datapacks/b.zip", "b1")]);
    }

    #[test]
    fn a_pack_file_the_owner_disabled_is_updated_and_stays_disabled() {
        let rows = [row("mods/m.jar", KIND, "m1")];
        let disabled = [("mods/m.jar.disabled", "m1")];
        let same = run(&rows, &[("mods/m.jar", "m1")], &disabled);
        assert!(same.files.is_empty());
        assert_eq!(rows_of(&same).0, rows);

        let update = run(&rows, &[("mods/m.jar", "m2")], &disabled);
        assert_eq!(
            update.files,
            [FileChange::Write {
                path: "mods/m.jar".into(),
                file: want("m2"),
                off: true,
            }]
        );
        assert_eq!(rows_of(&update).0, [row("mods/m.jar", KIND, "m2")]);
    }

    #[test]
    fn a_pack_that_respells_a_file_moves_its_row_without_deleting_it() {
        let rows = [row("Config/A.toml", KIND, "a1")];
        let wanted = [("config/a.toml", "a1")];
        let on_disk = [("Config/A.toml", "a1")];
        let moved = (
            vec![row("config/a.toml", KIND, "a1")],
            vec!["Config/A.toml"],
        );
        // One file on Windows and macOS: the row follows the new spelling.
        let one = run_on(&rows, &wanted, &on_disk, true);
        assert!(one.files.is_empty());
        assert_eq!(rows_of(&one), moved);
        // Two files on Linux: the old one goes, the new one is placed.
        let two = run_on(&rows, &wanted, &on_disk, false);
        assert_eq!(
            two.files,
            [
                FileChange::Remove(rows[0].clone()),
                write("config/a.toml", "a1"),
            ]
        );
        assert_eq!(rows_of(&two), moved);
    }
}
