//! The Files tab, for either kind. Every path is walked from a handle on the instance's folder
//! ([`copal_files`]), so nothing reaches outside it through a link in it; a link above the folder,
//! such as the App's data folder moved to another drive, is followed. The instance's kind then
//! guards what it owns ([`FileGuard`]).
//!
//! Each call's function fails with that call's own errors. A helper is generic over the call's
//! error and asks only for the errors it can raise, so the compiler checks that every call
//! declares what it can fail with. Anything else, such as the database failing or an I/O error
//! no call names, is a defect.

mod error;
mod managed;
mod uploads;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use rsfx::rpc::Failure;
use rsfx::sql_sqlite::SqliteClient;
use rsfx::{Fiber, Reason, Semaphore};

pub use self::error::FilesError;
pub(crate) use self::managed::{InstanceFileWriter, ManagedPaths};
pub use self::uploads::Uploads;
use crate::{
    api::pack::install_from::PackFormat,
    disk_room::{self, LIMITS},
    failure::{cause, die, fail},
    install::recovery::{Placed, UpdateBackups},
    kinds::{self, FileGuard, Kind, Refusal},
    state::{
        DirectoryInfo, InstanceLocks,
        content_store::{
            ContentStore, PathError, validate_instance_path,
            validate_parent_directories, validate_relative,
        },
        instances::adapters::sqlite::instance_rows,
    },
};
use copal_files::{
    Folder,
    archive::{self, ArchiveError},
};

rsfx::import!({
    DiskFull, ExtractDryRunResult, FileBusy, FileExists, FileNotFound, FolderNotEmpty,
    InstanceFileItem, InstanceFileKind, InstanceFileStat, InstanceFileType, InstanceNotFound,
    InstanceZipRequest, InvalidArchive, InvalidPath, LinkRefused, ManagedByContent,
    ServerOwnedFile,
} from "@amberite/contracts/engine");

/// A folder's refusal of the path, such as one through a link, is the caller's, and a file
/// another program holds may pass once it lets go; any other failure is a defect.
fn io_error<E>(error: std::io::Error, path: &str) -> Failure<E>
where
    E: From<LinkRefused> + From<FileBusy>,
{
    let path = path.to_owned();
    if copal_files::is_held_elsewhere(&error) {
        return fail(FileBusy {
            path,
            cause: cause(&error),
        });
    }
    match error.kind() {
        std::io::ErrorKind::InvalidInput => fail(LinkRefused { path }),
        _ => die(error),
    }
}

/// `archive`'s failure on the zip at `path`.
fn archive_error<E>(error: ArchiveError, path: &str) -> Failure<E>
where
    E: From<DiskFull> + From<InvalidArchive>,
{
    match error {
        ArchiveError::NoRoom { needed, room, .. } => {
            fail(DiskFull { needed, room })
        }
        ArchiveError::Io(error) => die(error),
        error => fail(InvalidArchive {
            path: path.to_owned(),
            cause: cause(&error),
        }),
    }
}

/// A path the caller sent, checked as the instance's kind reads it. `None` is the folder itself.
fn api_path<E: From<InvalidPath>>(
    kind: &dyn Kind,
    path: &str,
) -> Result<Option<String>, Failure<E>> {
    kind.file_path(path).map_err(|_| {
        fail(InvalidPath {
            path: path.to_owned(),
        })
    })
}

/// A path that must name something inside the folder, not the folder itself.
fn inner_path<E: From<InvalidPath>>(
    kind: &dyn Kind,
    path: &str,
) -> Result<String, Failure<E>> {
    api_path(kind, path)?.ok_or_else(|| {
        fail(InvalidPath {
            path: path.to_owned(),
        })
    })
}

fn not_found<E: From<FileNotFound>>(path: &str) -> Failure<E> {
    fail(FileNotFound {
        path: path.to_owned(),
    })
}

/// An instance's folder, opened for one request, and what its kind guards there.
struct Opened {
    folder: Folder,
    guard: Box<dyn FileGuard>,
}

impl Opened {
    /// Refuse an explicit change at `path`.
    fn edit<E>(&self, path: &str) -> Result<(), Failure<E>>
    where
        E: From<ManagedByContent> + From<LinkRefused>,
    {
        let path = path.to_owned();
        match self.guard.edit(&self.folder, &path) {
            Ok(()) => Ok(()),
            Err(Refusal::ManagedByContent) => {
                Err(fail(ManagedByContent { path }))
            }
            Err(Refusal::Link) => Err(fail(LinkRefused { path })),
        }
    }

    /// Refuse placing a file in bulk at `path`, from an upload or a zip.
    fn place<E>(&self, path: &str) -> Result<(), Failure<E>>
    where
        E: From<ManagedByContent> + From<LinkRefused> + From<ServerOwnedFile>,
    {
        self.edit(path)?;
        if self.guard.keeps(&self.folder, path) {
            return Err(fail(ServerOwnedFile {
                path: path.to_owned(),
            }));
        }
        Ok(())
    }
}

/// The files in an instance's folder.
#[derive(Clone)]
pub struct Files {
    pool: SqliteClient,
    directories: DirectoryInfo,
    /// The folder of every instance's, with no link in its own path.
    instances: PathBuf,
    locks: Arc<InstanceLocks>,
    /// The content store's ([`ContentStore::with_files`]).
    store_files: Semaphore,
    backups: UpdateBackups,
}

impl Files {
    pub(crate) fn new(
        pool: SqliteClient,
        directories: DirectoryInfo,
        store: &ContentStore,
        locks: Arc<InstanceLocks>,
        backups: UpdateBackups,
    ) -> Self {
        Self {
            pool,
            directories,
            instances: store.profiles.clone(),
            locks,
            store_files: store.files_lock.clone(),
            backups,
        }
    }

    /// `relative_path` in the instance's folder, or the folder when it is empty. Fails when a link
    /// leads there.
    async fn path(
        &self,
        instance_path: &str,
        relative_path: &str,
    ) -> Result<PathBuf, PathError> {
        validate_instance_path(instance_path)?;
        if !relative_path.is_empty() {
            validate_relative(relative_path)?;
        }
        let path = self.instances.join(instance_path).join(relative_path);
        validate_parent_directories(&self.instances, &path).await?;
        Ok(path)
    }

    /// The instance's kind, which answers what the kinds do differently.
    async fn kind<E: From<InstanceNotFound>>(
        &self,
        id: &str,
    ) -> Result<&'static dyn Kind, Failure<E>> {
        let kind = kinds::of_instance(id, &self.pool)
            .await
            .map_err(die)?
            .ok_or_else(|| {
                fail(InstanceNotFound {
                    instance_id: id.to_owned(),
                })
            })?;
        Ok(kinds::of(&kind))
    }

    async fn root<E: From<InstanceNotFound>>(
        &self,
        id: &str,
    ) -> Result<PathBuf, Failure<E>> {
        let instance = instance_rows::get_instance_by_id(id, &self.pool)
            .await
            .map_err(die)?
            .ok_or_else(|| {
                fail(InstanceNotFound {
                    instance_id: id.to_owned(),
                })
            })?;
        self.path(&instance.path, "").await.map_err(die)
    }

    async fn open<E: From<InstanceNotFound>>(
        &self,
        id: &str,
    ) -> Result<Opened, Failure<E>> {
        self.open_at(id, &self.root(id).await?).await
    }

    async fn open_at<E: From<InstanceNotFound>>(
        &self,
        id: &str,
        root: &Path,
    ) -> Result<Opened, Failure<E>> {
        let folder = Folder::open(root).map_err(die)?;
        let guard = self
            .kind(id)
            .await?
            .file_guard(&self.pool, id, &folder)
            .await
            .map_err(die)?;
        Ok(Opened { folder, guard })
    }

    /// [`change_placing`], for `work` that places no files.
    async fn change<T, E>(
        &self,
        id: &str,
        work: impl FnOnce(Opened) -> Result<T, Failure<E>> + Send + 'static,
    ) -> Result<T, Failure<E>>
    where
        T: Send + 'static,
        E: From<InstanceNotFound> + Send + 'static,
    {
        self.change_placing(id, |files| Ok((work(files)?, Vec::new())))
            .await
    }

    /// Runs `work` on the folder, made if the instance has none yet, holding the instance's lock,
    /// which installs hold so an edit never lands between an install's plan and its writes, and
    /// the content store's files if its kind says so ([`Kind::holds_store_files`]). A request dropped while it waits stops waiting;
    /// once `work` starts it runs to its end, and holds the locks until then. `work` answers what it
    /// placed too, which undoing an unfinished install must not take away.
    async fn change_placing<T, E>(
        &self,
        id: &str,
        work: impl FnOnce(Opened) -> Result<(T, Vec<Placed>), Failure<E>>
        + Send
        + 'static,
    ) -> Result<T, Failure<E>>
    where
        T: Send + 'static,
        E: From<InstanceNotFound> + Send + 'static,
    {
        let this = self.clone();
        let id = id.to_owned();
        let fiber = Fiber::spawn(async move {
            let change = async {
                let root = this.root(&id).await?;
                tokio::fs::create_dir_all(&root).await.map_err(die)?;
                let files = this.open_at(&id, &root).await?;
                rsfx::uninterruptible(async {
                    let (answer, placed) =
                        blocking(move || work(files)).await?;
                    this.backups
                        .keep(&id, &root, &placed)
                        .await
                        .map_err(|error| die(format!("{error:#}")))?;
                    Ok::<_, Failure<E>>(answer)
                })
                .await
            };
            let store = usize::from(this.kind(&id).await?.holds_store_files());
            let change = this.store_files.with_permits(store, change);
            this.locks.content(&id, change).await
        });
        let waiting = fiber.handle();
        let exit =
            rsfx::ensuring(fiber.join(), async move { waiting.interrupt() })
                .await;
        exit.into_result().map_err(|cause| match cause.squash() {
            Reason::Fail { error } => error,
            Reason::Die { defect } => Failure::Die(defect),
            Reason::Interrupt { .. } => die("the change was interrupted"),
        })
    }

    pub(crate) async fn list<E>(
        &self,
        id: &str,
        path: &str,
    ) -> Result<Vec<InstanceFileItem>, Failure<E>>
    where
        E: From<InstanceNotFound>
            + From<InvalidPath>
            + From<FileNotFound>
            + Send
            + 'static,
    {
        let path = api_path(self.kind(id).await?, path)?;
        let files = self.open(id).await?;
        blocking(move || {
            let dir = files
                .folder
                .open_dir(path.as_deref())
                .map_err(|_| not_found(path.as_deref().unwrap_or("/")))?;
            let mut items = Vec::new();
            for entry in dir.entries().map_err(die)?.filter_map(Result::ok) {
                let Ok(name) = entry.file_name().into_string() else {
                    continue;
                };
                if name == ".DS_Store" {
                    continue;
                }
                let Ok(meta) = entry.metadata() else { continue };
                let kind = if meta.file_type().is_symlink() {
                    InstanceFileType::Symlink
                } else if meta.is_dir() {
                    InstanceFileType::Directory
                } else {
                    InstanceFileType::File
                };
                let count = (kind == InstanceFileType::Directory)
                    .then(|| {
                        let entries = entry.open_dir().ok()?.entries().ok()?;
                        Some(entries.count() as u64)
                    })
                    .flatten();
                let path = path
                    .as_ref()
                    .map_or(name.clone(), |path| format!("{path}/{name}"));
                items.push(InstanceFileItem {
                    read_only: files.guard.edit(&files.folder, &path).is_err(),
                    path,
                    name,
                    modified: since_epoch(meta.modified()),
                    created: since_epoch(meta.created()),
                    size: (kind == InstanceFileType::File).then(|| meta.len()),
                    r#type: kind,
                    count,
                });
            }
            Ok(items)
        })
        .await
    }

    /// The file at `path`, opened to be read as it is sent.
    pub(crate) async fn open_file<E>(
        &self,
        id: &str,
        path: &str,
    ) -> Result<std::fs::File, Failure<E>>
    where
        E: From<InstanceNotFound>
            + From<InvalidPath>
            + From<FileNotFound>
            + From<LinkRefused>
            + From<FileBusy>
            + Send
            + 'static,
    {
        let kind = self.kind(id).await?;
        let path = inner_path(kind, path)?;
        let root = self.root(id).await?;
        let files = self.open_at(id, &root).await?;
        // A played instance links its game settings to the ones its instances share.
        let synced = kind
            .is_played()
            .then(|| self.directories.synced_options_dir());
        blocking(move || {
            // Another program holding it says so, and anything else is a defect.
            match files.folder.open_file(&path) {
                Ok(Some(file)) => Ok(file.into_std()),
                Ok(None) => Err(not_found(&path)),
                Err(error)
                    if error.kind() == std::io::ErrorKind::InvalidInput =>
                {
                    if files
                        .folder
                        .metadata(&path)
                        .is_ok_and(|meta| meta.file_type().is_symlink())
                    {
                        synced
                            .and_then(|synced| {
                                synced_file(&root.join(&path), &synced)
                            })
                            .ok_or_else(|| {
                                fail(LinkRefused { path: path.clone() })
                            })
                    } else {
                        Err(not_found(&path))
                    }
                }
                Err(error) if copal_files::is_held_elsewhere(&error) => {
                    Err(fail(FileBusy {
                        cause: cause(&error),
                        path,
                    }))
                }
                Err(error) => Err(die(error)),
            }
        })
        .await
    }

    pub(crate) async fn write<E>(
        &self,
        id: &str,
        path: &str,
        bytes: Vec<u8>,
        create_only: bool,
    ) -> Result<(), Failure<E>>
    where
        E: From<InstanceNotFound>
            + From<InvalidPath>
            + From<FileExists>
            + From<ManagedByContent>
            + From<LinkRefused>
            + From<FileBusy>
            + Send
            + 'static,
    {
        let path = inner_path(self.kind(id).await?, path)?;
        self.change_placing(id, move |files| {
            files.edit(&path)?;
            if create_only && files.folder.exists(&path) {
                return Err(fail(FileExists { path }));
            }
            files
                .folder
                .write(&path, &mut bytes.as_slice())
                .map_err(|error| io_error(error, &path))?;
            Ok(((), vec![path.into()]))
        })
        .await
    }

    pub(crate) async fn create_directory<E>(
        &self,
        id: &str,
        path: &str,
    ) -> Result<(), Failure<E>>
    where
        E: From<InstanceNotFound>
            + From<InvalidPath>
            + From<ManagedByContent>
            + From<LinkRefused>
            + From<FileBusy>
            + Send
            + 'static,
    {
        let path = inner_path(self.kind(id).await?, path)?;
        self.change(id, move |files| {
            files.edit(&path)?;
            files
                .folder
                .create_dir_all(&path)
                .map_err(|error| io_error(error, &path))?;
            Ok(())
        })
        .await
    }

    /// Never onto something that exists.
    pub(crate) async fn rename<E>(
        &self,
        id: &str,
        from: &str,
        to: &str,
    ) -> Result<(), Failure<E>>
    where
        E: From<InstanceNotFound>
            + From<InvalidPath>
            + From<FileNotFound>
            + From<FileExists>
            + From<ManagedByContent>
            + From<LinkRefused>
            + From<FileBusy>
            + Send
            + 'static,
    {
        let kind = self.kind(id).await?;
        let from = inner_path(kind, from)?;
        let to = inner_path(kind, to)?;
        self.change_placing(id, move |files| {
            files.edit(&from)?;
            files.edit(&to)?;
            if !files.folder.exists(&from) {
                return Err(not_found(&from));
            }
            if files.folder.exists(&to) {
                return Err(fail(FileExists { path: to }));
            }
            files
                .folder
                .rename(&from, &to)
                .map_err(|error| io_error(error, &from))?;
            let placed = Placed {
                path: to,
                moved_from: Some(from),
            };
            Ok(((), vec![placed]))
        })
        .await
    }

    /// A folder with something in it needs `recursive`.
    pub(crate) async fn delete<E>(
        &self,
        id: &str,
        path: &str,
        recursive: bool,
    ) -> Result<(), Failure<E>>
    where
        E: From<InstanceNotFound>
            + From<InvalidPath>
            + From<FileNotFound>
            + From<FolderNotEmpty>
            + From<ManagedByContent>
            + From<LinkRefused>
            + From<FileBusy>
            + Send
            + 'static,
    {
        let path = inner_path(self.kind(id).await?, path)?;
        self.change(id, move |files| {
            files.edit(&path)?;
            let meta =
                files.folder.metadata(&path).map_err(|_| not_found(&path))?;
            if meta.is_dir() && !recursive {
                files
                    .folder
                    .remove_empty_dir(&path)
                    .map_err(|_| fail(FolderNotEmpty { path: path.clone() }))?;
            } else {
                files
                    .folder
                    .remove(&path)
                    .map_err(|error| io_error(error, &path))?;
            }
            Ok(())
        })
        .await
    }

    /// Unpack the zip at `source` into `target`, by default the zip's own folder. A dry run only
    /// lists the files that exist already; otherwise they are replaced when `overwrite` says so,
    /// except what the kind keeps ([`FileGuard::keeps`]). A pack's name is reported so the caller can
    /// offer to install it as one.
    pub(crate) async fn extract<E>(
        &self,
        id: &str,
        source: &str,
        target: Option<&str>,
        overwrite: bool,
        dry: bool,
    ) -> Result<Option<ExtractDryRunResult>, Failure<E>>
    where
        E: From<InstanceNotFound>
            + From<InvalidPath>
            + From<FileNotFound>
            + From<ManagedByContent>
            + From<LinkRefused>
            + From<DiskFull>
            + From<InvalidArchive>
            + Send
            + 'static,
    {
        let kind = self.kind(id).await?;
        let source = inner_path(kind, source)?;
        let target = match target {
            Some(target) => api_path(kind, target)?,
            None => {
                source.rsplit_once('/').map(|(parent, _)| parent.to_owned())
            }
        };
        let room = disk_room::room(&self.root(id).await?).map_err(die)?;
        self.change_placing(id, move |files| {
            let folder = &files.folder;
            let file = folder
                .open_file(&source)
                .ok()
                .flatten()
                .ok_or_else(|| not_found(&source))?
                .into_std();
            let mut zip = zip::ZipArchive::new(file)
                .map_err(|error| archive_error(error.into(), &source))?;
            let destination = |entry: &str| match &target {
                Some(target) => format!("{target}/{entry}"),
                None => entry.to_owned(),
            };
            let entries = archive::entries(&mut zip, LIMITS.max_entries)
                .map_err(|error| archive_error(error, &source))?;
            for (entry, _) in &entries {
                files.edit(&destination(entry))?;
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
                let result = ExtractDryRunResult {
                    modpack_name,
                    conflicting_files,
                };
                return Ok((Some(result), Vec::new()));
            }
            // Paths nothing was at before, so a partway failure can take them away again. Files it
            // replaced stay replaced: what they held is already gone.
            let mut created = Vec::new();
            let extracted =
                archive::extract(folder, &mut zip, LIMITS, room, |entry| {
                    let path = destination(entry);
                    let exists = folder.exists(&path);
                    if !exists {
                        created.push(path.clone());
                    }
                    (!exists
                        || (overwrite && !files.guard.keeps(folder, &path)))
                    .then_some(path)
                });
            match extracted {
                Ok(placed) => Ok((
                    None,
                    placed.into_iter().map(|file| file.path.into()).collect(),
                )),
                Err(error) => {
                    for path in created.iter().rev() {
                        let _ = folder.remove(path);
                    }
                    Err(archive_error(error, &source))
                }
            }
        })
        .await
    }

    pub(crate) async fn stat<E>(
        &self,
        id: &str,
        path: &str,
    ) -> Result<InstanceFileStat, Failure<E>>
    where
        E: From<InstanceNotFound>
            + From<InvalidPath>
            + From<FileNotFound>
            + Send
            + 'static,
    {
        let path = api_path(self.kind(id).await?, path)?;
        let files = self.open(id).await?;
        blocking(move || {
            let folder = &files.folder;
            let meta = match &path {
                Some(path) => folder.metadata(path),
                None => {
                    folder.open_dir(None).and_then(|dir| dir.dir_metadata())
                }
            }
            .map_err(|_| not_found(path.as_deref().unwrap_or("/")))?;
            let time = |time: std::io::Result<cap_std::time::SystemTime>| {
                chrono::DateTime::from_timestamp(since_epoch(time) as i64, 0)
                    .unwrap_or_default()
                    .into()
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

    /// Zip a folder into `<folder>.zip`, or paths inside `parent` into `target`. Never over something
    /// that exists.
    #[expect(
        clippy::disallowed_methods,
        reason = "the staged zip is written whole into the folder"
    )]
    pub(crate) async fn zip<E>(
        &self,
        id: &str,
        request: InstanceZipRequest,
    ) -> Result<(), Failure<E>>
    where
        E: From<InstanceNotFound>
            + From<InvalidPath>
            + From<FileNotFound>
            + From<FileExists>
            + From<ManagedByContent>
            + From<LinkRefused>
            + From<ServerOwnedFile>
            + From<FileBusy>
            + Send
            + 'static,
    {
        let kind = self.kind(id).await?;
        let (parent, include, target) = match request {
            InstanceZipRequest::Directory { path } => {
                let path = inner_path(kind, &path)?;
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
                    .map(|name| inner_path(kind, name))
                    .collect::<Result<Vec<_>, _>>()?;
                (
                    api_path(kind, &parent)?,
                    include,
                    inner_path(kind, &target)?,
                )
            }
        };
        let staged = staging(&self.directories)
            .join(format!("zip-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir_all(staging(&self.directories))
            .await
            .map_err(die)?;
        let result = self
            .change_placing(id, {
                let staged = staged.clone();
                move |files| {
                    let folder = &files.folder;
                    files.place(&target)?;
                    if folder.exists(&target) {
                        return Err(fail(FileExists { path: target }));
                    }
                    let mut zip = zip::ZipWriter::new(
                        std::fs::File::create(&staged).map_err(die)?,
                    );
                    for name in &include {
                        let path = match &parent {
                            Some(parent) => format!("{parent}/{name}"),
                            None => name.clone(),
                        };
                        let meta = folder
                            .metadata(&path)
                            .map_err(|_| not_found(name))?;
                        if meta.is_dir() {
                            zip.add_directory(
                                format!("{name}/"),
                                zip::write::SimpleFileOptions::default(),
                            )
                            .map_err(die)?;
                            zip_tree(
                                &mut zip,
                                &folder
                                    .open_dir(Some(&path))
                                    .map_err(|error| io_error(error, &path))?,
                                &format!("{name}/"),
                            )?;
                        } else if meta.is_file() {
                            zip.start_file(
                                name,
                                zip::write::SimpleFileOptions::default()
                                    .large_file(true),
                            )
                            .map_err(die)?;
                            let mut file = folder
                                .open_file(&path)
                                .map_err(|error| io_error(error, &path))?
                                .ok_or_else(|| not_found(name))?;
                            std::io::copy(&mut file, &mut zip).map_err(
                                |error| {
                                    io_error(
                                        copal_files::held_elsewhere(
                                            error, &path,
                                        ),
                                        &path,
                                    )
                                },
                            )?;
                        }
                    }
                    zip.finish().map_err(die)?;
                    folder
                        .write(
                            &target,
                            &mut std::fs::File::open(&staged).map_err(die)?,
                        )
                        .map_err(|error| io_error(error, &target))?;
                    Ok(((), vec![target.into()]))
                }
            })
            .await;
        let _ = tokio::fs::remove_file(&staged).await;
        result
    }

    /// Put staged files in place, all or none: each `(path, staged)` goes to `path` unless the
    /// instance's kind refuses one ([`FileGuard`]).
    pub(crate) async fn place<E>(
        &self,
        id: &str,
        placed: Vec<(String, PathBuf)>,
    ) -> Result<(), Failure<E>>
    where
        E: From<InstanceNotFound>
            + From<ManagedByContent>
            + From<LinkRefused>
            + From<ServerOwnedFile>
            + From<FileBusy>
            + Send
            + 'static,
    {
        self.change_placing(id, move |files| {
            for (path, _) in &placed {
                files.place(path)?;
            }
            for (path, staged) in &placed {
                files
                    .folder
                    .write(path, &mut std::fs::File::open(staged).map_err(die)?)
                    .map_err(|error| io_error(error, path))?;
            }
            Ok((
                (),
                placed.into_iter().map(|(path, _)| path.into()).collect(),
            ))
        })
        .await
    }
}

async fn blocking<T, E>(
    work: impl FnOnce() -> Result<T, Failure<E>> + Send + 'static,
) -> Result<T, Failure<E>>
where
    T: Send + 'static,
    E: Send + 'static,
{
    tokio::task::spawn_blocking(work).await.map_err(die)?
}

fn since_epoch(time: std::io::Result<cap_std::time::SystemTime>) -> u64 {
    time.ok()
        .map(cap_std::time::SystemTime::into_std)
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |since| since.as_secs())
}

/// The file the link at `link` names, when it is one inside `synced`, the engine's own.
fn synced_file(link: &Path, synced: &Path) -> Option<std::fs::File> {
    let target = std::fs::canonicalize(link).ok()?;
    let inside = target.starts_with(std::fs::canonicalize(synced).ok()?);
    inside.then(|| std::fs::File::open(&target).ok()).flatten()
}

/// Where uploads and zips wait before they go in place, outside every instance's folder.
fn staging(directories: &DirectoryInfo) -> PathBuf {
    directories.caches_dir().join("staging")
}

/// Add `dir` to `zip` under `prefix`, skipping links.
fn zip_tree<E>(
    zip: &mut zip::ZipWriter<std::fs::File>,
    dir: &cap_std::fs::Dir,
    prefix: &str,
) -> Result<(), Failure<E>>
where
    E: From<LinkRefused> + From<FileBusy>,
{
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .large_file(true);
    for entry in dir.entries().map_err(die)?.filter_map(Result::ok) {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let kind = entry.file_type().map_err(die)?;
        let path = format!("{prefix}{name}");
        if kind.is_dir() {
            zip.add_directory(format!("{path}/"), options)
                .map_err(die)?;
            zip_tree(
                zip,
                &copal_files::open_child(dir, &name, &path)
                    .map_err(|error| io_error(error, &path))?,
                &format!("{path}/"),
            )?;
        } else if kind.is_file() {
            zip.start_file(&path, options).map_err(die)?;
            let mut file = copal_files::open_plain(dir, &name, &path)
                .map_err(|error| io_error(error, &path))?;
            std::io::copy(&mut file, zip).map_err(|error| {
                io_error(copal_files::held_elsewhere(error, &path), &path)
            })?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine_rpcs::{ExtractInstanceZipError, WriteInstanceFileError};
    use crate::state::tests::{add_instance, engine};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;

    #[tokio::test]
    async fn a_dropped_change_stops_waiting_and_a_started_one_finishes_holding_the_lock()
     {
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path().into()).await;
        add_instance(&engine, "a", "A").await;
        let ran = Arc::new(AtomicBool::new(false));
        let work = |ran: Arc<AtomicBool>| {
            move |_: Opened| {
                ran.store(true, Ordering::SeqCst);
                Ok::<_, Failure<InstanceNotFound>>(())
            }
        };

        // Dropped while another change holds the lock: it never runs.
        let (release, held) = tokio::sync::oneshot::channel::<()>();
        let holder = tokio::spawn({
            let engine = Arc::clone(&engine);
            async move { engine.instance_locks.content("a", held).await }
        });
        tokio::task::yield_now().await;
        let waiting = engine.files.change("a", work(Arc::clone(&ran)));
        assert!(
            tokio::time::timeout(Duration::from_millis(50), waiting)
                .await
                .is_err()
        );
        tokio::task::yield_now().await;
        release.send(()).unwrap();
        holder.await.unwrap().unwrap();
        engine.instance_locks.content("a", async {}).await;
        assert!(!ran.load(Ordering::SeqCst), "a dropped change never runs");

        // Dropped once its work started: the work ends, and holds the lock until then.
        let (started, starting) = std::sync::mpsc::channel();
        let (finish, finishing) = std::sync::mpsc::channel::<()>();
        let running = tokio::spawn({
            let engine = Arc::clone(&engine);
            let ran = Arc::clone(&ran);
            async move {
                engine
                    .files
                    .change("a", move |_: Opened| {
                        started.send(()).unwrap();
                        finishing.recv().unwrap();
                        ran.store(true, Ordering::SeqCst);
                        Ok::<_, Failure<InstanceNotFound>>(())
                    })
                    .await
            }
        });
        tokio::task::spawn_blocking(move || starting.recv().unwrap())
            .await
            .unwrap();
        running.abort();
        let next = tokio::spawn(async move {
            engine
                .instance_locks
                .content("a", async { ran.load(Ordering::SeqCst) })
                .await
        });
        for _ in 0..10 {
            tokio::task::yield_now().await;
        }
        assert!(!next.is_finished());
        finish.send(()).unwrap();
        assert!(next.await.unwrap(), "the lock waits for the started work");
    }

    // Another program holding a file, and a full disk, are hard to make on demand: these check
    // what they become.
    #[test]
    fn a_held_file_is_busy_and_other_io_is_a_defect() {
        let busy = io_error::<WriteInstanceFileError>(
            std::io::ErrorKind::ResourceBusy.into(),
            "world/level.dat",
        );
        assert!(
            matches!(&busy, Failure::Fail(WriteInstanceFileError::FileBusy(error)) if error.path == "world/level.dat"),
            "{busy:?}"
        );
        #[cfg(windows)]
        {
            let sharing = io_error::<WriteInstanceFileError>(
                std::io::Error::from_raw_os_error(32),
                "world/level.dat",
            );
            assert!(
                matches!(
                    sharing,
                    Failure::Fail(WriteInstanceFileError::FileBusy(_))
                ),
                "{sharing:?}"
            );
        }
        let other = io_error::<WriteInstanceFileError>(
            std::io::ErrorKind::PermissionDenied.into(),
            "a",
        );
        assert!(matches!(other, Failure::Die(_)), "{other:?}");
    }

    #[test]
    fn no_room_is_a_full_disk() {
        let full = archive_error::<ExtractInstanceZipError>(
            ArchiveError::NoRoom {
                what: "the zip".into(),
                needed: Some(10),
                room: 3,
            },
            "pack.zip",
        );
        assert!(
            matches!(
                full,
                Failure::Fail(ExtractInstanceZipError::DiskFull(DiskFull {
                    needed: Some(10),
                    room: 3
                }))
            ),
            "{full:?}"
        );
    }
}
