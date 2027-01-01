//! Gets every file of a plan onto this PC, before anything in the instance changes.
#![allow(dead_code, reason = "the installs move over one by one")]

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::future::Future;
use std::io;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};

use ::instances::apply::{Bytes, FileChange, NewWorld, Plan, Ready};
use anyhow::bail;
use copal_library::Sha512;
use futures::future::BoxFuture;
use futures::{FutureExt, StreamExt, TryStreamExt};
use shared::disk::label;
use tempfile::TempPath;
use tokio::io::{AsyncRead, AsyncReadExt};

use crate::install::wanted::{Source, WantedFile};
use crate::install::{
    InstallProgress, InstallProgressSecondary, SharedInstanceExternalFileData,
};
use crate::state::Instance;
use crate::state::content_store::{ContentStore, StoredFileHandle};
use crate::util::content_hash::{copy_and_hash, hash_file, sha1_file_async};
use crate::util::disk_room;
use crate::util::fetch::{
    DownloadMeta, PackHash, fetch_file_mirrors_in, fetch_pack_file,
};
use crate::{Engine, ErrorKind};

/// The kind of owner that holds what an install got, by the instance's id. The install lets go of it
/// (`ContentStore::release`) once it is over or given up, and not before the rows of the instance
/// hold the files.
pub(crate) const OWNER_KIND: &str = "instance";

const AT_ONCE: usize = 10;

/// Reports the files that are downloaded, and their bytes.
pub(crate) type Report<'a> = &'a (dyn Fn(InstallProgress) + Send + Sync);

#[derive(Debug, thiserror::Error)]
pub(crate) enum ReadyError {
    #[error(
        "There is not enough room on the disk of {}: this needs about {} and {} can be used.",
        folder.display(), label(*needed), label(*room)
    )]
    NoRoom {
        folder: PathBuf,
        needed: u64,
        room: u64,
    },
    #[error("{0} is no longer in the instance, and there is nowhere to get it")]
    Gone(String),
    #[error("the saved copy of {0} is damaged")]
    Damaged(String),
    #[error("the modpack's file is missing or damaged")]
    NoPack(Sha512),
    #[error("the modpack has no {0}")]
    NotInPack(String),
}

/// A plan needs a file that was not got ready, as when the instance changed since.
#[derive(Debug, PartialEq, Eq, thiserror::Error)]
#[error("{0} is not downloaded yet")]
pub(crate) struct NotReady(pub String);

/// The files an install got, by SHA-1. The library keeps those it downloaded until the install is over.
#[derive(Debug, Default)]
pub(crate) struct ReadyFiles(HashMap<String, Ready>);

impl ReadyFiles {
    /// `plan` with the files that are here. It may be a later plan than the one they were got for.
    pub(crate) fn fill(
        &self,
        plan: Plan<WantedFile>,
    ) -> Result<Plan, NotReady> {
        let files = plan.files.into_iter().map(|change| {
            Ok(match change {
                FileChange::Add { path, file } => FileChange::Add {
                    file: self.take(&path, file)?,
                    path,
                },
                FileChange::Replace {
                    path,
                    file,
                    moved_from,
                    old,
                } => FileChange::Replace {
                    file: self.take(&path, file)?,
                    path,
                    moved_from,
                    old,
                },
                FileChange::Remove { path, old } => {
                    FileChange::Remove { path, old }
                }
                FileChange::Switch { path, on } => {
                    FileChange::Switch { path, on }
                }
            })
        });
        let worlds = plan.worlds.into_iter().map(|world| {
            let NewWorld { folder, files } = world;
            let files = files
                .into_iter()
                .map(|(path, file)| {
                    let file = self.take(&format!("{folder}/{path}"), file)?;
                    Ok((path, file))
                })
                .collect::<Result<_, NotReady>>()?;
            Ok(NewWorld { folder, files })
        });
        Ok(Plan {
            files: files.collect::<Result<_, NotReady>>()?,
            worlds: worlds.collect::<Result<_, NotReady>>()?,
            rows: plan.rows,
        })
    }

    fn take(&self, path: &str, file: WantedFile) -> Result<Ready, NotReady> {
        if let Source::Text(text) = file.from {
            return Ok(Ready {
                size: text.len() as u64,
                from: Bytes::Text(text),
                sha1: file.sha1,
            });
        }
        self.0
            .get(&file.sha1)
            .cloned()
            .ok_or_else(|| NotReady(path.to_owned()))
    }

    fn add(&mut self, sha1: &str, from: Bytes, size: u64) {
        let sha1 = sha1.to_owned();
        self.0.insert(sha1.clone(), Ready { from, sha1, size });
    }

    fn add_stored(
        &mut self,
        sha1: &str,
        stored: &StoredFileHandle,
    ) -> crate::Result<()> {
        let from = Bytes::Library(stored.sha512.parse()?);
        self.add(sha1, from, stored.size());
        Ok(())
    }
}

/// Every file `plan` places, with its path in the instance. One in a world has its path in there.
fn placed(
    plan: &Plan<WantedFile>,
) -> impl Iterator<Item = (&str, &WantedFile)> {
    let changed = plan.files.iter().filter_map(|change| match change {
        FileChange::Add { path, file }
        | FileChange::Replace { path, file, .. } => Some((path, file)),
        FileChange::Remove { .. } | FileChange::Switch { .. } => None,
    });
    let in_worlds = plan.worlds.iter().flat_map(|world| &world.files);
    changed
        .chain(in_worlds)
        .map(|(path, file)| (path.as_str(), file))
}

/// Gets every file `plan` places into the library, or finds it there, with the instance as its
/// owner. Nothing in the instance changes. Each file is owned as soon as it is there, so after a
/// stop the next try downloads only the rest.
pub(crate) async fn get_ready(
    state: &Engine,
    instance: &Instance,
    plan: &Plan<WantedFile>,
    meta: Option<&DownloadMeta>,
    report: Report<'_>,
) -> crate::Result<ReadyFiles> {
    let store = &state.content_store;
    let mut ready = ReadyFiles::default();
    read_packs(store, &instance.id, plan, &mut ready).await?;

    let mut missing: BTreeMap<&str, (&str, &WantedFile)> = BTreeMap::new();
    for (path, file) in placed(plan) {
        if matches!(file.from, Source::Text(_))
            || ready.0.contains_key(&file.sha1)
        {
            continue;
        }
        let same = missing.entry(&file.sha1).or_insert((path, file));
        // Another path may say where to download what this one only had.
        if matches!(same.1.from, Source::Here) {
            *same = (path, file);
        }
    }

    let wanted: Vec<&WantedFile> =
        missing.values().map(|(_, file)| *file).collect();
    let here = in_library(state, &instance.id, &wanted).await?;
    let mut found = Vec::new();
    for file in wanted {
        if let Some(stored) = here.get(&file.sha1.to_ascii_lowercase()) {
            missing.remove(file.sha1.as_str());
            ready.add_stored(&file.sha1, stored)?;
            found.push(stored.sha512.clone());
        }
    }
    store.retain(OWNER_KIND, &instance.id, &found).await?;
    drop(here);

    let gone = missing
        .values()
        .find(|(_, file)| matches!(file.from, Source::Here));
    if let Some((path, _)) = gone {
        bail!(ReadyError::Gone((*path).to_owned()));
    }

    let to_download = total(missing.values().filter_map(|(_, file)| file.size));
    let folder = state.directories.instances_dir().join(&instance.path);
    let spare = check_room(
        &Disks::read(store.staging(), folder.clone())?,
        to_download,
        to_place(plan, &ready),
    )?;

    let downloads = Downloads {
        state,
        instance,
        meta,
        spare,
        progress: Progress {
            files: AtomicU64::new(0),
            all_files: missing.len() as u64,
            bytes: AtomicU64::new(0),
            all_bytes: to_download,
            report,
        },
    };
    let jobs: Vec<BoxFuture<'_, crate::Result<(&str, StoredFileHandle)>>> =
        missing
            .values()
            .map(|(_, file)| downloads.get(file).boxed())
            .collect();
    let mut jobs = futures::stream::iter(jobs).buffer_unordered(AT_ONCE);
    while let Some((sha1, stored)) = jobs.try_next().await? {
        ready.add_stored(sha1, &stored)?;
    }
    drop(jobs);
    // Again with the real sizes, as an index can leave one out or say less.
    let disks = Disks::read(store.staging(), folder)?;
    check_room(&disks, 0, to_place(plan, &ready))?;
    Ok(ready)
}

/// Adds the files that come out of a `.mrpack`, which stay in there until they are placed.
async fn read_packs(
    store: &ContentStore,
    instance_id: &str,
    plan: &Plan<WantedFile>,
    ready: &mut ReadyFiles,
) -> crate::Result<()> {
    let mut packs: BTreeMap<Sha512, Vec<(&str, &WantedFile)>> = BTreeMap::new();
    for (_, file) in placed(plan) {
        if let Source::Pack { pack, entry } = &file.from {
            packs.entry(*pack).or_default().push((entry.as_str(), file));
        }
    }
    for (pack, files) in packs {
        let stored = store
            .lookup_checked(&pack.to_string())
            .await?
            .ok_or(ReadyError::NoPack(pack))?;
        let held = [stored.sha512.clone()];
        store.retain(OWNER_KIND, instance_id, &held).await?;
        let path = stored.path().to_owned();
        let entries =
            tokio::task::spawn_blocking(move || pack_entries(&path)).await??;
        for (entry, file) in files {
            let size = entries
                .get(entry)
                .ok_or_else(|| ReadyError::NotInPack(entry.to_owned()))?;
            let from = Bytes::Archive {
                file: stored.path().to_owned(),
                entry: entry.to_owned(),
            };
            ready.add(&file.sha1, from, file.size.unwrap_or(*size));
        }
    }
    Ok(())
}

/// The size of each entry, as the archive lists it.
fn pack_entries(pack: &Path) -> crate::Result<HashMap<String, u64>> {
    let file = io::BufReader::new(std::fs::File::open(pack)?);
    let mut archive = zip::ZipArchive::new(file)?;
    (0..archive.len())
        .map(|index| -> crate::Result<_> {
            let entry = archive.by_index_raw(index)?;
            Ok((entry.name()?.into_owned(), entry.size()))
        })
        .collect()
}

/// The files of `wanted` the library has, by SHA-1. One without a SHA-512 is looked for among those
/// the instance has or got before, which is how a retry finds it.
async fn in_library(
    state: &Engine,
    instance_id: &str,
    wanted: &[&WantedFile],
) -> crate::Result<HashMap<String, StoredFileHandle>> {
    let store = &state.content_store;
    let mut named = BTreeSet::new();
    let mut unnamed = Vec::new();
    for file in wanted {
        let sha512 = match &file.from {
            Source::Download { sha512, .. } => sha512.map(|it| it.to_string()),
            // The saved copy of a share's history is a file of the library itself.
            Source::Shared(SharedInstanceExternalFileData {
                local: Some(path),
                ..
            }) => {
                let stored = store.find_file_by_path(path).await;
                stored.ok().flatten().map(|stored| stored.sha512)
            }
            _ => None,
        };
        match sha512 {
            Some(sha512) => {
                named.insert(sha512);
            }
            None => unnamed.push(file.size),
        }
    }
    let kept: Vec<String> = if unnamed.is_empty() {
        Vec::new()
    } else {
        sqlx::query_scalar(
            "SELECT blob_sha512 FROM store_retained_refs WHERE owner_kind = ? AND owner_id = ?
            UNION
            SELECT blob_sha512 FROM store_instance_files
            INNER JOIN instance_files ON instance_files.id = file_id
            WHERE instance_id = ?",
        )
        .bind(OWNER_KIND)
        .bind(instance_id)
        .bind(instance_id)
        .fetch_all(&state.pool)
        .await?
    };
    let may_be_it = |size: u64| {
        unnamed
            .iter()
            .any(|wanted| wanted.is_none_or(|wanted| wanted == size))
    };

    let mut stored = Vec::new();
    for sha512 in named.iter().chain(&kept) {
        // One that cannot be read counts as not there, and is downloaded again.
        match store.lookup(sha512).await {
            Ok(Some(file))
                if named.contains(sha512) || may_be_it(file.size()) =>
            {
                stored.push(file);
            }
            Ok(_) => {}
            Err(error) => {
                tracing::warn!(%sha512, %error, "A stored file could not be looked up");
            }
        }
    }
    let hashed: Vec<BoxFuture<'_, Option<(String, StoredFileHandle)>>> = stored
        .into_iter()
        .map(|file| {
            async move {
                let (_, sha1) = sha1_file_async(file.path())
                    .await
                    .inspect_err(|error| {
                        tracing::warn!(%error, "A stored file could not be read");
                    })
                    .ok()?;
                Some((sha1, file))
            }
            .boxed()
        })
        .collect();
    Ok(futures::stream::iter(hashed)
        .buffer_unordered(AT_ONCE)
        .filter_map(std::future::ready)
        .collect()
        .await)
}

/// What the files of `plan` take in the instance, as far as their sizes are known.
fn to_place(plan: &Plan<WantedFile>, ready: &ReadyFiles) -> u64 {
    total(placed(plan).map(|(_, file)| match &file.from {
        Source::Text(text) => text.len() as u64,
        _ => match ready.0.get(&file.sha1) {
            Some(ready) => ready.size,
            None => file.size.unwrap_or(0),
        },
    }))
}

fn total(sizes: impl Iterator<Item = u64>) -> u64 {
    sizes.fold(0, u64::saturating_add)
}

/// Where an install writes, and what fits there.
struct Disks {
    library: PathBuf,
    library_room: u64,
    instance: PathBuf,
    instance_room: u64,
    one_disk: bool,
}

impl Disks {
    fn read(library: PathBuf, instance: PathBuf) -> io::Result<Self> {
        Ok(Self {
            library_room: disk_room::room(&library)?,
            instance_room: disk_room::room(&instance)?,
            one_disk: one_disk(&library, &instance)?,
            library,
            instance,
        })
    }
}

/// The one check for the whole install. The library keeps what it downloads, so that takes its room
/// twice. Sizes are what the index or the share says, and one that nobody says counts as nothing.
/// Returns what the downloads may take on top of that.
fn check_room(
    disks: &Disks,
    to_download: u64,
    to_place: u64,
) -> Result<u64, ReadyError> {
    let fits = |folder: &Path, needed: u64, room: u64| {
        room.checked_sub(needed).ok_or_else(|| ReadyError::NoRoom {
            folder: folder.to_owned(),
            needed,
            room,
        })
    };
    if disks.one_disk {
        let needed = to_download.saturating_add(to_place);
        // The same, unless another disk is mounted inside of this one.
        let room = disks.instance_room.min(disks.library_room);
        return fits(&disks.instance, needed, room);
    }
    fits(&disks.instance, to_place, disks.instance_room)?;
    fits(&disks.library, to_download, disks.library_room)
}

#[cfg(unix)]
fn one_disk(a: &Path, b: &Path) -> io::Result<bool> {
    use std::os::unix::fs::MetadataExt;
    Ok(std::fs::metadata(a)?.dev() == std::fs::metadata(b)?.dev())
}

#[cfg(windows)]
fn one_disk(a: &Path, b: &Path) -> io::Result<bool> {
    // Both resolved the same way, so each starts with the drive or the network share it is on.
    let (a, b) = (std::fs::canonicalize(a)?, std::fs::canonicalize(b)?);
    Ok(a.components().next() == b.components().next())
}

struct Downloads<'a> {
    state: &'a Engine,
    instance: &'a Instance,
    meta: Option<&'a DownloadMeta>,
    /// What one download may take on top of its size.
    spare: u64,
    progress: Progress<'a>,
}

impl Downloads<'_> {
    /// Gets `file` into the library, and makes the instance its owner.
    async fn get<'f>(
        &self,
        file: &'f WantedFile,
    ) -> crate::Result<(&'f str, StoredFileHandle)> {
        let store = &self.state.content_store;
        let arrived = Arrived {
            all: &self.progress,
            size: file.size.unwrap_or(0),
            bytes: AtomicU64::new(0),
        };
        let stored = self.fetch(file, &arrived).await?;
        // The library checks only the SHA-512, and everything after this goes by the SHA-1.
        let (_, sha1) = sha1_file_async(stored.path()).await?;
        if !sha1.eq_ignore_ascii_case(&file.sha1) {
            if let Source::Shared(shared) = &file.from
                && shared.local.is_some()
            {
                return Err(
                    ReadyError::Damaged(shared.file_name.clone()).into()
                );
            }
            bail!(ErrorKind::HashError(file.sha1.clone(), sha1));
        }
        let held = [stored.sha512.clone()];
        store.retain(OWNER_KIND, &self.instance.id, &held).await?;
        arrived.done();
        Ok((&file.sha1, stored))
    }

    async fn fetch(
        &self,
        file: &WantedFile,
        arrived: &Arrived<'_>,
    ) -> crate::Result<StoredFileHandle> {
        let store = &self.state.content_store;
        let (path, sha512) = match &file.from {
            Source::Download {
                urls,
                sha512: Some(sha512),
            } => {
                let sha512 = sha512.to_string();
                let download =
                    Box::pin(self.download(urls, Some(&sha512), file, arrived));
                let got = store.get_or_download(&sha512, download).await?;
                return Ok(got.stored_file);
            }
            Source::Download { urls, sha512: None } => {
                let path =
                    Box::pin(self.download(urls, None, file, arrived)).await?;
                let sha512 = hash_file(&path).await?.sha512;
                (path, sha512)
            }
            Source::Shared(shared) => match (&shared.local, &shared.pool) {
                (Some(path), _) => return Ok(store.store_file(path).await?),
                (None, Some(pool)) => {
                    Box::pin(crate::self_hosted::pool::fetch_file(
                        &self.state.sessions,
                        pool,
                        &|bytes| arrived.more(bytes),
                        |reader| receive(store, reader, shared.file_size),
                    ))
                    .await?
                }
                (None, None) => bail!(ErrorKind::PoolFilesUnavailable),
            },
            Source::Pack { .. } | Source::Text(_) | Source::Here => {
                unreachable!("these are never downloaded")
            }
        };
        let moved_in = store
            .get_or_download(&sha512, async { Ok::<_, crate::Error>(path) })
            .await?;
        Ok(moved_in.stored_file)
    }

    /// Downloads a file next to the library, from the first of `urls` that works.
    async fn download(
        &self,
        urls: &[String],
        sha512: Option<&str>,
        file: &WantedFile,
        arrived: &Arrived<'_>,
    ) -> crate::Result<TempPath> {
        let Self { state, spare, .. } = self;
        let store = &state.content_store;
        // The room is read again, as what came before this may have been larger than it said.
        let limit = file
            .size
            .unwrap_or(0)
            .saturating_add(*spare)
            .min(disk_room::room(&store.staging())?);
        if self.instance.kind.is_server() {
            return self.download_for_server(urls, sha512, file, limit).await;
        }
        let mut received = |bytes: u64,
                            _: u64|
         -> Pin<
            Box<dyn Future<Output = crate::Result<()>> + Send>,
        > {
            arrived.at(bytes);
            let fits: crate::Result<()> = if bytes > limit {
                Err(ReadyError::NoRoom {
                    folder: store.staging(),
                    needed: bytes,
                    room: limit,
                }
                .into())
            } else {
                Ok(())
            };
            Box::pin(std::future::ready(fits))
        };
        let urls: Vec<&str> = urls.iter().map(String::as_str).collect();
        fetch_file_mirrors_in(
            &urls,
            Some(&file.sha1.to_ascii_lowercase()),
            self.meta,
            None,
            &state.fetch_semaphore,
            &state.sessions,
            Some(&mut received),
            Some(&store.staging()),
        )
        .await?
        .into_temporary()
    }

    /// A server downloads only from the hosts a pack may name, and never from this network.
    async fn download_for_server(
        &self,
        urls: &[String],
        sha512: Option<&str>,
        file: &WantedFile,
        limit: u64,
    ) -> crate::Result<TempPath> {
        let (open, path) = self.state.content_store.temporary().await?;
        drop(open);
        // Where the download is until it is whole, so that a stop deletes that too.
        let _part = TempPath::try_from_path(path.with_extension("part"))?;
        let hash = match sha512 {
            Some(sha512) => PackHash::Sha512(sha512),
            None => PackHash::Sha1(&file.sha1),
        };
        let mut last = None;
        for url in urls {
            let client = &self.state.pack_client;
            match fetch_pack_file(client, url, &path, hash, limit).await {
                Ok(()) => return Ok(path),
                Err(error) => last = Some(error),
            }
        }
        Err(last.unwrap_or_else(|| {
            ErrorKind::InputError("no mirrors provided".to_owned()).into()
        }))
    }
}

/// Writes a shared file next to the library. Also returns its SHA-512, which a share does not say.
async fn receive(
    store: &ContentStore,
    reader: impl AsyncRead + Unpin,
    size: u64,
) -> crate::Result<(TempPath, String)> {
    let (mut file, path) = store.temporary().await?;
    let hashes =
        copy_and_hash(reader.take(size.saturating_add(1)), &mut file, &|_| {})
            .await?;
    crate::util::io::finish(&mut file).await?;
    if hashes.size != size {
        bail!(ErrorKind::PoolFilesBroken);
    }
    Ok((path, hashes.sha512))
}

struct Progress<'a> {
    files: AtomicU64,
    all_files: u64,
    bytes: AtomicU64,
    all_bytes: u64,
    report: Report<'a>,
}

impl Progress<'_> {
    fn show(&self) {
        (self.report)(InstallProgress {
            current: self.files.load(Ordering::Relaxed),
            total: self.all_files,
            secondary: (self.all_bytes > 0).then(|| InstallProgressSecondary {
                current: self.bytes.load(Ordering::Relaxed),
                total: self.all_bytes,
            }),
        });
    }
}

/// The bytes of one file so far, never more than its size. They go down when a download starts over.
struct Arrived<'a> {
    all: &'a Progress<'a>,
    size: u64,
    bytes: AtomicU64,
}

impl Arrived<'_> {
    fn at(&self, bytes: u64) {
        let now = bytes.min(self.size);
        let before = self.bytes.swap(now, Ordering::Relaxed);
        self.all.bytes.fetch_add(now, Ordering::Relaxed);
        self.all.bytes.fetch_sub(before, Ordering::Relaxed);
        self.all.show();
    }

    fn more(&self, bytes: u64) {
        let before = self.bytes.load(Ordering::Relaxed);
        self.at(before.saturating_add(bytes));
    }

    fn done(&self) {
        self.all.files.fetch_add(1, Ordering::Relaxed);
        self.at(self.size);
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::sync::{Arc, Mutex};

    use ::instances::ContentSourceKind;
    use ::instances::apply::{Old, RowChanges};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    use super::*;
    use crate::install::wanted::FileState;
    use crate::state::tests::{add_instance, add_server, engine};

    const ID: &str = "mine";

    fn sha1(bytes: &[u8]) -> String {
        sha1_smol::Sha1::from(bytes).hexdigest()
    }

    /// Serves `/<text>` as a file with that text, `/gone` as a 404, and never answers the first
    /// request for `/stuck`. Keeps the paths it was asked for.
    #[derive(Clone)]
    struct Site {
        url: String,
        asked: Arc<Mutex<Vec<String>>>,
        /// Told of the request it never answers.
        stuck: Arc<tokio::sync::Notify>,
    }

    impl Site {
        async fn start() -> Self {
            let listener =
                tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let site = Self {
                url: format!("http://{}", listener.local_addr().unwrap()),
                asked: Arc::default(),
                stuck: Arc::default(),
            };
            let (asked, told) =
                (Arc::clone(&site.asked), Arc::clone(&site.stuck));
            tokio::spawn(async move {
                let mut stuck = Vec::new();
                while let Ok((stream, _)) = listener.accept().await {
                    let mut stream = BufReader::new(stream);
                    let mut request = String::new();
                    stream.read_line(&mut request).await.unwrap();
                    let mut header = String::new();
                    while stream.read_line(&mut header).await.unwrap() > 2 {
                        header.clear();
                    }
                    let path = request.split(' ').nth(1).unwrap();
                    let text = path.trim_start_matches('/').to_owned();
                    asked.lock().unwrap().push(text.clone());
                    if text == "stuck" && stuck.is_empty() {
                        stuck.push(stream);
                        told.notify_one();
                        continue;
                    }
                    let status = if text == "gone" {
                        "404 Not Found"
                    } else {
                        "200 OK"
                    };
                    let answer = format!(
                        "HTTP/1.1 {status}\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{text}",
                        text.len()
                    );
                    stream.write_all(answer.as_bytes()).await.unwrap();
                }
            });
            site
        }

        /// The file with `text`, as an index lists it.
        fn file(&self, text: &str) -> WantedFile {
            wanted(
                text,
                Source::Download {
                    urls: vec![format!("{}/{text}", self.url)],
                    sha512: Some(Sha512::of(text.as_bytes())),
                },
            )
        }

        /// The same from an index without SHA-512.
        fn old_file(&self, text: &str) -> WantedFile {
            let urls = vec![format!("{}/{text}", self.url)];
            wanted(text, Source::Download { urls, sha512: None })
        }

        fn asked(&self) -> Vec<String> {
            let mut asked = std::mem::take(&mut *self.asked.lock().unwrap());
            asked.sort();
            asked
        }
    }

    fn wanted(text: &str, from: Source) -> WantedFile {
        WantedFile {
            from,
            sha1: sha1(text.as_bytes()),
            size: Some(text.len() as u64),
            by: ContentSourceKind::ImportedModpack,
            project: None,
            state: FileState::On,
        }
    }

    fn plan<const N: usize>(
        files: [(&str, WantedFile); N],
    ) -> Plan<WantedFile> {
        Plan {
            files: files
                .into_iter()
                .map(|(path, file)| FileChange::Add {
                    path: path.to_owned(),
                    file,
                })
                .collect(),
            worlds: Vec::new(),
            rows: RowChanges::default(),
        }
    }

    struct Pc {
        dir: tempfile::TempDir,
        engine: Arc<Engine>,
        instance: Instance,
    }

    impl Pc {
        async fn new(is_server: bool) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let engine = engine(dir.path().join("app")).await;
            if is_server {
                add_server(&engine, ID, "mine", 25565).await;
            } else {
                add_instance(&engine, ID, "mine").await;
            }
            let folder = engine.directories.instances_dir().join("mine");
            std::fs::create_dir_all(folder).unwrap();
            let instance = crate::state::get_instance(ID, &engine.pool)
                .await
                .unwrap()
                .unwrap()
                .instance;
            Self {
                dir,
                engine,
                instance,
            }
        }

        async fn get(
            &self,
            plan: &Plan<WantedFile>,
        ) -> crate::Result<ReadyFiles> {
            get_ready(&self.engine, &self.instance, plan, None, &|_| {}).await
        }

        /// What a file that is ready has in it.
        async fn read(&self, ready: &Ready) -> String {
            match &ready.from {
                Bytes::Library(sha512) => {
                    let stored = self
                        .engine
                        .content_store
                        .lookup(&sha512.to_string())
                        .await
                        .unwrap()
                        .unwrap();
                    std::fs::read_to_string(stored.path()).unwrap()
                }
                Bytes::Archive { file, entry } => {
                    let file = std::fs::File::open(file).unwrap();
                    let mut archive = zip::ZipArchive::new(file).unwrap();
                    let entry = archive.by_name(entry).unwrap();
                    io::read_to_string(entry).unwrap()
                }
                Bytes::Text(text) => String::from_utf8(text.clone()).unwrap(),
            }
        }

        /// The texts of all files `plan` places, in order.
        async fn texts(&self, plan: &Plan) -> Vec<String> {
            let mut texts = Vec::new();
            for change in &plan.files {
                if let FileChange::Add { file, .. }
                | FileChange::Replace { file, .. } = change
                {
                    texts.push(self.read(file).await);
                }
            }
            for file in
                plan.worlds.iter().flat_map(|world| world.files.values())
            {
                texts.push(self.read(file).await);
            }
            texts
        }

        /// Deletes everything that has no owner, as if Modrinth had all of it.
        async fn clean_up(&self) -> u64 {
            self.engine
                .content_store
                .delete_unused(0, async |unused| unused.into_iter().collect())
                .await
                .unwrap()
        }

        fn folder_is_empty(&self) -> bool {
            let folder = self.engine.directories.instances_dir().join("mine");
            std::fs::read_dir(folder).unwrap().next().is_none()
        }

        fn nothing_is_half_done(&self) -> bool {
            let staging = self.engine.content_store.staging();
            std::fs::read_dir(staging).unwrap().next().is_none()
        }

        /// A file as an owner's restore names it.
        fn saved(&self, text: &str) -> WantedFile {
            let path = self.dir.path().join(text);
            std::fs::write(&path, text).unwrap();
            let shared = serde_json::from_value(serde_json::json!({
                "file_name": text, "file_type": "config", "url": "",
                "file_size": text.len(), "local": path,
            }))
            .unwrap();
            wanted(text, Source::Shared(shared))
        }

        async fn pack(&self, entry: &str, text: &str) -> WantedFile {
            let mut zip = zip::ZipWriter::new(io::Cursor::new(Vec::new()));
            zip.start_file(entry, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(text.as_bytes()).unwrap();
            let bytes = zip.finish().unwrap().into_inner();
            let pack = Sha512::of(&bytes);
            self.engine.content_store.store_bytes(bytes).await.unwrap();
            let entry = entry.to_owned();
            wanted(text, Source::Pack { pack, entry })
        }
    }

    #[tokio::test]
    async fn every_file_is_ready_and_the_instance_owns_it() {
        let (site, pc) = (Site::start().await, Pc::new(false).await);
        let in_pack = pc.pack("overrides/config/a.toml", "packed").await;
        let text = Source::Text(b"motd=hi".to_vec());
        let mut plan = plan([
            ("mods/a.jar", site.file("listed")),
            ("mods/b.jar", site.old_file("unlisted")),
            ("mods/b copy.jar", site.old_file("unlisted")),
            ("config/a.toml", in_pack),
            ("config/b.toml", pc.saved("saved")),
            ("server.properties", wanted("motd=hi", text)),
        ]);
        plan.files.push(FileChange::Remove {
            path: "mods/old.jar".into(),
            old: Old::Gone,
        });
        plan.worlds.push(NewWorld {
            folder: "saves/w".into(),
            files: [("level.dat".to_owned(), site.file("level"))].into(),
        });
        let shown = Mutex::new(Vec::new());
        let report =
            |progress: InstallProgress| shown.lock().unwrap().push(progress);
        let ready = get_ready(&pc.engine, &pc.instance, &plan, None, &report)
            .await
            .unwrap();

        assert!(pc.folder_is_empty());
        assert!(pc.nothing_is_half_done());
        // The same file at two paths is downloaded once.
        assert_eq!(site.asked(), ["level", "listed", "unlisted"]);
        let last = shown.lock().unwrap().pop().unwrap();
        let bytes = last.secondary.unwrap();
        assert_eq!((last.current, last.total), (4, 4));
        assert_eq!((bytes.current, bytes.total), (24, 24));

        assert_eq!(pc.clean_up().await, 0);
        let plan = ready.fill(plan).unwrap();
        assert_eq!(plan.files.len(), 7);
        assert_eq!(
            pc.texts(&plan).await,
            [
                "listed", "unlisted", "unlisted", "packed", "saved", "motd=hi",
                "level"
            ]
        );

        let store = &pc.engine.content_store;
        store.release(OWNER_KIND, ID).await.unwrap();
        assert!(pc.clean_up().await > 0);
        assert_eq!(store.bytes().await.unwrap(), 0);
    }

    #[tokio::test]
    async fn a_try_after_a_stop_gets_only_the_rest() {
        let (site, pc) = (Site::start().await, Pc::new(false).await);
        let plan = plan([
            ("mods/a.jar", site.file("listed")),
            ("mods/b.jar", site.old_file("unlisted")),
            ("config/c.toml", pc.saved("saved")),
            ("mods/d.jar", site.old_file("stuck")),
        ]);
        let three = tokio::sync::Notify::new();
        let report = |progress: InstallProgress| {
            if progress.current == 3 {
                three.notify_one();
            }
        };
        tokio::select! {
            _ = get_ready(&pc.engine, &pc.instance, &plan, None, &report) => {
                panic!("one download never ends")
            }
            () = async {
                three.notified().await;
                site.stuck.notified().await;
            } => {}
        }
        assert!(pc.folder_is_empty());
        assert_eq!(pc.clean_up().await, 0);
        // The saved copy of a share's history may go meanwhile.
        std::fs::remove_file(pc.dir.path().join("saved")).unwrap();
        site.asked();

        let ready = pc.get(&plan).await.unwrap();
        assert_eq!(site.asked(), ["stuck"]);
        let plan = ready.fill(plan).unwrap();
        assert_eq!(
            pc.texts(&plan).await,
            ["listed", "unlisted", "saved", "stuck"]
        );
    }

    #[tokio::test]
    async fn a_file_that_cannot_be_got_fails_and_changes_nothing() {
        let (site, pc) = (Site::start().await, Pc::new(false).await);
        let fails = async |file: WantedFile| {
            let error = pc.get(&plan([("mods/a.jar", file)])).await;
            assert!(pc.folder_is_empty());
            assert!(pc.nothing_is_half_done());
            error.unwrap_err()
        };
        fails(site.old_file("gone")).await;

        // An index that says the right SHA-512 and another file's SHA-1.
        let mut lies = site.file("a");
        lies.sha1 = sha1(b"b");
        let error = fails(lies).await;
        assert!(matches!(
            error.downcast_ref(),
            Some(ErrorKind::HashError(..))
        ));

        let error = fails(wanted("mine", Source::Here)).await;
        assert!(matches!(error.downcast_ref(), Some(ReadyError::Gone(_))));

        let mut packed = pc.pack("overrides/a", "packed").await;
        if let Source::Pack { entry, .. } = &mut packed.from {
            *entry = "overrides/b".into();
        }
        let error = fails(packed).await;
        assert!(matches!(
            error.downcast_ref(),
            Some(ReadyError::NotInPack(_))
        ));

        let no_pack = Source::Pack {
            pack: Sha512::of(b"no pack"),
            entry: "overrides/a".into(),
        };
        let error = fails(wanted("a", no_pack)).await;
        assert!(matches!(error.downcast_ref(), Some(ReadyError::NoPack(_))));
    }

    #[tokio::test]
    async fn a_damaged_copy_in_the_library_is_downloaded_again() {
        let (site, pc) = (Site::start().await, Pc::new(false).await);
        let plan = plan([("mods/a.jar", site.file("whole"))]);
        pc.get(&plan).await.unwrap();
        let sha512 = Sha512::of(b"whole").to_string();
        let store = &pc.engine.content_store;
        let stored = store.lookup(&sha512).await.unwrap().unwrap();
        std::fs::write(stored.path(), "wrong").unwrap();
        drop(stored);

        let ready = pc.get(&plan).await.unwrap();
        assert_eq!(site.asked(), ["whole", "whole"]);
        let plan = ready.fill(plan).unwrap();
        assert_eq!(pc.texts(&plan).await, ["whole"]);
    }

    #[tokio::test]
    async fn nothing_is_downloaded_without_room_for_all_of_it() {
        let (site, pc) = (Site::start().await, Pc::new(false).await);
        let huge = WantedFile {
            size: Some(u64::MAX / 4),
            ..site.file("huge")
        };
        let plan =
            plan([("mods/a.jar", site.file("small")), ("mods/b.jar", huge)]);
        let error = pc.get(&plan).await.unwrap_err();
        assert!(matches!(
            error.downcast_ref(),
            Some(ReadyError::NoRoom { .. })
        ));
        assert!(site.asked().is_empty());
    }

    #[tokio::test]
    async fn a_damaged_saved_copy_is_named() {
        let pc = Pc::new(false).await;
        let plan = plan([("config/a.toml", pc.saved("saved"))]);
        std::fs::write(pc.dir.path().join("saved"), "other").unwrap();
        for _ in 0..2 {
            let error = pc.get(&plan).await.unwrap_err();
            assert!(matches!(
                error.downcast_ref(),
                Some(ReadyError::Damaged(name)) if name == "saved"
            ));
        }
    }

    #[tokio::test]
    async fn a_download_larger_than_it_says_is_cut_off() {
        let (site, pc) = (Site::start().await, Pc::new(false).await);
        let file = WantedFile {
            size: Some(3),
            ..site.file("larger")
        };
        let get = async |spare| {
            let downloads = Downloads {
                state: &pc.engine,
                instance: &pc.instance,
                meta: None,
                spare,
                progress: Progress {
                    files: AtomicU64::new(0),
                    all_files: 1,
                    bytes: AtomicU64::new(0),
                    all_bytes: 3,
                    report: &|_| {},
                },
            };
            downloads.get(&file).await.map(|(_, stored)| stored.size())
        };
        let error = get(2).await.unwrap_err();
        assert!(matches!(
            error.downcast_ref(),
            Some(ReadyError::NoRoom { .. })
        ));
        assert!(pc.nothing_is_half_done());
        assert_eq!(get(3).await.unwrap(), 6);
    }

    #[test]
    fn a_download_counts_twice_on_one_disk_and_once_on_each_of_two() {
        let disks = |library_room, instance_room, one_disk| Disks {
            library: "library".into(),
            library_room,
            instance: "instance".into(),
            instance_room,
            one_disk,
        };
        assert_eq!(check_room(&disks(31, 31, true), 10, 20).unwrap(), 1);
        assert!(check_room(&disks(29, 29, true), 10, 20).is_err());
        assert!(check_room(&disks(29, 99, true), 10, 20).is_err());
        assert_eq!(check_room(&disks(13, 20, false), 10, 20).unwrap(), 3);
        assert!(check_room(&disks(9, 20, false), 10, 20).is_err());
        assert!(check_room(&disks(13, 19, false), 10, 20).is_err());

        let dir = tempfile::tempdir().unwrap();
        let inside = dir.path().join("inside");
        std::fs::create_dir(&inside).unwrap();
        assert!(one_disk(dir.path(), &inside).unwrap());
    }

    #[test]
    fn a_later_plan_says_which_file_is_not_here() {
        let site = Site {
            url: "http://localhost".into(),
            asked: Arc::default(),
            stuck: Arc::default(),
        };
        let ready = ReadyFiles::default();
        let text = Source::Text(b"a=b".to_vec());
        let text = plan([("server.properties", wanted("a=b", text))]);
        assert!(ready.fill(text).is_ok());

        let add = plan([("mods/new.jar", site.file("new"))]);
        assert_eq!(
            ready.fill(add).unwrap_err(),
            NotReady("mods/new.jar".into())
        );
        let mut world = plan([]);
        world.worlds.push(NewWorld {
            folder: "saves/w".into(),
            files: [("level.dat".to_owned(), site.file("level"))].into(),
        });
        assert_eq!(
            ready.fill(world).unwrap_err(),
            NotReady("saves/w/level.dat".into())
        );
    }

    #[tokio::test]
    async fn a_server_downloads_only_from_hosts_a_pack_may_name() {
        let (site, pc) = (Site::start().await, Pc::new(true).await);
        for file in [site.file("listed"), site.old_file("unlisted")] {
            pc.get(&plan([("mods/a.jar", file)])).await.unwrap_err();
        }
        assert!(site.asked().is_empty());
        assert!(pc.nothing_is_half_done());
    }

    #[tokio::test]
    async fn a_shared_file_of_another_size_is_refused() {
        let pc = Pc::new(false).await;
        let store = &pc.engine.content_store;
        let (path, sha512) = receive(store, &b"shared"[..], 6).await.unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"shared");
        assert_eq!(sha512, Sha512::of(b"shared").to_string());
        drop(path);
        for size in [5, 7] {
            assert!(receive(store, &b"shared"[..], size).await.is_err());
        }
        assert!(pc.nothing_is_half_done());
    }
}
