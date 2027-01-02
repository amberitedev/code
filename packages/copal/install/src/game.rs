//! Downloading what a version of Minecraft starts from.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use futures::{StreamExt, TryStreamExt, stream};
use url::Url;
use zip::result::{ZipError, ZipResult};

use crate::InstallError;
use crate::download::{
    DownloadError, Downloads, Existing, Hash, Source, copy, download, is_right,
    on_disk, replace,
};
use crate::folders::Folders;
use crate::meta::minecraft::{
    AssetsIndex, Download, DownloadType, Library, LoggingConfiguration,
    LoggingSide,
};
use crate::meta::util::get_path_from_artifact;
use crate::version::ResolvedVersion;

/// How many files download side by side, if the program's [`Downloads`] lets them.
const AT_ONCE: usize = 16;
const LIBRARIES_URL: &str = "https://libraries.minecraft.net/";

/// One version of Minecraft, with its loader, on this computer.
pub struct Install<'a> {
    pub folders: &'a Folders,
    pub version: &'a ResolvedVersion,
    pub java_arch: &'a str,
    /// Whether the version is 1.19 or newer, which runs natively on Apple's own chips.
    pub minecraft_updated: bool,
    /// What happens to files that are already there. A repair replaces those that are not right.
    pub existing: Existing,
}

struct Job {
    source: Source,
    bytes: u64,
    to: Target,
}

enum Target {
    File(PathBuf),
    /// A library whose address is a guess: that nothing is there is not an error.
    Guess(PathBuf),
    Asset {
        path: PathBuf,
        /// The places versions before 1.7 want it at too, one for each of its names.
        legacy: Vec<PathBuf>,
    },
    /// A jar of native code to unpack in this folder.
    Natives(PathBuf),
}

impl Job {
    /// The file it downloads, if it keeps one.
    fn file(&self) -> Option<&Path> {
        match &self.to {
            Target::File(path)
            | Target::Guess(path)
            | Target::Asset { path, .. } => Some(path),
            Target::Natives(_) => None,
        }
    }

    /// Whether a repair has something to do for it.
    async fn is_needed(&self) -> Result<bool, DownloadError> {
        let Some(path) = self.file() else {
            return Ok(true);
        };
        let right = is_right(&self.source, path).await?;
        let copies = matches!(&self.to, Target::Asset { legacy, .. } if !legacy.is_empty());
        Ok(!right || copies)
    }
}

impl Install<'_> {
    /// Downloads what is missing of the game a player runs. `progress` gets the bytes that are done
    /// and how many there are.
    pub async fn game(
        &self,
        downloads: &impl Downloads,
        progress: &(dyn Fn(u64, u64) + Send + Sync),
    ) -> Result<(), InstallError> {
        let index = self.asset_index(downloads).await?;
        let mut jobs = self.libraries(self.version.libraries.iter())?;
        let client = self.version.file(DownloadType::Client)?;
        self.add(&mut jobs, client, self.folders.client_jar(&self.version.id));
        self.add_log_config(&mut jobs);
        self.add_assets(&mut jobs, &index);
        run(downloads, jobs, self.existing, progress).await
    }

    /// Downloads what is missing of a server on `game_version`: its jar and its libraries.
    pub async fn server(
        &self,
        game_version: &str,
        downloads: &impl Downloads,
        progress: &(dyn Fn(u64, u64) + Send + Sync),
    ) -> Result<(), InstallError> {
        let mut jobs = self.libraries(
            self.version
                .libraries
                .iter()
                .filter(|library| !library.is_native()),
        )?;
        let server = self.version.file(DownloadType::Server)?;
        self.add(&mut jobs, server, self.folders.server_jar(game_version));
        run(downloads, jobs, self.existing, progress).await
    }

    /// Downloads how the game writes its log, when that is missing.
    pub async fn log_config(
        &self,
        downloads: &impl Downloads,
    ) -> Result<(), InstallError> {
        let mut jobs = Vec::new();
        self.add_log_config(&mut jobs);
        run(downloads, jobs, self.existing, &|_, _| ()).await
    }

    /// A file the game cannot start without that is gone. What a loader's install steps made counts
    /// too, so installing again runs them again.
    pub fn missing_file(&self) -> Result<Option<PathBuf>, InstallError> {
        let client = self.folders.client_jar(&self.version.id);
        if !exists(&client)? {
            return Ok(Some(client));
        }
        for library in &self.version.libraries {
            if !library.applies(self.java_arch, self.minecraft_updated)
                || !library.include_in_classpath
                || library.native_classifier(self.java_arch).is_some()
            {
                continue;
            }
            let path = self.library_path(library)?;
            if !exists(&path)? {
                return Ok(Some(path));
            }
        }
        Ok(None)
    }

    fn library_path(&self, library: &Library) -> Result<PathBuf, InstallError> {
        let path = get_path_from_artifact(&library.name)?;
        Ok(self.folders.libraries().join(path))
    }

    /// Whether a server starts with `library` by name. Mojang's rules are for the game, which has
    /// another version of some libraries on macOS.
    fn server_names(&self, library: &Library) -> Result<bool, InstallError> {
        let Some(arguments) = &self.version.server_arguments else {
            return Ok(false);
        };
        let path = get_path_from_artifact(&library.name)?;
        Ok(arguments.iter().any(|argument| argument.contains(&path)))
    }

    fn wants(&self, path: &Path) -> bool {
        self.existing == Existing::Replace || !path.exists()
    }

    fn add(&self, jobs: &mut Vec<Job>, file: &Download, path: PathBuf) {
        if self.wants(&path) {
            jobs.push(Job {
                source: Source {
                    url: file.url.to_string(),
                    hash: Hash::Sha1(file.sha1),
                    max_bytes: None,
                },
                bytes: file.size.into(),
                to: Target::File(path),
            });
        }
    }

    async fn asset_index(
        &self,
        downloads: &impl Downloads,
    ) -> Result<AssetsIndex, InstallError> {
        let index = &self.version.asset_index;
        let path = self.folders.asset_index(&index.id);
        if self.wants(&path) {
            let source = Source {
                url: index.url.to_string(),
                hash: Hash::Sha1(index.sha1),
                max_bytes: None,
            };
            download(downloads, &source, &path, self.existing, &|_| ()).await?;
        }
        let read = tokio::fs::read(&path).await;
        let bytes = read.map_err(|error| DownloadError::disk(&path, error))?;
        serde_json::from_slice(&bytes)
            .map_err(|source| InstallError::Json { path, source })
    }

    fn add_assets(&self, jobs: &mut Vec<Job>, index: &AssetsIndex) {
        let with_legacy = self.version.assets == "legacy";
        let mut assets = HashMap::new();
        for (name, asset) in &index.objects {
            let (_, legacy) = assets
                .entry(self.folders.asset(asset.hash))
                .or_insert_with(|| (asset, Vec::new()));
            let path = self.folders.legacy_asset(name);
            if with_legacy && self.wants(&path) {
                legacy.push(path);
            }
        }
        for (path, (asset, legacy)) in assets {
            if legacy.is_empty() && !self.wants(&path) {
                continue;
            }
            let hash = asset.hash.to_string();
            jobs.push(Job {
                source: Source {
                    url: format!(
                        "https://resources.download.minecraft.net/{}/{hash}",
                        &hash[..2]
                    ),
                    hash: Hash::Sha1(asset.hash),
                    max_bytes: None,
                },
                bytes: asset.size.into(),
                to: Target::Asset { path, legacy },
            });
        }
    }

    fn add_log_config(&self, jobs: &mut Vec<Job>) {
        let config = self
            .version
            .logging
            .as_ref()
            .and_then(|logging| logging.get(&LoggingSide::Client));
        let Some(LoggingConfiguration::Log4j2Xml { file, .. }) = config else {
            return;
        };
        let path = self.folders.log_config(&file.id);
        if self.wants(&path) {
            jobs.push(Job {
                source: Source {
                    url: file.url.to_string(),
                    hash: Hash::Sha1(file.sha1),
                    max_bytes: None,
                },
                bytes: file.size.into(),
                to: Target::File(path),
            });
        }
    }

    fn libraries<'l>(
        &self,
        libraries: impl Iterator<Item = &'l Library>,
    ) -> Result<Vec<Job>, InstallError> {
        let mut jobs = Vec::new();
        for library in libraries {
            let needed = self.server_names(library)?;
            let wanted = needed
                || library.applies(self.java_arch, self.minecraft_updated);
            if !wanted || !library.downloadable {
                continue;
            }
            if let Some(native) = library.native_download(self.java_arch)? {
                jobs.push(Job {
                    source: Source {
                        url: native.url.into(),
                        hash: native
                            .sha1
                            .map_or(Hash::NotPublished, Hash::Sha1),
                        max_bytes: None,
                    },
                    bytes: native.size.unwrap_or_default().into(),
                    to: Target::Natives(self.folders.natives(&self.version.id)),
                });
                continue;
            }
            // Its native code is for other systems.
            if library.is_native() {
                continue;
            }
            let path = self.library_path(library)?;
            if !self.wants(&path) {
                continue;
            }
            let artifact = library
                .downloads
                .as_ref()
                .and_then(|downloads| downloads.artifact.as_ref())
                .and_then(|file| Some((file.url.as_ref()?, file)));
            jobs.push(match artifact {
                Some((url, file)) => Job {
                    source: Source {
                        url: Url::to_string(url),
                        hash: Hash::Sha1(file.sha1),
                        max_bytes: None,
                    },
                    bytes: file.size.into(),
                    to: Target::File(path),
                },
                None => Job {
                    source: Source {
                        url: format!(
                            "{}{}",
                            library.url.as_deref().unwrap_or(LIBRARIES_URL),
                            get_path_from_artifact(&library.name)?
                        ),
                        hash: Hash::NotPublished,
                        max_bytes: None,
                    },
                    bytes: 0,
                    to: if needed {
                        Target::File(path)
                    } else {
                        Target::Guess(path)
                    },
                },
            });
        }
        Ok(jobs)
    }
}

/// Runs every job, until one fails.
async fn run(
    downloads: &impl Downloads,
    mut jobs: Vec<Job>,
    existing: Existing,
    progress: &(dyn Fn(u64, u64) + Send + Sync),
) -> Result<(), InstallError> {
    // Some versions list a library twice. A known address wins over a guess.
    jobs.sort_by_key(|job| matches!(job.to, Target::Guess(_)));
    let mut files = HashSet::new();
    let mut natives = HashSet::new();
    jobs.retain(|job| match job.file() {
        Some(path) => files.insert(path.to_owned()),
        None => natives.insert(job.source.url.clone()),
    });
    if existing == Existing::Replace {
        // All of them first: a broken one in use stops a repair before it replaces the others.
        jobs = stream::iter(jobs)
            .map(|job| async move {
                let needed = job.is_needed().await?;
                Ok::<_, DownloadError>(needed.then_some(job))
            })
            .buffer_unordered(AT_ONCE)
            .try_filter_map(|job| std::future::ready(Ok(job)))
            .try_collect()
            .await?;
    }
    let total = jobs.iter().map(|job| job.bytes).sum();
    let done = AtomicU64::new(0);
    progress(0, total);

    stream::iter(jobs)
        .map(|job| {
            let done = &done;
            async move {
                // A try that starts over counts only once it is past the one before it.
                let counted = AtomicU64::new(0);
                let count = |bytes: u64| {
                    let bytes = bytes.min(job.bytes);
                    let before = counted.fetch_max(bytes, Ordering::Relaxed);
                    let more = bytes.saturating_sub(before);
                    if more > 0 {
                        let done = done.fetch_add(more, Ordering::Relaxed);
                        progress(done + more, total);
                    }
                };
                finish(downloads, &job, existing, &count).await?;
                count(job.bytes);
                Ok::<_, InstallError>(())
            }
        })
        .buffer_unordered(AT_ONCE)
        .try_collect()
        .await
}

async fn finish(
    downloads: &impl Downloads,
    job: &Job,
    existing: Existing,
    progress: &(dyn Fn(u64) + Send + Sync),
) -> Result<(), InstallError> {
    let source = &job.source;
    match &job.to {
        Target::File(path) => {
            download(downloads, source, path, existing, progress).await?;
        }
        Target::Guess(path) => {
            match download(downloads, source, path, existing, progress).await {
                Err(DownloadError::NoAnswer { url, .. }) => {
                    tracing::debug!("No library at {url}");
                }
                downloaded => downloaded?,
            }
        }
        Target::Asset { path, legacy } => {
            if existing == Existing::Replace || !path.exists() {
                download(downloads, source, path, existing, progress).await?;
            }
            for legacy in legacy {
                copy(path, legacy, existing).await?;
            }
        }
        Target::Natives(folder) => {
            tokio::fs::create_dir_all(folder)
                .await
                .map_err(|error| DownloadError::disk(folder, error))?;
            let jar = downloads.fetch(source, folder, progress).await?;
            unpack(jar, folder.clone(), source.url.clone()).await?;
        }
    }
    Ok(())
}

/// Unpacks native code. A jar that cannot be unpacked is only logged: some versions list natives
/// they start without. A full disk is an error, and so is a broken file in use.
async fn unpack(
    jar: tempfile::TempPath,
    folder: PathBuf,
    url: String,
) -> Result<(), InstallError> {
    tokio::task::spawn_blocking(move || {
        let error = match unpack_files(&jar, &folder) {
            Ok(Ok(())) => return Ok(()),
            Ok(Err(error)) => error,
            Err(ZipError::Io(error)) => DownloadError::disk(&folder, error),
            Err(error) => {
                tracing::error!(
                    "Could not unpack the natives in {url}: {error}"
                );
                return Ok(());
            }
        };
        if matches!(
            error,
            DownloadError::DiskFull(_) | DownloadError::InUse { .. }
        ) {
            return Err(error.into());
        }
        tracing::error!("Could not unpack the natives in {url}: {error:?}");
        Ok(())
    })
    .await?
}

/// Puts every file of `jar` in `folder`, whole. One that a running game has loaded stays when it is
/// right. The inner error is about writing one.
fn unpack_files(
    jar: &Path,
    folder: &Path,
) -> ZipResult<Result<(), DownloadError>> {
    let mut archive = zip::ZipArchive::new(std::fs::File::open(jar)?)?;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index)?;
        let name = entry.enclosed_name().ok_or(ZipError::InvalidArchive(
            "a file is outside its folder".into(),
        ))?;
        if entry.is_dir() {
            continue;
        }
        let to = folder.join(name);
        let parent = to.parent().unwrap_or(folder);
        let written = std::fs::create_dir_all(parent)
            .and_then(|()| on_disk(&mut entry, parent));
        let file = match written {
            Ok(file) => file,
            Err(error) => return Ok(Err(DownloadError::disk(&to, error))),
        };
        if let Err(source) = replace(file, &to) {
            return Ok(Err(if is_loaded(&to, &source) {
                DownloadError::InUse { path: to, source }
            } else {
                DownloadError::disk(&to, source)
            }));
        }
    }
    Ok(Ok(()))
}

/// Whether `error`, from replacing `path`, means that a program has loaded it as native code. Windows
/// then denies access, as it does for a read-only file, and lets others open it as usual.
fn is_loaded(path: &Path, error: &std::io::Error) -> bool {
    cfg!(windows)
        && error.kind() == std::io::ErrorKind::PermissionDenied
        && std::fs::metadata(path)
            .is_ok_and(|it| it.is_file() && !it.permissions().readonly())
}

fn exists(path: &Path) -> Result<bool, DownloadError> {
    path.try_exists()
        .map_err(|error| DownloadError::disk(path, error))
}
