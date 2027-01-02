//! What takes up space on the Core's disk, measured when asked: each server's world, other files
//! and backups, the engine's content store (game files and Java too), and the sharing store.
//! The content store's own settings are the engine's (`CleanStore`, `SetStoreCacheLimit`).

use std::{
    collections::{HashMap, HashSet},
    io,
    path::Path,
    sync::{Arc, Mutex},
};

use futures::{
    FutureExt as _,
    future::{BoxFuture, Shared},
};
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};
use walkdir::WalkDir;

use super::{Core, die, unary};
use crate::{
    CoreRpcs,
    access::at,
    backups::records::{self, State as BackupState},
    core_rpcs::{
        GetDiskUsage, GetDiskUsageError, GetServerStorage,
        GetServerStorageError, GetServerStorageSuccess,
    },
    daemon::paths::Paths,
    servers::server_rows,
};

rsfx::import!({ DiskUsage, ServerUsage } from "@amberite/contracts/core");
rsfx::import!({ StoreUsage } from "@amberite/contracts/engine");

/// Backups made longer ago than this are old.
pub const OLD_BACKUP_DAYS: i64 = 30;

/// The backups `storage clean` offers to remove: made over `OLD_BACKUP_DAYS` before `now`,
/// except the newest, so a server left off for months keeps one. `made` is in Unix seconds.
pub fn old_backups<T>(
    backups: &[T],
    made: impl Fn(&T) -> i64,
    now: i64,
) -> Vec<&T> {
    let newest = backups.iter().map(&made).max();
    backups
        .iter()
        .filter(|backup| {
            let at = made(backup);
            now - at > OLD_BACKUP_DAYS * 24 * 3600 && Some(at) != newest
        })
        .collect()
}

/// One server as the database knows it, to measure on disk.
struct Server {
    id: String,
    name: String,
    /// Files the content store placed in its folder, relative to it.
    linked: HashSet<String>,
    /// Its finished backups: their ids and when each was made, in Unix seconds.
    backups: Vec<(String, i64)>,
}

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    unary!(builder, core, [get_disk_usage, get_server_storage])
}

type Measure = Shared<BoxFuture<'static, Result<u64, String>>>;

/// The servers that are measured now.
#[derive(Clone, Default)]
pub struct Measures(Arc<Mutex<HashMap<String, Measure>>>);

impl Measures {
    /// What `measure` finds, or the one of `server` that already runs. It runs to its end when
    /// nobody waits any more, as reading a disk cannot be stopped halfway.
    fn join(
        &self,
        server: &str,
        measure: impl Future<Output = Result<u64, String>> + Send + 'static,
    ) -> Measure {
        let mut running = self.0.lock().expect("not poisoned");
        if let Some(measure) = running.get(server) {
            return measure.clone();
        }
        let (measures, id) = (self.clone(), server.to_owned());
        let task = tokio::spawn(async move {
            let found = measure.await;
            measures.0.lock().expect("not poisoned").remove(&id);
            found
        });
        let measure = task
            .map(|found| found.unwrap_or_else(|error| Err(error.to_string())))
            .boxed()
            .shared();
        running.insert(server.to_owned(), measure.clone());
        measure
    }
}

impl Core {
    /// Measures the data folder now, which takes a while on a big one.
    async fn get_disk_usage(
        &self,
        _: GetDiskUsage,
        call: RpcContext,
    ) -> Result<DiskUsage, Failure<GetDiskUsageError>> {
        self.owner(&call).await?;
        let mut servers = Vec::new();
        for server in server_rows::list(&self.db, &self.engine)
            .await
            .map_err(die)?
        {
            let linked = self
                .engine
                .files
                .store_paths(&server.id)
                .await
                .map_err(die)?;
            let backups = records::backups(&self.db, &server.id)
                .await
                .map_err(die)?
                .into_iter()
                .filter(|backup| backup.state == BackupState::Done)
                .map(|backup| (backup.id, backup.created_at))
                .collect();
            servers.push(Server {
                id: server.id,
                name: server.name,
                linked,
                backups,
            });
        }
        let store = engine::settings::store_usage(&self.engine)
            .await
            .map_err(die)?;
        let content = StoreUsage {
            unique_bytes: store.unique_bytes,
            shared_bytes: store.shared_bytes,
            unused_cache_bytes: store.unused_cache_bytes,
            estimated_saved_bytes: store.estimated_saved_bytes,
            private_copy_bytes: store.private_copy_bytes,
            cache_limit_bytes: store.cache_limit_bytes,
        };
        let paths = self.servers.paths().clone();
        let now = chrono::Utc::now().timestamp();
        tokio::task::spawn_blocking(move || {
            usage(&paths, servers, content, now)
        })
        .await
        .map_err(die)?
        .map_err(die)
    }

    async fn get_server_storage(
        &self,
        GetServerStorage { server_id }: GetServerStorage,
        call: RpcContext,
    ) -> Result<GetServerStorageSuccess, Failure<GetServerStorageError>> {
        self.on_server(&call, &server_id).await?;
        let (engine, folder) = (
            Arc::clone(&self.engine),
            self.servers.paths().server(&server_id),
        );
        let id = server_id.clone();
        self.measures
            .join(&server_id, async move {
                let linked = engine
                    .files
                    .store_paths(&id)
                    .await
                    .map_err(|error| format!("{error:#}"))?;
                tokio::task::spawn_blocking(move || {
                    folder_usage(&folder, &linked)
                })
                .await
                .map_err(|error| error.to_string())?
                .map(|(world, other_files)| world + other_files)
                .map_err(|error| error.to_string())
            })
            .await
            .map(GetServerStorageSuccess)
            .map_err(die)
    }
}

/// The size of the disk that holds `path`, and its bytes this account may still write.
pub fn space(path: &Path) -> io::Result<(u64, u64)> {
    let stats = fs4::statvfs(path)?;
    Ok((stats.total_space(), stats.available_space()))
}

/// Measure the data folder at `now`, in Unix seconds.
fn usage(
    paths: &Paths,
    servers: Vec<Server>,
    content: StoreUsage,
    now: i64,
) -> io::Result<DiskUsage> {
    let (total, free) = space(paths.root())?;
    Ok(DiskUsage {
        total,
        free,
        servers: servers
            .into_iter()
            .map(|server| server_usage(paths, server, now))
            .collect::<io::Result<_>>()?,
        content,
        shared: size(&paths.store())?,
    })
}

/// The bytes of a server's world, and of the rest of its `folder` without what it links to.
fn folder_usage(
    folder: &Path,
    linked: &HashSet<String>,
) -> io::Result<(u64, u64)> {
    let level = instances::server_files::level_name_at(folder);
    let worlds = [format!("{level}_nether"), format!("{level}_the_end"), level];
    let (mut world, mut other_files) = (0, 0);
    each_file(folder, |path, bytes| {
        let relative = path.strip_prefix(folder).unwrap_or(path);
        let parts: Vec<_> = relative
            .components()
            .map(|part| part.as_os_str().to_string_lossy())
            .collect();
        if linked.contains(&parts.join("/")) {
            return;
        }
        match parts.first() {
            Some(top)
                if parts.len() > 1 && worlds.contains(&top.to_string()) =>
            {
                world += bytes;
            }
            _ => other_files += bytes,
        }
    })?;
    Ok((world, other_files))
}

fn server_usage(
    paths: &Paths,
    server: Server,
    now: i64,
) -> io::Result<ServerUsage> {
    let (world, other_files) =
        folder_usage(&paths.server(&server.id), &server.linked)?;
    let old = old_backups(&server.backups, |(_, at)| *at, now);
    let old_bytes = old
        .iter()
        .map(|(backup, _)| file_size(&paths.backup(&server.id, backup)))
        .sum::<io::Result<u64>>()?;
    let old_backup_ids =
        old.into_iter().map(|(backup, _)| backup.clone()).collect();
    Ok(ServerUsage {
        world,
        other_files,
        backups: size(&paths.backups().join(&server.id))?,
        backup_count: count(server.backups.len()),
        oldest_backup: server
            .backups
            .iter()
            .map(|(_, created_at)| *created_at)
            .min()
            .map(|made| at(made).into()),
        old_backups: old_bytes,
        old_backup_ids,
        id: server.id,
        name: server.name,
    })
}

fn count(n: usize) -> u64 {
    n as u64
}

/// The bytes of every file under `path`, without following links.
fn size(path: &Path) -> io::Result<u64> {
    let mut bytes = 0;
    each_file(path, |_, len| bytes += len)?;
    Ok(bytes)
}

fn file_size(path: &Path) -> io::Result<u64> {
    match std::fs::metadata(path) {
        Ok(metadata) => Ok(metadata.len()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(0),
        Err(error) => Err(error),
    }
}

/// Call `each` with the path and bytes of every file under `path`, without following links. What
/// is missing counts as nothing: a folder never made, or a file a running server removed while
/// this looked. Anything else that cannot be read is an error, not a smaller number.
fn each_file(path: &Path, mut each: impl FnMut(&Path, u64)) -> io::Result<()> {
    for entry in WalkDir::new(path) {
        let (entry, metadata) = match entry.and_then(|entry| {
            entry.metadata().map(|metadata| (entry, metadata))
        }) {
            Ok(found) => found,
            Err(error) => match error.io_error().map(io::Error::kind) {
                Some(io::ErrorKind::NotFound) => continue,
                _ => return Err(error.into()),
            },
        };
        if metadata.is_file() {
            each(entry.path(), metadata.len());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    const DAY: i64 = 24 * 3600;

    fn content() -> StoreUsage {
        StoreUsage {
            unique_bytes: 0,
            shared_bytes: 0,
            unused_cache_bytes: 0,
            estimated_saved_bytes: 0,
            private_copy_bytes: 0,
            cache_limit_bytes: 0,
        }
    }

    fn write(path: &Path, bytes: usize) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, vec![0; bytes]).unwrap();
    }

    #[test]
    fn linked_content_counts_in_the_store_only_and_worlds_apart() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(dir.path());
        let server = paths.server("a");
        let object = paths.engine().join("files/ab/mod");
        write(&object, 1000);
        fs::create_dir_all(server.join("mods")).unwrap();
        fs::hard_link(&object, server.join("mods/linked.jar")).unwrap();
        write(&server.join("mods/own.jar"), 7);
        fs::write(server.join("server.properties"), "level-name=smp\n")
            .unwrap();
        write(&server.join("smp/level.dat"), 100);
        write(&server.join("smp_nether/DIM-1/r.0.0.mca"), 30);
        write(&server.join("smp_the_end/DIM1/r.0.0.mca"), 5);
        write(&server.join("world/level.dat"), 3);
        write(&server.join("smp.txt"), 2);
        let servers = vec![Server {
            id: "a".into(),
            name: "SMP".into(),
            linked: HashSet::from(["mods/linked.jar".into()]),
            backups: Vec::new(),
        }];

        let usage = usage(&paths, servers, content(), 0).unwrap();
        let server = &usage.servers[0];
        assert_eq!(server.world, 135);
        assert_eq!(server.other_files, 7 + 15 + 3 + 2);
        assert!(usage.total >= usage.free && usage.free > 0);
    }

    #[tokio::test]
    async fn a_server_is_measured_once_at_a_time() {
        let measures = Measures::default();
        let (end, ended) = tokio::sync::oneshot::channel();
        let first = measures.join("a", async move { Ok(ended.await.unwrap()) });
        let second = measures.join("a", async { Ok(2) });
        assert_eq!(measures.join("b", async { Ok(3) }).await, Ok(3));
        end.send(1).unwrap();
        assert_eq!((first.await, second.await), (Ok(1), Ok(1)));
        assert_eq!(measures.join("a", async { Ok(4) }).await, Ok(4));
    }

    #[test]
    fn the_newest_backup_is_never_old() {
        let now = 100 * DAY;
        let made = |at: &i64| *at;
        assert_eq!(
            old_backups(&[now - 40 * DAY, now - 31 * DAY], made, now),
            [&(now - 40 * DAY)]
        );
        assert!(old_backups(&[now - 31 * DAY], made, now).is_empty());
        assert!(old_backups(&[now - 29 * DAY], made, now).is_empty());
    }

    #[test]
    fn backups_older_than_30_days_are_counted_apart() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(dir.path());
        write(&paths.backup("a", "old"), 30);
        write(&paths.backup("a", "new"), 20);
        write(&paths.backups().join("a/next.zip.part"), 5);
        let now = 100 * DAY;
        let servers = vec![Server {
            id: "a".into(),
            name: "SMP".into(),
            linked: HashSet::new(),
            backups: vec![
                ("new".into(), now - DAY),
                ("old".into(), now - 31 * DAY),
            ],
        }];

        let server = usage(&paths, servers, content(), now)
            .unwrap()
            .servers
            .remove(0);
        assert_eq!(
            server,
            ServerUsage {
                id: "a".into(),
                name: "SMP".into(),
                world: 0,
                other_files: 0,
                backups: 55,
                backup_count: 2,
                oldest_backup: Some(at(now - 31 * DAY).into()),
                old_backups: 30,
                old_backup_ids: vec!["old".into()],
            }
        );
    }
}
