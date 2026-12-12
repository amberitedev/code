//! The Files tab on both sides. Every path is walked from a handle on the instance's folder
//! ([`sandbox`]), so nothing reaches outside it through a link in it; a link above the folder,
//! such as the App's data folder moved to another drive, is followed. Each side then guards what
//! it owns ([`Guard`]).

use std::path::{Path, PathBuf};

use contracts::Side;
use tokio::sync::{MutexGuard, OwnedMutexGuard};

use super::super::shared::date_time;
use super::super::{
    EngineError, EngineFailure, EngineFailureKind, conflict, failed,
    invalid_input,
};
use super::{
    ExtractDryRunResult, InstanceFileKind, InstanceFileStat, InstanceZipRequest,
};
use crate::{
    Engine,
    api::{instance::ManagedPaths, pack::install_from::PackFormat},
    archive::{self, ArchiveError},
    instance::InstanceFileItem,
    sandbox::{self, Folder},
    state::{
        content_store::validate_relative,
        instances::adapters::sqlite::instance_rows,
    },
};

pub(super) fn internal(error: impl std::fmt::Display) -> EngineError {
    failure(EngineFailureKind::Internal, error)
}

fn failure(
    kind: EngineFailureKind,
    error: impl std::fmt::Display,
) -> EngineError {
    let message = error.to_string();
    tracing::warn!("{message}");
    EngineFailure { kind, message }.into()
}

/// A folder's refusal of the path, such as one through a link, is the caller's, and a file
/// another program holds is a conflict that may pass once it lets go; any other failure is ours.
fn io_error(error: std::io::Error) -> EngineError {
    match error.kind() {
        std::io::ErrorKind::InvalidInput => invalid_input(error.to_string()),
        std::io::ErrorKind::ResourceBusy => conflict(error.to_string()),
        _ => internal(error),
    }
}

pub(super) fn not_found(path: &str) -> EngineError {
    super::super::not_found(format!("There is no {path}."))
}

pub(super) fn no_room(error: archive::NoRoom) -> EngineError {
    failure(EngineFailureKind::DiskFull, error)
}

fn archive_error(error: ArchiveError) -> EngineError {
    match error {
        ArchiveError::NoRoom(error) => no_room(error),
        ArchiveError::Io(error) => internal(error),
        error => invalid_input(error.to_string()),
    }
}

/// A path the caller sent, checked. `None` is the folder itself. A server's paths name the same
/// file on every OS ([`sandbox::clean`]); the App's take any name its own OS does.
pub(super) fn api_path(
    side: Side,
    path: &str,
) -> Result<Option<String>, EngineError> {
    let trimmed = path.trim_start_matches('/').trim_end_matches('/');
    match side {
        Side::Server => sandbox::from_api(path)
            .map_err(|error| invalid_input(error.to_string())),
        Side::Client if trimmed.is_empty() => Ok(None),
        Side::Client => validate_relative(trimmed)
            .map(|()| Some(trimmed.to_owned()))
            .map_err(|_| {
                invalid_input(format!(
                    "{path:?} is not a path inside the instance's folder"
                ))
            }),
    }
}

/// A path that must name something inside the folder, not the folder itself.
pub(super) fn inner_path(
    side: Side,
    path: &str,
) -> Result<String, EngineError> {
    api_path(side, path)?.ok_or_else(|| invalid_input("Name a file or folder."))
}

/// What one side keeps the Files tab from changing.
enum Guard {
    /// A server's own files ([`sandbox::is_server_owned`]) are never replaced by an upload,
    /// unpacking or a zip; an explicit edit may change them.
    Server { level: String },
    /// On the App, `mods/` and managed content belong to the Content tab, since its files are
    /// links into the content store, and a link in the instance is refused, not replaced.
    Client(ManagedPaths),
}

impl Guard {
    /// Refuse an explicit change at `path`.
    fn edit(&self, folder: &Folder, path: &str) -> Result<(), EngineError> {
        let Self::Client(managed) = self else {
            return Ok(());
        };
        managed
            .ensure_writable(path)
            .map_err(|error| invalid_input(format!("{error:#}")))?;
        if folder
            .metadata(path)
            .is_ok_and(|meta| meta.file_type().is_symlink())
        {
            return Err(invalid_input(
                "Files cannot access a symbolic link or its target",
            ));
        }
        Ok(())
    }

    /// Whether a file placed in bulk leaves `path` as it is: a server-owned file that exists.
    fn keeps(&self, folder: &Folder, path: &str) -> bool {
        matches!(self, Self::Server { level }
            if sandbox::is_server_owned(path, level) && folder.exists(path))
    }

    /// Refuse placing a file in bulk at `path`, from an upload or a zip.
    fn place(&self, folder: &Folder, path: &str) -> Result<(), EngineError> {
        self.edit(folder, path)?;
        if self.keeps(folder, path) {
            return Err(conflict(format!(
                "{path} belongs to the server; uploads never replace it. Edit it instead."
            )));
        }
        Ok(())
    }
}

/// An instance's folder, opened for one request, and what its side guards there.
pub(super) struct Files {
    folder: Folder,
    guard: Guard,
}

/// The locks a change holds: the instance's, which installs hold, so an edit never lands between
/// an install's plan and its writes, and on the App also the content store's, which launches and
/// content changes hold.
pub(super) struct Held<'a> {
    instance: OwnedMutexGuard<()>,
    store: Option<MutexGuard<'a, ()>>,
}

pub(super) async fn root(
    engine: &Engine,
    id: &str,
) -> Result<PathBuf, EngineError> {
    let instance = instance_rows::get_instance_by_id(id, &engine.pool)
        .await
        .map_err(failed)?
        .ok_or_else(|| super::super::not_found(format!("There is no {id}.")))?;
    engine
        .content_store
        .instance_path(&instance.path, "")
        .await
        .map_err(failed)
}

pub(super) async fn open(
    engine: &Engine,
    id: &str,
) -> Result<Files, EngineError> {
    open_at(engine, id, &root(engine, id).await?).await
}

async fn open_at(
    engine: &Engine,
    id: &str,
    root: &Path,
) -> Result<Files, EngineError> {
    let folder = Folder::open(root).map_err(internal)?;
    let guard = match engine.side {
        Side::Server => Guard::Server {
            level: folder.level_name(),
        },
        Side::Client => {
            Guard::Client(ManagedPaths::load(engine, id).await.map_err(failed)?)
        }
    };
    Ok(Files { folder, guard })
}

/// The folder, taken for a change, and made if the instance has none yet. Do the change through
/// [`locked`].
pub(super) async fn changing<'a>(
    engine: &'a Engine,
    id: &str,
) -> Result<(Files, Held<'a>), EngineError> {
    let instance = engine.instance_locks.lock_content(id).await;
    let store = match engine.side {
        Side::Client => Some(engine.content_store.files_lock.lock().await),
        Side::Server => None,
    };
    let root = root(engine, id).await?;
    tokio::fs::create_dir_all(&root).await.map_err(internal)?;
    Ok((open_at(engine, id, &root).await?, Held { instance, store }))
}

pub(super) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, EngineError> + Send + 'static,
) -> Result<T, EngineError> {
    tokio::task::spawn_blocking(work).await.map_err(internal)?
}

/// As [`blocking`], keeping the instance's lock until `work` itself ends: a request that is
/// dropped stops waiting, but the work it started holds the lock to the end.
pub(super) async fn locked<T: Send + 'static>(
    held: Held<'_>,
    work: impl FnOnce() -> Result<T, EngineError> + Send + 'static,
) -> Result<T, EngineError> {
    let Held { instance, store } = held;
    let result = blocking(move || {
        let _instance = instance;
        work()
    })
    .await;
    drop(store);
    result
}

fn since_epoch(time: std::io::Result<cap_std::time::SystemTime>) -> u64 {
    time.ok()
        .map(cap_std::time::SystemTime::into_std)
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |since| since.as_secs())
}

pub(super) async fn list(
    engine: &Engine,
    id: &str,
    path: &str,
) -> Result<Vec<InstanceFileItem>, EngineError> {
    let path = api_path(engine.side, path)?;
    let files = open(engine, id).await?;
    blocking(move || {
        let dir = files
            .folder
            .open_dir(path.as_deref())
            .map_err(|_| not_found(path.as_deref().unwrap_or("folder")))?;
        let mut items = Vec::new();
        for entry in dir.entries().map_err(internal)?.filter_map(Result::ok) {
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if name == ".DS_Store" {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            let kind = if meta.file_type().is_symlink() {
                "symlink"
            } else if meta.is_dir() {
                "directory"
            } else {
                "file"
            };
            let count = (kind == "directory")
                .then(|| {
                    entry.open_dir().ok()?.entries().ok().map(Iterator::count)
                })
                .flatten();
            let path = path
                .as_ref()
                .map_or(name.clone(), |path| format!("{path}/{name}"));
            items.push(InstanceFileItem {
                read_only: files.guard.edit(&files.folder, &path).is_err(),
                path,
                name,
                kind: kind.to_owned(),
                modified: since_epoch(meta.modified()),
                created: since_epoch(meta.created()),
                size: (kind == "file").then(|| meta.len()),
                count,
            });
        }
        Ok(items)
    })
    .await
}

/// The file at `path`, opened to be read as it is sent.
pub(super) async fn open_file(
    engine: &Engine,
    id: &str,
    path: &str,
) -> Result<std::fs::File, EngineError> {
    let path = inner_path(engine.side, path)?;
    let files = open(engine, id).await?;
    blocking(move || {
        // A link or something other than a file reads as missing; any other error, such as a
        // file the engine may not read, says what it is.
        match files.folder.open_file(&path) {
            Ok(Some(file)) => Ok(file.into_std()),
            Ok(None) => Err(not_found(&path)),
            Err(error) if error.kind() == std::io::ErrorKind::InvalidInput => {
                Err(not_found(&path))
            }
            Err(error) => Err(io_error(error)),
        }
    })
    .await
}

pub(super) async fn write(
    engine: &Engine,
    id: &str,
    path: &str,
    bytes: Vec<u8>,
    create_only: bool,
) -> Result<(), EngineError> {
    let path = inner_path(engine.side, path)?;
    let (files, held) = changing(engine, id).await?;
    locked(held, move || {
        files.guard.edit(&files.folder, &path)?;
        if create_only && files.folder.exists(&path) {
            return Err(conflict(format!("{path} already exists.")));
        }
        files
            .folder
            .write(&path, &mut bytes.as_slice())
            .map_err(io_error)?;
        Ok(())
    })
    .await
}

pub(super) async fn create_directory(
    engine: &Engine,
    id: &str,
    path: &str,
) -> Result<(), EngineError> {
    let path = inner_path(engine.side, path)?;
    let (files, held) = changing(engine, id).await?;
    locked(held, move || {
        files.guard.edit(&files.folder, &path)?;
        files.folder.create_dir_all(&path).map_err(io_error)?;
        Ok(())
    })
    .await
}

/// Never onto something that exists.
pub(super) async fn rename(
    engine: &Engine,
    id: &str,
    from: &str,
    to: &str,
) -> Result<(), EngineError> {
    let from = inner_path(engine.side, from)?;
    let to = inner_path(engine.side, to)?;
    let (files, held) = changing(engine, id).await?;
    locked(held, move || {
        let Files { folder, guard } = &files;
        guard.edit(folder, &from)?;
        guard.edit(folder, &to)?;
        if !folder.exists(&from) {
            return Err(not_found(&from));
        }
        if folder.exists(&to) {
            return Err(conflict(format!("{to} already exists.")));
        }
        folder.rename(&from, &to).map_err(io_error)
    })
    .await
}

/// A folder with something in it needs `recursive`.
pub(super) async fn delete(
    engine: &Engine,
    id: &str,
    path: &str,
    recursive: bool,
) -> Result<(), EngineError> {
    let path = inner_path(engine.side, path)?;
    let (files, held) = changing(engine, id).await?;
    locked(held, move || {
        let Files { folder, guard } = &files;
        guard.edit(folder, &path)?;
        let meta = folder.metadata(&path).map_err(|_| not_found(&path))?;
        if meta.is_dir() && !recursive {
            folder
                .remove_empty_dir(&path)
                .map_err(|_| conflict(format!("{path} is not empty.")))?;
        } else {
            folder.remove(&path).map_err(io_error)?;
        }
        Ok(())
    })
    .await
}

/// Unpack the zip at `source` into `target`, by default the zip's own folder. A dry run only
/// lists the files that exist already; otherwise they are replaced when `overwrite` says so,
/// except what the side keeps ([`Guard`]). A pack's name is reported so the caller can offer to
/// install it as one.
pub(super) async fn extract(
    engine: &Engine,
    id: &str,
    source: &str,
    target: Option<&str>,
    overwrite: bool,
    dry: bool,
) -> Result<Option<ExtractDryRunResult>, EngineError> {
    let source = inner_path(engine.side, source)?;
    let target = match target {
        Some(target) => api_path(engine.side, target)?,
        None => source.rsplit_once('/').map(|(parent, _)| parent.to_owned()),
    };
    let room = archive::room(&root(engine, id).await?).map_err(internal)?;
    let (files, held) = changing(engine, id).await?;
    locked(held, move || {
        let Files { folder, guard } = &files;
        let file = folder
            .open_file(&source)
            .ok()
            .flatten()
            .ok_or_else(|| not_found(&source))?
            .into_std();
        let mut zip = zip::ZipArchive::new(file)
            .map_err(|error| archive_error(error.into()))?;
        let destination = |entry: &str| match &target {
            Some(target) => format!("{target}/{entry}"),
            None => entry.to_owned(),
        };
        let entries = archive::entries(&mut zip).map_err(archive_error)?;
        for (entry, _) in &entries {
            guard.edit(folder, &destination(entry))?;
        }
        if dry {
            let modpack_name = zip
                .by_name("modrinth.index.json")
                .ok()
                .and_then(|index| {
                    serde_json::from_reader::<_, PackFormat>(index).ok()
                })
                .map(|index| index.name);
            let conflicting_files = entries
                .iter()
                .filter(|(_, is_dir)| !is_dir)
                .map(|(entry, _)| destination(entry))
                .filter(|path| folder.exists(path))
                .collect();
            return Ok(Some(ExtractDryRunResult {
                modpack_name,
                conflicting_files,
            }));
        }
        // Paths nothing was at before, so a partway failure can take them away again. Files it
        // replaced stay replaced: what they held is already gone.
        let mut created = Vec::new();
        let extracted = archive::extract(folder, &mut zip, room, |entry| {
            let path = destination(entry);
            let exists = folder.exists(&path);
            if !exists {
                created.push(path.clone());
            }
            (!exists || (overwrite && !guard.keeps(folder, &path)))
                .then_some(path)
        });
        if let Err(error) = extracted {
            for path in created.iter().rev() {
                let _ = folder.remove(path);
            }
            return Err(archive_error(error));
        }
        Ok(None)
    })
    .await
}

pub(super) async fn stat(
    engine: &Engine,
    id: &str,
    path: &str,
) -> Result<InstanceFileStat, EngineError> {
    let path = api_path(engine.side, path)?;
    let files = open(engine, id).await?;
    blocking(move || {
        let folder = &files.folder;
        let meta = match &path {
            Some(path) => folder.metadata(path),
            None => folder.open_dir(None).and_then(|dir| dir.dir_metadata()),
        }
        .map_err(|_| not_found(path.as_deref().unwrap_or("folder")))?;
        let time = |time: std::io::Result<cap_std::time::SystemTime>| {
            date_time(
                chrono::DateTime::from_timestamp(since_epoch(time) as i64, 0)
                    .unwrap_or_default(),
            )
        };
        let name = path
            .as_deref()
            .and_then(|path| path.rsplit('/').next())
            .unwrap_or_default()
            .to_owned();
        Ok(InstanceFileStat {
            name,
            full_path: format!("/{}", path.unwrap_or_default()),
            size_bytes: meta.len(),
            r#type: if meta.file_type().is_symlink() {
                InstanceFileKind::Symlink
            } else if meta.is_dir() {
                InstanceFileKind::Directory
            } else if meta.is_file() {
                InstanceFileKind::Regular
            } else {
                InstanceFileKind::Other
            },
            mtime: time(meta.modified()),
            ctime: time(meta.created()),
        })
    })
    .await
}

/// Where files wait before they go into an instance: outside every instance folder.
pub(super) fn staging(engine: &Engine) -> PathBuf {
    engine.directories.caches_dir().join("staging")
}

/// Add `dir` to `zip` under `prefix`, skipping links.
fn zip_tree(
    zip: &mut zip::ZipWriter<std::fs::File>,
    dir: &cap_std::fs::Dir,
    prefix: &str,
) -> Result<(), EngineError> {
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .large_file(true);
    for entry in dir.entries().map_err(internal)?.filter_map(Result::ok) {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let kind = entry.file_type().map_err(internal)?;
        let path = format!("{prefix}{name}");
        if kind.is_dir() {
            zip.add_directory(format!("{path}/"), options)
                .map_err(internal)?;
            zip_tree(
                zip,
                &sandbox::open_child(dir, &name, &path).map_err(io_error)?,
                &format!("{path}/"),
            )?;
        } else if kind.is_file() {
            zip.start_file(&path, options).map_err(internal)?;
            std::io::copy(
                &mut sandbox::open_plain(dir, &name, &path)
                    .map_err(io_error)?,
                zip,
            )
            .map_err(|error| io_error(sandbox::held_elsewhere(error, &path)))?;
        }
    }
    Ok(())
}

/// Zip a folder into `<folder>.zip`, or paths inside `parent` into `target`.
pub(super) async fn zip(
    engine: &Engine,
    id: &str,
    request: InstanceZipRequest,
) -> Result<(), EngineError> {
    let side = engine.side;
    let (parent, include, target) = match request {
        InstanceZipRequest::Directory { path } => {
            let path = inner_path(side, &path)?;
            let (parent, name) = path
                .rsplit_once('/')
                .map_or((None, path.clone()), |(parent, name)| {
                    (Some(parent.to_owned()), name.to_owned())
                });
            (parent, vec![name], format!("{path}.zip"))
        }
        InstanceZipRequest::ManyPaths {
            parent,
            include,
            target,
        } => {
            let include = include
                .iter()
                .map(|name| inner_path(side, name))
                .collect::<Result<Vec<_>, _>>()?;
            (
                api_path(side, &parent)?,
                include,
                inner_path(side, &target)?,
            )
        }
    };
    let staged = staging(engine).join(format!("zip-{}", uuid::Uuid::new_v4()));
    tokio::fs::create_dir_all(staging(engine))
        .await
        .map_err(internal)?;
    let (files, held) = changing(engine, id).await?;
    let result = locked(held, {
        let staged = staged.clone();
        move || {
            let Files { folder, guard } = &files;
            guard.place(folder, &target)?;
            let mut zip = zip::ZipWriter::new(
                std::fs::File::create(&staged).map_err(internal)?,
            );
            for name in &include {
                let path = match &parent {
                    Some(parent) => format!("{parent}/{name}"),
                    None => name.clone(),
                };
                let meta =
                    folder.metadata(&path).map_err(|_| not_found(name))?;
                if meta.is_dir() {
                    zip.add_directory(
                        format!("{name}/"),
                        zip::write::SimpleFileOptions::default(),
                    )
                    .map_err(internal)?;
                    zip_tree(
                        &mut zip,
                        &folder.open_dir(Some(&path)).map_err(io_error)?,
                        &format!("{name}/"),
                    )?;
                } else if meta.is_file() {
                    zip.start_file(
                        name,
                        zip::write::SimpleFileOptions::default()
                            .large_file(true),
                    )
                    .map_err(internal)?;
                    let mut file = folder
                        .open_file(&path)
                        .map_err(io_error)?
                        .ok_or_else(|| not_found(name))?;
                    std::io::copy(&mut file, &mut zip).map_err(|error| {
                        io_error(sandbox::held_elsewhere(error, &path))
                    })?;
                }
            }
            zip.finish().map_err(internal)?;
            folder
                .write(
                    &target,
                    &mut std::fs::File::open(&staged).map_err(internal)?,
                )
                .map_err(io_error)?;
            Ok(())
        }
    })
    .await;
    let _ = tokio::fs::remove_file(&staged).await;
    result
}

/// Put staged files in place, all or none: each `(path, staged)` goes to `path` unless its side
/// refuses one ([`Guard::place`]).
pub(super) async fn place(
    engine: &Engine,
    id: &str,
    placed: Vec<(String, PathBuf)>,
) -> Result<(), EngineError> {
    let (files, held) = changing(engine, id).await?;
    locked(held, move || {
        let Files { folder, guard } = &files;
        for (path, _) in &placed {
            guard.place(folder, path)?;
        }
        for (path, staged) in &placed {
            folder
                .write(
                    path,
                    &mut std::fs::File::open(staged).map_err(internal)?,
                )
                .map_err(io_error)?;
        }
        Ok(())
    })
    .await
}
