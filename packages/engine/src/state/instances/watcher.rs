use crate::Engine;
use crate::api::instance::CONFIG_DIRECTORY;
use crate::changes;
use crate::feeds::{Feeds, emit_warning};
use crate::state::{
    DirectoryInfo, Instance, InstanceInstallStage, ProjectType,
};
use dashmap::{DashMap, mapref::entry::Entry};
use futures::StreamExt;
use rsfx::FiberMap;
use rsfx::fiber_map::Options;
use rsfx::file_system::{WatchEvent, WatchOptions, WatchStream, watch_with};
use rsfx::sql_sqlite::SqliteClient;
use shared::Side;
use std::collections::{BTreeSet, HashMap};
use std::ffi::OsStr;
use std::future::poll_fn;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Weak};
use std::task::Poll;
use std::time::Duration;
use tokio::sync::mpsc::{Receiver, Sender, channel};

use super::adapters::sqlite::instance_rows;

/// Changes within this time of the first are told together: a save is many of them.
const GATHER: Duration = Duration::from_secs(1);

pub struct FileWatcher {
    /// What watches each instance, by its id.
    watching: FiberMap<String>,
    changes: Sender<Changes>,
    content_syncs: DashMap<String, bool>,
}

/// The watches of one instance. Its folder is watched alone, never what is in it, so a server's
/// world is not. The folders of [`watched_subpaths`] are watched whole while they exist.
struct Watching {
    folder: PathBuf,
    side: Side,
    /// The folder above, only while the instance's own is gone: it tells when that is back.
    above: Option<WatchStream>,
    own: Option<WatchStream>,
    inside: HashMap<&'static str, WatchStream>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Source {
    Above,
    Own,
    Inside(&'static str),
}

type Told = Option<rsfx::file_system::Result<WatchEvent>>;

impl Watching {
    async fn start(folder: PathBuf, side: Side) -> Self {
        let mut watching = Self {
            folder,
            side,
            above: None,
            own: None,
            inside: HashMap::new(),
        };
        watching.open_own().await;
        watching
    }

    /// Watches the instance's folder and what is in it, instead of what had their names before.
    async fn open_own(&mut self) {
        // First, so a folder made while the others are opened is seen.
        self.own = open(&self.folder, false).await;
        self.above = None;
        if self.own.is_none()
            && let Some(above) = self.folder.parent()
        {
            self.above = open(above, false).await;
            // It may have come back just before.
            self.own = open(&self.folder, false).await;
            if self.own.is_some() {
                self.above = None;
            }
        }
        self.inside.clear();
        for name in watched_subpaths(self.side) {
            self.open_inside(name).await;
        }
    }

    async fn open_inside(&mut self, name: &'static str) {
        self.inside.remove(name);
        if let Some(stream) = open(&self.folder.join(name), true).await {
            self.inside.insert(name, stream);
        }
    }

    /// What one of the watches tells next, or `None` when it ended.
    async fn next(&mut self) -> (Source, Told) {
        let own = [
            (Source::Above, &mut self.above),
            (Source::Own, &mut self.own),
        ];
        let mut streams: Vec<_> = own
            .into_iter()
            .filter_map(|(source, stream)| Some((source, stream.as_mut()?)))
            .chain(
                self.inside
                    .iter_mut()
                    .map(|(name, stream)| (Source::Inside(name), stream)),
            )
            .collect();
        poll_fn(|cx| {
            for (source, stream) in &mut streams {
                if let Poll::Ready(told) = stream.poll_next_unpin(cx) {
                    return Poll::Ready((*source, told));
                }
            }
            Poll::Pending
        })
        .await
    }

    /// Notes in `changes` what a watch told, and keeps the watches on the folders that are there.
    async fn follow(
        &mut self,
        source: Source,
        told: Told,
        changes: &mut Changes,
    ) {
        let event = match told {
            Some(Ok(event)) => event,
            Some(Err(error)) => {
                tracing::warn!("Unable to watch an instance's files: {error}");
                return;
            }
            None => {
                match source {
                    Source::Above => self.above = None,
                    Source::Own => self.own = None,
                    Source::Inside(name) => drop(self.inside.remove(name)),
                }
                return;
            }
        };
        let (path, kind) = match event {
            WatchEvent::Create(path) => (path, Kind::Created),
            WatchEvent::Update(path) => (path, Kind::Updated),
            WatchEvent::Remove(path) => (path, Kind::Removed),
            WatchEvent::Rescan => match source {
                Source::Above | Source::Own => {
                    self.open_own().await;
                    return changes.note_all(&self.folder);
                }
                Source::Inside(_) => (PathBuf::new(), Kind::Updated),
            },
        };
        match source {
            Source::Above => {
                let is_back = kind == Kind::Created
                    && self.folder.file_name() == Some(path.as_os_str());
                if is_back {
                    self.open_own().await;
                    changes.note_all(&self.folder);
                }
            }
            Source::Own if path.as_os_str().is_empty() => {
                self.open_own().await;
                changes.note_all(&self.folder);
            }
            Source::Own => {
                // Also when it went: macOS tells last of the removal of one that was made again.
                if kind != Kind::Updated
                    && let Some(name) = self.watched_name(&path)
                {
                    self.open_inside(name).await;
                }
                changes.note(&path, kind);
            }
            Source::Inside(name) => {
                changes.note(&Path::new(name).join(path), kind);
            }
        }
    }

    fn watched_name(&self, path: &Path) -> Option<&'static str> {
        watched_subpaths(self.side).find(|name| path == Path::new(name))
    }
}

/// Watches `folder`, if it is there.
async fn open(folder: &Path, recursive: bool) -> Option<WatchStream> {
    if !tokio::fs::metadata(folder)
        .await
        .is_ok_and(|found| found.is_dir())
    {
        return None;
    }
    match watch_with(folder, WatchOptions { recursive }).await {
        Ok(stream) => Some(stream),
        Err(error) => {
            tracing::error!("Failed to watch {}: {error}", folder.display());
            None
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Created,
    Updated,
    Removed,
}

/// What changed in one instance's folder.
pub(crate) struct Changes {
    instance_id: String,
    side: Side,
    folder: PathBuf,
    /// The files that are content.
    content: bool,
    /// Something else that the content list shows.
    list: bool,
    worlds: bool,
    screenshots: bool,
    crashed: bool,
    /// Worlds whose `level.dat` changed or went.
    touched_worlds: BTreeSet<String>,
    /// The names in the instance's folder that changed or hold a change, except content.
    names: BTreeSet<String>,
}

impl Changes {
    fn new(instance_id: String, side: Side, folder: PathBuf) -> Self {
        Self {
            instance_id,
            side,
            folder,
            content: false,
            list: false,
            worlds: false,
            screenshots: false,
            crashed: false,
            touched_worlds: BTreeSet::new(),
            names: BTreeSet::new(),
        }
    }

    fn is_empty(&self) -> bool {
        let is_noted =
            self.content || self.list || self.worlds || self.screenshots;
        !is_noted && self.names.is_empty()
    }

    /// Notes a change at `path` in the instance's folder. One of a folder that is watched whole
    /// stands for all that is in it.
    fn note(&mut self, path: &Path, kind: Kind) {
        let mut names = path.iter();
        let Some(first) = names.next() else {
            return;
        };
        if content_folders(self.side).any(|folder| first == folder) {
            self.content = true;
            return;
        }
        if let Some(name) = first.to_str() {
            self.names.insert(name.to_owned());
        }
        if first == "servers.dat" {
            self.worlds = true;
        } else if first == "screenshots" {
            self.screenshots = true;
        } else if first == "saves" {
            let world = names.next();
            let is_level = path.file_name() == Some(OsStr::new("level.dat"));
            let is_gone = kind == Kind::Removed && names.next().is_none();
            self.worlds |= world.is_none() || is_level || is_gone;
            // Not one that is gone as a whole: it may only be moved away for a moment.
            if let Some(world) = world
                && is_level
            {
                self.touched_worlds
                    .insert(world.to_string_lossy().into_owned());
            }
        } else if first != CONFIG_DIRECTORY {
            self.list = true;
            self.crashed |= first == "crash-reports"
                && kind == Kind::Created
                && path.extension() == Some(OsStr::new("txt"));
        }
    }

    /// Notes everything in the instance's folder: what changed in it is not known.
    fn note_all(&mut self, folder: &Path) {
        for name in watched_subpaths(self.side) {
            self.note(Path::new(name), Kind::Updated);
        }
        self.worlds = true;
        self.list = true;
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            self.note(Path::new(&entry.file_name()), Kind::Updated);
        }
    }

    async fn tell(self, engine: &Arc<Engine>) {
        let pool = engine.pool();
        let id = &self.instance_id;
        for world in &self.touched_worlds {
            let level = self.folder.join("saves").join(world).join("level.dat");
            if tokio::fs::try_exists(level)
                .await
                .is_ok_and(|exists| !exists)
                && let Err(error) =
                    engine.worlds.forget_singleplayer(id, world).await
            {
                tracing::warn!(
                    "Failed to remove AttachedWorldData for '{world}': {error}"
                );
            }
        }
        if self.crashed {
            crash_task(id.clone(), pool.clone(), engine.feeds.clone());
        }
        if self.worlds {
            changes::worlds(pool, id);
        }
        if self.screenshots {
            changes::screenshots(engine);
        }
        if self.content {
            // Which says that the content changed, once it is in the database.
            queue_content_sync(id.clone(), Arc::clone(engine));
        } else if self.list {
            changes::content(pool, id);
        }
        if self.names.is_empty() {
            changes::files(pool, id);
        } else {
            let names = self.names.into_iter().collect();
            changes::paths(pool, &engine.feeds, id, names);
        }
    }
}

fn queue_content_sync(instance_id: String, state: Arc<Engine>) {
    match state.file_watcher.content_syncs.entry(instance_id.clone()) {
        Entry::Occupied(mut entry) => {
            *entry.get_mut() = true;
            return;
        }
        Entry::Vacant(entry) => {
            entry.insert(false);
        }
    }
    tokio::spawn(async move {
        loop {
            let result: crate::Result<bool> = async {
                let Some(instance) = instance_rows::get_instance_by_id(
                    &instance_id,
                    &state.pool,
                )
                .await?
                else {
                    return Ok(true);
                };
                if matches!(
                    instance.install_stage,
                    InstanceInstallStage::MinecraftInstalling
                        | InstanceInstallStage::PackInstalling
                ) {
                    return Ok(false);
                }
                if let Some(mut queued) =
                    state.file_watcher.content_syncs.get_mut(&instance_id)
                {
                    *queued = false;
                }
                state.content_files.sync_content_files(&instance_id).await?;
                Ok(true)
            }
            .await;
            if matches!(result, Ok(false)) {
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            }
            if let Err(error) = result {
                tracing::warn!(
                    instance_id,
                    "Content reconciliation deferred: {error}"
                );
            }
            changes::content(state.pool(), &instance_id);
            // The listing's read-only marks follow the index this sync just wrote.
            changes::files(state.pool(), &instance_id);
            match state.file_watcher.content_syncs.entry(instance_id.clone()) {
                Entry::Occupied(mut entry) if *entry.get() => {
                    *entry.get_mut() = false
                }
                Entry::Occupied(entry) => {
                    entry.remove();
                    break;
                }
                Entry::Vacant(_) => break,
            }
        }
    });
}

/// A Mac program may have 256 files open unless it asks for more, and notify watches a twelfth as
/// many folders: those of about three instances.
#[cfg(unix)]
fn allow_many_watches() {
    use rustix::process::{Resource, Rlimit, getrlimit, setrlimit};

    // The most that macOS documents for `setrlimit`.
    const OPEN_MAX: u64 = 10240;
    let limit = getrlimit(Resource::Nofile);
    let wanted = limit.maximum.map_or(OPEN_MAX, |most| most.min(OPEN_MAX));
    let is_low = limit.current.is_some_and(|current| current < wanted);
    if !cfg!(target_os = "macos") || !is_low {
        return;
    }
    let raised = Rlimit {
        current: Some(wanted),
        ..limit
    };
    if let Err(error) = setrlimit(Resource::Nofile, raised) {
        tracing::warn!("Only a few instances can be watched: {error}");
    }
}

pub(crate) fn init_watcher() -> (FileWatcher, Receiver<Changes>) {
    #[cfg(unix)]
    allow_many_watches();
    let (changes, told) = channel(1);
    let watcher = FileWatcher {
        watching: FiberMap::new(),
        changes,
        content_syncs: DashMap::new(),
    };
    (watcher, told)
}

/// The loop ends when the engine drops, which drops the watcher and closes `told`.
pub(crate) fn watch_instance_events(
    engine: Weak<Engine>,
    mut told: Receiver<Changes>,
) {
    tokio::spawn(async move {
        while let Some(changes) = told.recv().await {
            let Some(engine) = engine.upgrade() else {
                return;
            };
            changes.tell(&engine).await;
        }
    });
}

pub(crate) async fn watch_instances_init(
    watcher: &FileWatcher,
    dirs: &DirectoryInfo,
    pool: &SqliteClient,
) {
    let Ok(instances) = instance_rows::list_instances(pool).await else {
        return;
    };

    for instance in instances {
        watch_instance_folder(&instance, watcher, dirs).await;
        // It may have been removed since the list was read.
        let row = instance_rows::get_instance_by_id(&instance.id, pool).await;
        if matches!(row, Ok(None)) {
            unwatch_instance_folder(&instance, watcher).await;
        }
    }
}

/// Every change from when this returns is told. An instance that is watched already stays so: a new
/// watch in its place would lose what that one gathered.
pub(crate) async fn watch_instance_folder(
    instance: &Instance,
    watcher: &FileWatcher,
    dirs: &DirectoryInfo,
) {
    let folder = dirs.instances_dir().join(&instance.path);
    let id = instance.id.clone();
    let side = instance.kind.side();
    let mut watching = Watching::start(folder.clone(), side).await;
    let tell = watcher.changes.clone();
    let once = Options {
        only_if_missing: true,
        ..Options::default()
    };
    let watch = async move {
        loop {
            let mut changes = Changes::new(id.clone(), side, folder.clone());
            let (source, told) = watching.next().await;
            watching.follow(source, told, &mut changes).await;
            if changes.is_empty() {
                continue;
            }
            let gathered = tokio::time::sleep(GATHER);
            tokio::pin!(gathered);
            loop {
                let (source, told) = tokio::select! {
                    next = watching.next() => next,
                    () = &mut gathered => break,
                };
                watching.follow(source, told, &mut changes).await;
            }
            if tell.send(changes).await.is_err() {
                return Ok(());
            }
        }
    };
    watcher.watching.run_with(instance.id.clone(), watch, once);
}

/// The folders whose files are content. A server's datapacks are inside its world, which is not
/// watched: it is written all the time while the server runs.
fn content_folders(side: Side) -> impl Iterator<Item = &'static str> {
    let folders: Vec<_> = match side {
        Side::Client => {
            ProjectType::iterator().map(|x| x.get_folder()).collect()
        }
        Side::Server => vec![
            ProjectType::Mod.get_folder(),
            ProjectType::Plugin.get_folder(),
        ],
    };
    folders.into_iter()
}

fn watched_subpaths(side: Side) -> impl Iterator<Item = &'static str> {
    let client_only: &[&str] = match side {
        Side::Client => &["saves", "screenshots"],
        Side::Server => &[],
    };
    content_folders(side)
        .chain(["crash-reports"])
        .chain(client_only.iter().copied())
        .chain([CONFIG_DIRECTORY])
}

pub(crate) async fn unwatch_instance_folder(
    instance: &Instance,
    watcher: &FileWatcher,
) {
    watcher.watching.remove(&instance.id).await;
}

fn crash_task(instance_id: String, pool: SqliteClient, feeds: Feeds) {
    tokio::task::spawn(async move {
        let res = async {
            let Some(instance) =
                instance_rows::get_instance_by_id(&instance_id, &pool).await?
            else {
                return Ok(());
            };

            if instance.install_stage == InstanceInstallStage::Installed {
                emit_warning(&feeds, &format!(
					"Instance {} has crashed! Visit the logs page to see a crash report.",
					instance.name
				))
				.await?;
            }

            Ok::<(), crate::Error>(())
        }
        .await;

        match res {
            Ok(()) => {}
            Err(err) => {
                tracing::warn!("Unable to send crash report to frontend: {err}")
            }
        };
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::instances::adapters::sqlite::content_rows;
    use crate::state::instances::commands::set_instance_install_stage;
    use crate::state::tests::{add_instance, engine, link_dir, write};
    use crate::state::{
        ClientConfig, InstanceKind, LauncherFeatureVersion, ReleaseChannel,
        ServerConfig,
    };

    /// Each invalidation of `key` from now on. The list it opens with is read before this answers.
    async fn invalidations(
        engine: &Engine,
        key: String,
    ) -> impl futures::Stream<Item = ()> + Unpin + use<> {
        let mut read =
            Box::pin(engine.pool.reactive([key], || {
                std::future::ready(Ok::<_, rsfx::Never>(()))
            }));
        futures::StreamExt::next(&mut read).await;
        futures::StreamExt::map(read, drop)
    }

    /// The instance `id`, a player's or a server, in the folder `path`.
    fn instance(kind: InstanceKind, id: &str, path: &str) -> Instance {
        let now = chrono::Utc::now();
        Instance {
            id: id.to_owned(),
            kind,
            path: path.to_owned(),
            applied_content_set_id: None,
            install_stage: InstanceInstallStage::Installed,
            launcher_feature_version: LauncherFeatureVersion::MOST_RECENT,
            update_channel: ReleaseChannel::Release,
            name: id.to_owned(),
            icon_path: None,
            created: now,
            modified: now,
            last_played: None,
            submitted_time_played: 0,
            recent_time_played: 0,
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_content_folder_is_watched_once_it_appears_and_never_made() {
        crate::install_crypto_provider();
        let tmp = tempfile::tempdir().unwrap();
        let engine = engine(tmp.path().to_path_buf()).await;
        add_instance(&engine, "a", "Survival").await;
        let root = engine.directories.instances_dir().join("Survival");
        std::fs::create_dir_all(&root).unwrap();
        let mut synced =
            invalidations(&engine, crate::changes::keys::instance("a")).await;
        let client = InstanceKind::Client(ClientConfig {});
        watch_instance_folder(
            &instance(client, "a", "Survival"),
            &engine.file_watcher,
            &engine.directories,
        )
        .await;
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0);

        tokio::time::timeout(Duration::from_secs(60), async {
            // The folder's own watch sees `mods` appear; a file added to it afterwards is seen
            // only through the watch then attached to it.
            for jar in ["a.jar", "b.jar"] {
                write(&root.join("mods").join(jar));
                let path = format!("mods/{jar}");
                while !content_rows::get_instance_files("a", &engine.pool)
                    .await
                    .unwrap()
                    .iter()
                    .any(|file| file.relative_path == path)
                {
                    futures::StreamExt::next(&mut synced).await;
                }
            }
        })
        .await
        .expect("mods/b.jar was never seen");
    }

    /// The next changes of the instance `id` that `is_right` takes.
    async fn told(
        changes: &mut Receiver<Changes>,
        id: &str,
        is_right: impl Fn(&Changes) -> bool,
    ) {
        let told = async {
            while let Some(changes) = changes.recv().await {
                if changes.instance_id == id && is_right(&changes) {
                    return;
                }
            }
        };
        tokio::time::timeout(Duration::from_secs(60), told)
            .await
            .unwrap_or_else(|_| panic!("{id} was not told"));
    }

    async fn folders(config: &Path, instances: &Path) -> DirectoryInfo {
        let (config, instances) = (config.to_owned(), instances.to_owned());
        DirectoryInfo::init(config, instances, None, None)
            .await
            .unwrap()
    }

    /// A platform can name a change by the real path of a folder watched through a link, as
    /// FSEvents does for a linked data folder.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_linked_data_folder_is_watched_and_a_side_has_its_own_content() {
        let tmp = tempfile::tempdir().unwrap();
        let real = tmp.path().join("real");
        let linked = tmp.path().join("profiles");
        for folder in ["Survival/mods", "srv/plugins"] {
            std::fs::create_dir_all(real.join(folder)).unwrap();
        }
        link_dir(&real, &linked);
        let dirs = folders(&tmp.path().join("app"), &linked).await;
        let (watcher, mut changes) = init_watcher();
        let client = InstanceKind::Client(ClientConfig {});
        let client = instance(client, "client", "Survival");
        let server = InstanceKind::Server(ServerConfig::new(25565));
        let server = instance(server, "server", "srv");
        watch_instance_folder(&client, &watcher, &dirs).await;
        watch_instance_folder(&server, &watcher, &dirs).await;

        write(&real.join("srv/plugins/a.jar"));
        told(&mut changes, "server", |it| it.content).await;
        write(&linked.join("Survival/mods/a.jar"));
        told(&mut changes, "client", |it| it.content).await;
        // A player has no plugins.
        std::fs::create_dir(real.join("Survival/plugins")).unwrap();
        told(&mut changes, "client", |it| it.names.contains("plugins")).await;
    }

    /// As one made while the engine starts, which watches all there are.
    #[tokio::test(flavor = "multi_thread")]
    async fn an_instance_watched_twice_loses_no_change() {
        let tmp = tempfile::tempdir().unwrap();
        let profiles = tmp.path().join("profiles");
        std::fs::create_dir_all(profiles.join("Survival")).unwrap();
        let dirs = folders(&tmp.path().join("app"), &profiles).await;
        let (watcher, mut changes) = init_watcher();
        let client = InstanceKind::Client(ClientConfig {});
        let client = instance(client, "client", "Survival");
        watch_instance_folder(&client, &watcher, &dirs).await;
        write(&profiles.join("Survival/mods/a.jar"));
        watch_instance_folder(&client, &watcher, &dirs).await;
        told(&mut changes, "client", |it| it.content).await;
    }

    /// As an update does that moves files in as one step, and a restore.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_folder_that_went_and_came_back_is_still_watched() {
        /// Follows the watches until `source` told `event`.
        async fn until(
            watching: &mut Watching,
            source: Source,
            event: WatchEvent,
        ) {
            let mut changes =
                Changes::new("a".into(), Side::Client, PathBuf::new());
            let found = async {
                loop {
                    let (from, told) = watching.next().await;
                    let is_it = from == source
                        && matches!(&told, Some(Ok(told)) if *told == event);
                    watching.follow(from, told, &mut changes).await;
                    if is_it {
                        return;
                    }
                }
            };
            tokio::time::timeout(Duration::from_secs(60), found)
                .await
                .unwrap_or_else(|_| {
                    panic!("{source:?} did not tell {event:?}")
                });
        }

        /// Whether a new file in `mods` is told.
        async fn is_watched(watching: &mut Watching, file: String) {
            write(&watching.folder.join("mods").join(&file));
            let made = WatchEvent::Create(file.into());
            until(watching, Source::Inside("mods"), made).await;
        }

        let tmp = tempfile::tempdir().unwrap();
        let folder = tmp.path().join("profiles/Survival");
        let mods = folder.join("mods");
        write(&mods.join("old.jar"));
        let mut watching = Watching::start(folder.clone(), Side::Client).await;
        let gone = || WatchEvent::Remove(PathBuf::new());
        for round in 0..3 {
            let new = tmp.path().join("new");
            write(&new.join("new.jar"));
            std::fs::rename(&mods, tmp.path().join(round.to_string())).unwrap();
            std::fs::rename(&new, &mods).unwrap();
            let made = WatchEvent::Create("mods".into());
            until(&mut watching, Source::Own, made).await;
            is_watched(&mut watching, format!("moved {round}.jar")).await;

            // Back before anyone looked, and then only later.
            std::fs::remove_dir_all(&folder).unwrap();
            write(&mods.join("restored.jar"));
            until(&mut watching, Source::Own, gone()).await;
            is_watched(&mut watching, format!("restored {round}.jar")).await;

            std::fs::remove_dir_all(&folder).unwrap();
            until(&mut watching, Source::Own, gone()).await;
            write(&mods.join("later.jar"));
            let made = WatchEvent::Create("Survival".into());
            until(&mut watching, Source::Above, made).await;
            is_watched(&mut watching, format!("later {round}.jar")).await;
        }
    }

    #[tokio::test]
    async fn a_folder_whose_changes_were_lost_is_read_again() {
        let tmp = tempfile::tempdir().unwrap();
        write(&tmp.path().join("options.txt"));
        let lost = async |source| {
            let mut changes =
                Changes::new("a".into(), Side::Client, tmp.path().into());
            let mut watching =
                Watching::start(tmp.path().into(), Side::Client).await;
            let event = Some(Ok(WatchEvent::Rescan));
            watching.follow(source, event, &mut changes).await;
            changes
        };
        assert!(lost(Source::Inside("mods")).await.content);
        assert!(lost(Source::Inside("saves")).await.worlds);
        assert!(lost(Source::Inside("screenshots")).await.screenshots);
        for source in [Source::Own, Source::Above] {
            let all = lost(source).await;
            assert!(all.content && all.list && all.worlds && all.screenshots);
            assert!(all.names.contains("options.txt"));
            assert!(all.names.contains(CONFIG_DIRECTORY));
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn many_files_at_once_are_all_found() {
        const THREADS: usize = 8;
        const EACH: usize = 250;
        crate::install_crypto_provider();
        let tmp = tempfile::tempdir().unwrap();
        let engine = engine(tmp.path().to_path_buf()).await;
        add_instance(&engine, "a", "Survival").await;
        let mods = engine.directories.instances_dir().join("Survival/mods");
        std::fs::create_dir_all(&mods).unwrap();
        let mut synced =
            invalidations(&engine, crate::changes::keys::instance("a")).await;
        let client = InstanceKind::Client(ClientConfig {});
        watch_instance_folder(
            &instance(client, "a", "Survival"),
            &engine.file_watcher,
            &engine.directories,
        )
        .await;

        std::thread::scope(|scope| {
            for thread in 0..THREADS {
                let mods = &mods;
                scope.spawn(move || {
                    for file in 0..EACH {
                        write(&mods.join(format!("{thread} {file}.jar")));
                    }
                });
            }
        });
        tokio::time::timeout(Duration::from_secs(120), async {
            while content_rows::get_instance_files("a", &engine.pool)
                .await
                .unwrap()
                .len()
                < THREADS * EACH
            {
                futures::StreamExt::next(&mut synced).await;
            }
        })
        .await
        .expect("some files were never seen");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn two_engines_queue_the_same_instance_id_separately() {
        crate::install_crypto_provider();
        let tmp = tempfile::tempdir().unwrap();
        let (a_dir, b_dir) = (tmp.path().join("a"), tmp.path().join("b"));
        write(&b_dir.join("profiles/Survival/mods/b.jar"));

        tokio::time::timeout(Duration::from_secs(60), async {
            let (a, b) = (engine(a_dir).await, engine(b_dir).await);
            add_instance(&a, "same", "Survival").await;
            add_instance(&b, "same", "Survival").await;
            // A's sync keeps its queue entry while the instance installs.
            set_instance_install_stage(
                "same",
                InstanceInstallStage::MinecraftInstalling,
                &a.pool,
            )
            .await
            .unwrap();

            let mut files =
                invalidations(&b, crate::changes::keys::files("same")).await;
            queue_content_sync("same".to_string(), Arc::clone(&a));
            queue_content_sync("same".to_string(), Arc::clone(&b));
            futures::StreamExt::next(&mut files).await;
            assert!(
                !content_rows::get_instance_files("same", &b.pool)
                    .await
                    .unwrap()
                    .is_empty()
            );
        })
        .await
        .expect("the second engine's sync never ran");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_listing_is_read_again_once_the_sync_indexed_it() {
        crate::install_crypto_provider();
        let tmp = tempfile::tempdir().unwrap();
        write(&tmp.path().join("profiles/Survival/mods/a.jar"));
        let engine = engine(tmp.path().to_path_buf()).await;
        add_instance(&engine, "a", "Survival").await;
        let mut files =
            invalidations(&engine, crate::changes::keys::files("a")).await;

        // Nothing watches the folder, so only the sync can say its files changed.
        queue_content_sync("a".to_string(), Arc::clone(&engine));
        tokio::time::timeout(Duration::from_secs(60), async {
            futures::StreamExt::next(&mut files).await;
        })
        .await
        .expect("the sync never said the files changed");
        let files = content_rows::get_instance_files("a", &engine.pool)
            .await
            .unwrap();
        assert!(files.iter().any(|file| file.relative_path == "mods/a.jar"));
    }
}
