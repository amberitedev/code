//! The worlds a modpack, a share, a copy or an import brings. One is placed only where the instance
//! has none by that name, and whole: its files gather in a folder beside the worlds and move in
//! together, last. A world that is there is someone's: no install writes to it, removes it or puts
//! back a copy of it.

use std::collections::btree_map::Entry;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use copal_files::{Folder, patient};

use super::recovery::name_on_disk;
use crate::api::pack::sandboxed_install::{
    instance_dir, instance_metadata, open_folder,
};
use crate::state::instances::adapters::filesystem::server_addon_type;
use crate::state::{Engine, ProjectType};
use crate::util::io::{before_change, sync_files};
use crate::util::server_files;

/// Holds the worlds still being gathered. Minecraft lists a folder only by the `level.dat` directly
/// in it, so it does not show these.
const GATHERING: &str = ".amberite-installing";

/// Where an install puts a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Goes<'a> {
    /// To its own path: it is in no world.
    ToItsPath,
    /// Into this world, which the instance does not have.
    IntoNew(&'a str),
    /// Into a server's world that is there: a data pack it does not have, which is an addon.
    IntoWorld,
    /// Nowhere: its world is there, or the player keeps the file as it is.
    Nowhere,
}

#[derive(Clone)]
pub(crate) struct NewWorlds {
    instance_id: String,
    folder: Arc<Folder>,
    root: PathBuf,
    /// The world a server runs. `None` for a player's instance, whose worlds are all in `saves`.
    level: Option<String>,
    seen: Arc<Mutex<Seen>>,
}

#[derive(Default)]
struct Seen {
    /// Whether each folder of a server is a world, by [`name_on_disk`].
    worlds: HashMap<String, bool>,
    /// The new worlds with files gathered, by [`name_on_disk`].
    gathered: BTreeMap<String, String>,
    /// The files the player keeps, by [`name_on_disk`].
    kept: HashSet<String>,
}

/// The world a player's instance has the file at `path` in: whatever is directly in `saves`.
pub(crate) fn saved_world(path: &str) -> Option<&str> {
    let (saves, inside) = path.split_once('/')?;
    if name_on_disk(saves) != name_on_disk("saves") {
        return None;
    }
    let name = inside.split('/').next()?;
    Some(&path[..saves.len() + 1 + name.len()])
}

/// Whether the player's instance at `root` has a world, or anything else in `saves`. While its first
/// install has not ended that is someone else's: the install's own worlds are still gathering.
pub(crate) async fn has_worlds(root: &Path) -> std::io::Result<bool> {
    let mut saves = match tokio::fs::read_dir(root.join("saves")).await {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(false),
        saves => saves?,
    };
    while let Some(entry) = saves.next_entry().await? {
        let name = entry.file_name();
        // Such as `.DS_Store`. A folder can be a world, whatever its name is.
        let is_hidden_file = name.to_string_lossy().starts_with('.')
            && entry.file_type().await.is_ok_and(|kind| kind.is_file());
        if name != GATHERING && !is_hidden_file {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Deletes the worlds still gathering in the player's instance at `root`.
pub(crate) fn forget_gathered(root: &Path) -> std::io::Result<()> {
    Folder::open(root)?.remove(&format!("saves/{GATHERING}"))
}

/// The folder beside `world` that new worlds gather in.
fn gathering(world: &str) -> String {
    match world.rsplit_once('/') {
        Some((parent, _)) => format!("{parent}/{GATHERING}"),
        None => GATHERING.to_owned(),
    }
}

/// Where the files of the new `world` gather.
fn gathered(world: &str) -> String {
    let name = world.rsplit('/').next().unwrap_or(world);
    format!("{}/{name}", gathering(world))
}

impl NewWorlds {
    pub(crate) async fn of(
        state: &Engine,
        instance_id: &str,
    ) -> crate::Result<Self> {
        let metadata = instance_metadata(state, instance_id).await?;
        let root = instance_dir(state, &metadata);
        let folder = open_folder(&root).await?;
        let level = metadata
            .instance
            .kind
            .is_server()
            .then(|| server_files::level_name(&folder));
        Ok(Self {
            instance_id: instance_id.to_owned(),
            folder,
            root,
            level,
            seen: Arc::default(),
        })
    }

    pub(crate) fn side(&self) -> shared::Side {
        match self.level {
            Some(_) => shared::Side::Server,
            None => shared::Side::Client,
        }
    }

    fn seen(&self) -> MutexGuard<'_, Seen> {
        self.seen.lock().expect("not poisoned")
    }

    /// Learns of the worlds among the `paths` an install brings, before it asks about any of them.
    pub(crate) fn brings<'a>(&self, paths: impl IntoIterator<Item = &'a str>) {
        let mut seen = self.seen();
        for path in paths {
            if let Some((world, "level.dat")) = path.rsplit_once('/') {
                seen.worlds.insert(name_on_disk(world), true);
            }
        }
    }

    /// Leaves the files at `paths` as they are, whatever a pack has there. A world stays whole or
    /// away, so this is not for the files of one.
    pub(crate) fn keep<'a>(&self, paths: impl IntoIterator<Item = &'a str>) {
        self.seen().kept.extend(paths.into_iter().map(name_on_disk));
    }

    pub(crate) fn keeps(&self, path: &str) -> bool {
        self.world_of(path).is_none()
            && self.seen().kept.contains(&name_on_disk(path))
    }

    /// The world the file at `path` is in. A server's are the one it runs, with its nether and end,
    /// and every folder with a `level.dat`.
    pub(crate) fn world_of<'a>(&self, path: &'a str) -> Option<&'a str> {
        let Some(level) = &self.level else {
            return saved_world(path);
        };
        path.match_indices('/')
            .map(|(end, _)| &path[..end])
            .find(|folder| {
                server_files::is_in_level(folder, level)
                    || *self
                        .seen()
                        .worlds
                        .entry(name_on_disk(folder))
                        .or_insert_with(|| {
                            self.folder.exists(&format!("{folder}/level.dat"))
                        })
            })
    }

    /// Whether anything is at `world`. One behind a link cannot be looked at, and counts as there.
    fn is_there(&self, world: &str) -> bool {
        !matches!(
            self.folder.metadata(world),
            Err(error) if error.kind() == ErrorKind::NotFound
        )
    }

    pub(crate) fn goes<'a>(&self, path: &'a str) -> Goes<'a> {
        let Some(world) = self.world_of(path) else {
            return if self.keeps(path) {
                Goes::Nowhere
            } else {
                Goes::ToItsPath
            };
        };
        if !self.is_there(world) {
            return Goes::IntoNew(world);
        }
        let is_new_data_pack = self.level.is_some()
            && server_addon_type(path) == Some(ProjectType::DataPack)
            && !self.is_there(path)
            && !self.is_there(&format!("{path}.disabled"));
        if is_new_data_pack {
            Goes::IntoWorld
        } else {
            Goes::Nowhere
        }
    }

    /// The path to write the file for `path` at, or `None` to leave it out.
    pub(crate) fn target(&self, path: &str) -> crate::Result<Option<String>> {
        let world = match self.goes(path) {
            Goes::ToItsPath | Goes::IntoWorld => {
                return Ok(Some(path.to_owned()));
            }
            Goes::Nowhere => return Ok(None),
            Goes::IntoNew(world) => world,
        };
        let gathered = gathered(world);
        let mut seen = self.seen();
        if let Entry::Vacant(new) = seen.gathered.entry(name_on_disk(world)) {
            // An install that stopped may have left some of it.
            before_change();
            self.folder.remove(&gathered)?;
            new.insert(world.to_owned());
        }
        Ok(Some(format!("{gathered}{}", &path[world.len()..])))
    }

    /// The path a backup holds for an install that writes `path`, so undoing it removes what was
    /// gathered and leaves every world alone.
    pub(crate) fn undone(&self, path: &str) -> Option<String> {
        match self.goes(path) {
            Goes::ToItsPath | Goes::IntoWorld => Some(path.to_owned()),
            Goes::IntoNew(world) => Some(gathering(world)),
            Goes::Nowhere => None,
        }
    }

    /// Moves in the gathered worlds, once all their files are placed.
    pub(crate) async fn move_in(&self, state: &Engine) -> crate::Result<()> {
        self.move_in_gathered().await?;
        crate::changes::worlds(&state.pool, &self.instance_id);
        Ok(())
    }

    async fn move_in_gathered(&self) -> crate::Result<()> {
        let mut new = std::mem::take(&mut self.seen().gathered);
        new.retain(|_, world| self.folder.exists(&gathered(world)));
        // Or a power cut could leave a world with empty files.
        let root = self.root.clone();
        let paths: Vec<_> = new
            .values()
            .map(|world| root.join(gathered(world)))
            .collect();
        tokio::task::spawn_blocking(move || sync_files(&root, &paths))
            .await??;
        // Without waiting in between, so a cancel comes before all of them or after. And on this
        // task: another thread would still move one after a cancel, while the undo is deleting it.
        for world in new.values() {
            self.move_in_one(world, &gathered(world))?;
        }
        // One that stopped right after its last world left the folder.
        for beside in ["saves/", ""] {
            let _ = self.folder.remove_empty_dir(&gathering(beside));
        }
        Ok(())
    }

    fn move_in_one(&self, world: &str, gathered: &str) -> std::io::Result<()> {
        before_change();
        if self.is_there(world) {
            self.folder.remove(gathered)?;
        } else {
            patient(world, || self.folder.rename(gathered, world))?;
            self.folder.sync_beside(world)?;
        }
        before_change();
        let _ = self.folder.remove_empty_dir(&gathering(world));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Instance(tempfile::TempDir);

    impl Instance {
        fn new() -> Self {
            Self(tempfile::tempdir().unwrap())
        }

        fn worlds(&self, level: Option<&str>) -> NewWorlds {
            let root = self.0.path().to_owned();
            let folder = Arc::new(Folder::open(&root).unwrap());
            NewWorlds {
                instance_id: String::new(),
                folder,
                root,
                level: level.map(str::to_owned),
                seen: Arc::default(),
            }
        }

        fn write(&self, path: &str, text: &str) {
            let path = self.0.path().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }

        fn read(&self, path: &str) -> Option<String> {
            std::fs::read_to_string(self.0.path().join(path)).ok()
        }

        /// Writes `text` where an install puts the file for `path`.
        fn place(&self, worlds: &NewWorlds, path: &str, text: &str) {
            self.write(&worlds.target(path).unwrap().unwrap(), text);
        }
    }

    #[tokio::test]
    async fn a_new_world_is_there_only_once_all_of_it_is() {
        const LEVEL: &str = "saves/Lobby/level.dat";
        const REGION: &str = "saves/Lobby/region/r.0.0.mca";
        let instance = Instance::new();
        let stopped = instance.worlds(None);
        instance.place(&stopped, LEVEL, "half");
        instance.place(&stopped, "saves/Lobby/old.txt", "half");
        assert!(!instance.0.path().join("saves/Lobby").exists());

        let retried = instance.worlds(None);
        instance.place(&retried, LEVEL, "whole");
        instance.place(&retried, REGION, "whole");
        assert!(!instance.0.path().join("saves/Lobby").exists());
        retried.move_in_gathered().await.unwrap();
        assert_eq!(instance.read(LEVEL).as_deref(), Some("whole"));
        assert_eq!(instance.read(REGION).as_deref(), Some("whole"));
        assert_eq!(instance.read("saves/Lobby/old.txt"), None);
        let saves = std::fs::read_dir(instance.0.path().join("saves")).unwrap();
        assert_eq!(saves.count(), 1, "nothing is left beside the world");
    }

    /// A copy of a world keeps the marks of its files, such as those of a `.git` folder.
    #[tokio::test]
    async fn a_world_with_a_read_only_file_is_gathered_again_and_moved_in() {
        const LEVEL: &str = "saves/Lobby/level.dat";
        let instance = Instance::new();
        let mut last = None;
        for _ in 0..2 {
            let worlds = instance.worlds(None);
            instance.place(&worlds, LEVEL, "whole");
            let path = instance.0.path().join(gathered("saves/Lobby"));
            let file = path.join("level.dat");
            let mut access = std::fs::metadata(&file).unwrap().permissions();
            access.set_readonly(true);
            std::fs::set_permissions(&file, access).unwrap();
            last = Some(worlds);
        }
        last.unwrap().move_in_gathered().await.unwrap();
        assert_eq!(instance.read(LEVEL).as_deref(), Some("whole"));
    }

    #[tokio::test]
    async fn a_world_made_while_one_was_gathered_is_kept() {
        const LEVEL: &str = "saves/Lobby/level.dat";
        let instance = Instance::new();
        let worlds = instance.worlds(None);
        instance.place(&worlds, LEVEL, "pack");
        instance.write(LEVEL, "mine");
        assert_eq!(worlds.target(LEVEL).unwrap(), None);
        worlds.move_in_gathered().await.unwrap();
        assert_eq!(instance.read(LEVEL).as_deref(), Some("mine"));
    }

    #[test]
    fn worlds_behind_a_link_are_left_alone() {
        let instance = Instance::new();
        let elsewhere = tempfile::tempdir().unwrap();
        crate::state::tests::link_dir(
            elsewhere.path(),
            &instance.0.path().join("saves"),
        );
        let worlds = instance.worlds(None);
        assert_eq!(worlds.goes("saves/New/level.dat"), Goes::Nowhere);
    }

    #[test]
    fn a_server_has_a_world_wherever_a_level_dat_is() {
        let instance = Instance::new();
        for path in [
            "world/level.dat",
            "lobby/level.dat",
            "lobby/datapacks/off.zip.disabled",
            "maps/arena/level.dat",
        ] {
            instance.write(path, "mine");
        }
        let worlds = instance.worlds(Some("world"));
        worlds.brings(["creative/level.dat", "creative/region/a.mca"]);
        for (path, goes) in [
            ("config/a.toml", Goes::ToItsPath),
            ("saves/a.txt", Goes::ToItsPath),
            ("maps/readme.txt", Goes::ToItsPath),
            ("world/region/a.mca", Goes::Nowhere),
            ("lobby/region/a.mca", Goes::Nowhere),
            ("maps/arena/region/a.mca", Goes::Nowhere),
            ("lobby/datapacks/new.zip", Goes::IntoWorld),
            ("lobby/datapacks/off.zip", Goes::Nowhere),
            ("world_nether/DIM-1/a.mca", Goes::IntoNew("world_nether")),
            ("creative/region/a.mca", Goes::IntoNew("creative")),
        ] {
            assert_eq!(worlds.goes(path), goes, "{path}");
        }
        assert_eq!(
            worlds.undone("creative/region/a.mca").as_deref(),
            Some(GATHERING)
        );
        assert_eq!(worlds.undone("lobby/level.dat"), None);
    }
}
