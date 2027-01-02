use crate::Engine;
use crate::api::instance::CONFIG_FILE_EXTENSIONS;
use crate::install::new_worlds::NewWorlds;
use crate::install::{
    InstallPhaseDetails, InstallPhaseId, InstallProgressReporter,
};
use crate::pack::install_from::{
    EnvType, PackFileHash, set_instance_information,
};
use crate::saved::Freshness;
use ::instances::{
    ProjectType,
    adapters::sqlite::modpack_rows::{ModpackFiles, save_modpack_files},
    io,
};
use anyhow::{Context, anyhow, bail};
use rsfx::sql_sqlite::SqliteClient;
use shared::safe_path::SafeRelativeUtf8UnixPathBuf;
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use super::install_from::{CreatePack, CreatePackFile, PackFormat};
use std::io::{BufReader, Cursor, ErrorKind, Read, Seek, Write};
use std::path::Path;

rsfx::import!({ SideSupport } from "@amberite/contracts/modrinth");

type ExtractProgressFn<'a> = dyn FnMut(u64) -> Pin<Box<dyn Future<Output = crate::Result<()>> + Send + 'a>>
    + Send
    + 'a;
type HashProgressFn<'a> = dyn FnMut(u64) -> crate::Result<()> + Send + 'a;
const MRPACK_WARNING_IGNORED_EXTENSIONS: &[&str] = &["rpo"];

fn is_ignored_mrpack_warning_file(path: &str) -> bool {
    Path::new(path)
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            CONFIG_FILE_EXTENSIONS
                .iter()
                .chain(MRPACK_WARNING_IGNORED_EXTENSIONS)
                .any(|candidate| extension.eq_ignore_ascii_case(candidate))
        })
}

trait ZipReadSeek: Read + Seek + Send {}

impl<T: Read + Seek + Send> ZipReadSeek for T {}

type MrpackZipArchive = zip::ZipArchive<Box<dyn ZipReadSeek>>;

#[derive(Clone)]
struct MrpackZipEntry {
    name: String,
    size: u64,
}

struct MrpackZipReader {
    archive: Arc<std::sync::Mutex<MrpackZipArchive>>,
    entries: Vec<MrpackZipEntry>,
}

impl MrpackZipReader {
    async fn new(file: &CreatePackFile) -> crate::Result<Self> {
        let source = match file {
            CreatePackFile::Bytes(bytes) => either::Either::Left(bytes.clone()),
            CreatePackFile::Downloaded(file) => {
                either::Either::Right(file.path().to_path_buf())
            }
            CreatePackFile::Path(path) => either::Either::Right(path.clone()),
        };
        tokio::task::spawn_blocking(move || -> crate::Result<Self> {
            let source: Box<dyn ZipReadSeek> = match source {
                either::Either::Left(bytes) => Box::new(Cursor::new(bytes)),
                either::Either::Right(path) => {
                    Box::new(BufReader::new(std::fs::File::open(path)?))
                }
            };
            let mut archive = zip::ZipArchive::new(source).context(
                crate::ErrorKind::InputError(
                    "failed to read input modpack zip".to_string(),
                ),
            )?;
            let entries = (0..archive.len())
                .map(|index| -> crate::Result<MrpackZipEntry> {
                    let entry = archive.by_index_raw(index)?;
                    Ok(MrpackZipEntry {
                        name: entry.name()?.into_owned(),
                        size: entry.size(),
                    })
                })
                .collect::<crate::Result<Vec<_>>>()?;
            Ok(Self {
                archive: Arc::new(std::sync::Mutex::new(archive)),
                entries,
            })
        })
        .await?
    }

    fn entries(&self) -> &[MrpackZipEntry] {
        &self.entries
    }

    async fn read_entry_to_string(
        &mut self,
        index: usize,
    ) -> crate::Result<String> {
        let archive = Arc::clone(&self.archive);
        tokio::task::spawn_blocking(move || -> crate::Result<String> {
            let mut archive = archive
                .lock()
                .map_err(|_| anyhow!("modpack ZIP reader lock poisoned"))?;
            let mut entry = archive.by_index(index)?;
            let mut value = String::new();
            entry.read_to_string(&mut value)?;
            Ok(value)
        })
        .await?
    }

    async fn hash_entry(
        &mut self,
        index: usize,
        mut progress: Option<&mut HashProgressFn<'_>>,
    ) -> crate::Result<(u64, String)> {
        let archive = Arc::clone(&self.archive);
        let (sender, mut receiver) = tokio::sync::mpsc::channel(1);
        let task = tokio::task::spawn_blocking(move || -> crate::Result<_> {
            let mut archive = archive
                .lock()
                .map_err(|_| anyhow!("modpack ZIP reader lock poisoned"))?;
            hash_zip_entry(archive.by_index(index)?, |bytes| {
                sender
                    .blocking_send(bytes)
                    .map_err(|_| anyhow!("modpack hashing cancelled"))
            })
        });
        while let Some(bytes) = receiver.recv().await {
            if let Some(progress) = progress.as_mut() {
                progress(bytes)?;
            }
        }
        task.await?
    }

    async fn extract_entry(
        &mut self,
        index: usize,
        path: &Path,
        semaphore: &::instances::io::IoSemaphore,
        mut progress: Option<&mut ExtractProgressFn<'_>>,
    ) -> crate::Result<(u64, String)> {
        let _permit = semaphore.0.acquire().await?;
        let archive = Arc::clone(&self.archive);
        let destination = path.to_path_buf();
        let path = destination.clone();
        let (sender, mut receiver) = tokio::sync::mpsc::channel(1);
        let task = tokio::task::spawn_blocking(move || -> crate::Result<_> {
            let mut archive = archive
                .lock()
                .map_err(|_| anyhow!("modpack ZIP reader lock poisoned"))?;
            extract_zip_entry(archive.by_index(index)?, &path, |bytes| {
                sender
                    .blocking_send(bytes)
                    .map_err(|_| anyhow!("modpack extraction cancelled"))
            })
        });
        while let Some(bytes) = receiver.recv().await {
            if let Some(progress) = progress.as_mut() {
                progress(bytes).await?;
            }
        }
        let (temporary, size, hash) = task.await??;
        // Keep publication in this task so cancellation cannot detach a pending rename.
        io::before_change();
        #[expect(
            clippy::disallowed_methods,
            reason = "each caller puts what it placed on disk before it goes on"
        )]
        temporary.persist(&destination).map_err(|error| {
            io::IOError::with_path(error.error, &destination)
        })?;
        Ok((size, hash))
    }
}

fn hash_zip_entry(
    mut reader: impl Read,
    mut progress: impl FnMut(u64) -> crate::Result<()>,
) -> crate::Result<(u64, String)> {
    let mut hasher = sha1_smol::Sha1::new();
    let mut size = 0;
    let mut buffer = vec![0; 262144];
    loop {
        let bytes_read = reader.read(&mut buffer)?;
        if bytes_read == 0 {
            break;
        }
        hasher.update(&buffer[..bytes_read]);
        size += bytes_read as u64;
        progress(bytes_read as u64)?;
    }
    Ok((size, hasher.digest().to_string()))
}

pub(crate) async fn get_external_files_from_mrpack(
    state: &Engine,
    file: &CreatePackFile,
    mut progress: impl FnMut(u64, u64) -> crate::Result<()> + Send,
) -> crate::Result<Vec<String>> {
    let mut zip_reader = MrpackZipReader::new(file).await?;
    let Some(manifest_idx) = zip_reader
        .entries()
        .iter()
        .position(|entry| matches!(entry.name.as_str(), "modrinth.index.json"))
    else {
        bail!(crate::ErrorKind::InputError(
            "no pack manifest found in mrpack".to_string(),
        ));
    };

    let manifest = zip_reader.read_entry_to_string(manifest_idx).await?;
    let pack: PackFormat = serde_json::from_str(&manifest)?;
    let mut destinations = HashMap::<String, String>::new();
    for file in &pack.files {
        if file.env.as_ref().is_some_and(|env| {
            env.get(&EnvType::Client) == Some(&SideSupport::Unsupported)
        }) {
            continue;
        }
        let path = file.path.as_str();
        if ::instances::paths::is_managed_content_path(path) {
            let canonical = path.trim_end_matches(".disabled").to_string();
            if let Some(previous) =
                destinations.insert(canonical, path.to_string())
            {
                bail!(crate::ErrorKind::InputError(format!(
                    "modpack content paths {previous} and {path} refer to the same file"
                )));
            }
        }
    }
    for entry in zip_reader.entries() {
        let name = entry.name.as_str();
        let Some(path) = name
            .strip_prefix("overrides/")
            .or_else(|| name.strip_prefix("client-overrides/"))
        else {
            continue;
        };
        if ::instances::paths::is_managed_content_path(path) {
            let canonical = path.trim_end_matches(".disabled").to_string();
            if let Some(previous) =
                destinations.insert(canonical, path.to_string())
            {
                // Overrides may replace the same physical path, but must not change its enabled form.
                if previous != path {
                    bail!(crate::ErrorKind::InputError(format!(
                        "modpack content paths {previous} and {path} refer to the same file"
                    )));
                }
            }
        }
    }

    let mut candidates = pack
        .files
        .into_iter()
        .filter_map(|file| {
            let path = file.path.as_str();
            if is_ignored_mrpack_warning_file(path) {
                return None;
            }
            let hash = file.hashes.get(&PackFileHash::Sha1)?.clone();
            let file_name = path.rsplit('/').next()?.to_string();
            Some((file_name, hash))
        })
        .collect::<Vec<_>>();

    let override_entries = zip_reader
        .entries()
        .iter()
        .enumerate()
        .filter_map(|(index, entry)| {
            let path = entry.name.as_str();
            let relative_path = external_override_relative_path(path)?;
            let file_name = relative_path.rsplit('/').next()?.to_string();
            Some((index, file_name, entry.size))
        })
        .collect::<Vec<_>>();

    let total_bytes = override_entries
        .iter()
        .map(|(_, _, size)| size)
        .sum::<u64>();
    let min_delta = (total_bytes / 200).max(256 * 1024);
    let mut current_bytes = 0_u64;
    let mut last_reported_bytes = 0_u64;
    let mut report_progress = |bytes_read: u64| {
        current_bytes = current_bytes.saturating_add(bytes_read);
        if current_bytes >= total_bytes
            || current_bytes.saturating_sub(last_reported_bytes) < min_delta
        {
            return Ok(());
        }

        last_reported_bytes = current_bytes;
        progress(current_bytes.min(total_bytes), total_bytes)
    };

    for (index, file_name, _) in override_entries {
        let (_, hash) = zip_reader
            .hash_entry(index, Some(&mut report_progress))
            .await?;
        candidates.push((file_name, hash));
    }

    if candidates.is_empty() {
        return Ok(Vec::new());
    }

    let hashes = candidates
        .iter()
        .map(|(_, hash)| hash.as_str())
        .collect::<Vec<_>>();
    let recognized = match state.modrinth.files(&hashes, Freshness::Any).await {
        Ok(files) => files,
        Err(err) => {
            tracing::warn!("Failed to look up files in imported mrpack: {err}");
            HashMap::new()
        }
    };

    let mut external_files = candidates
        .into_iter()
        .filter_map(|(file_name, hash)| {
            (!recognized.contains_key(&hash)).then_some(file_name)
        })
        .collect::<Vec<_>>();
    external_files.sort();
    external_files.dedup();
    Ok(external_files)
}

pub(crate) async fn get_external_file_hashing_size_from_mrpack(
    file: &CreatePackFile,
) -> crate::Result<u64> {
    let zip_reader = MrpackZipReader::new(file).await?;
    Ok(zip_reader
        .entries()
        .iter()
        .filter_map(|entry| {
            let path = entry.name.as_str();
            external_override_relative_path(path).map(|_| entry.size)
        })
        .sum())
}

fn external_override_relative_path(path: &str) -> Option<&str> {
    let relative_path = path
        .strip_prefix("overrides/")
        .or_else(|| path.strip_prefix("client-overrides/"))?;
    (!path.ends_with('/')
        && !is_ignored_mrpack_warning_file(relative_path)
        && ProjectType::get_from_parent_folder(relative_path).is_some())
    .then_some(relative_path)
}

fn extract_zip_entry(
    mut reader: impl Read,
    path: &Path,
    mut progress: impl FnMut(u64) -> crate::Result<()>,
) -> crate::Result<(tempfile::TempPath, u64, String)> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| io::IOError::with_path(error, parent))?;
    }
    let parent = path.parent().ok_or_else(|| {
        io::IOError::from(std::io::Error::other(
            "could not get parent directory for temporary file",
        ))
    })?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|error| io::IOError::with_path(error, parent))?;
    let mut hasher = sha1_smol::Sha1::new();
    let mut size = 0;
    let mut buffer = vec![0; 262144];
    loop {
        let bytes_read = reader.read(&mut buffer)?;
        if bytes_read == 0 {
            break;
        }
        temporary
            .write_all(&buffer[..bytes_read])
            .map_err(|error| io::IOError::with_path(error, temporary.path()))?;
        hasher.update(&buffer[..bytes_read]);
        size += bytes_read as u64;
        progress(bytes_read as u64)?;
    }
    temporary
        .flush()
        .map_err(|error| io::IOError::with_path(error, temporary.path()))?;
    Ok((
        temporary.into_temp_path(),
        size,
        hasher.digest().to_string(),
    ))
}

/// Installs a pack on a server. Gathers its new worlds in `worlds`, for the caller to move in.
pub(crate) async fn install_on_server(
    state: &Engine,
    create_pack: CreatePack,
    reporter: InstallProgressReporter,
    preserve_icon: bool,
    worlds: &NewWorlds,
) -> crate::Result<()> {
    let file = create_pack.file;
    let description = create_pack.description.clone();
    let icon = create_pack.description.icon;
    let project_id = create_pack.description.project_id;
    let version_id = create_pack.description.version_id;
    let instance_id = create_pack.description.instance_id;
    let icon_exists = preserve_icon || icon.is_some();

    let mut zip_reader = MrpackZipReader::new(&file).await?;
    let instance_full_path =
        crate::api::instance::get_full_path(state, &instance_id).await?;
    let modpack_details = InstallPhaseDetails::Modpack {
        project_id: project_id.clone(),
        version_id: version_id.clone(),
        title: description.override_title.clone(),
    };
    reporter
        .update(
            InstallPhaseId::ReadingPackManifest,
            None,
            modpack_details.clone(),
        )
        .await?;

    // Extract index of modrinth.index.json
    let Some(manifest_idx) = zip_reader
        .entries()
        .iter()
        .position(|f| matches!(f.name.as_str(), "modrinth.index.json"))
    else {
        bail!(crate::ErrorKind::InputError(
            "no pack manifest found in mrpack".to_string(),
        ));
    };

    let mut manifest = String::new();
    manifest.push_str(&zip_reader.read_entry_to_string(manifest_idx).await?);

    let pack: PackFormat = serde_json::from_str(&manifest)?;
    if &*pack.game != "minecraft" {
        bail!(crate::ErrorKind::InputError(
            "pack does not support Minecraft".to_string(),
        ));
    }

    reporter
        .update(InstallPhaseId::ResolvingPack, None, modpack_details.clone())
        .await?;

    // Before any file of the pack is placed, so an install that stops halfway can be undone.
    if let Some(version_id) = &version_id {
        record_modpack_files(version_id, &file, &state.pool).await?;
    }

    if !icon_exists {
        let icon_entry = zip_reader.entries().iter().enumerate().find_map(
            |(index, entry)| {
                matches!(
                    entry.name.as_str(),
                    "icon.png"
                        | "overrides/icon.png"
                        | "client-overrides/icon.png"
                )
                .then_some(index)
            },
        );

        if let Some(icon_entry) = icon_entry {
            let icon_path = instance_full_path.join("icon.png");
            zip_reader
                .extract_entry(
                    icon_entry,
                    &icon_path,
                    &state.io_semaphore,
                    None,
                )
                .await?;
            let root = instance_full_path.clone();
            let placed = [icon_path.clone()];
            tokio::task::spawn_blocking(move || io::sync_files(&root, &placed))
                .await??;
            crate::api::instance::edit_icon(
                state,
                &instance_id,
                Some(&icon_path),
            )
            .await?;
        }
    }

    set_instance_information(
        state,
        instance_id.clone(),
        &description,
        &pack.name,
        Some(&pack.version_id),
        &pack.dependencies,
        false,
    )
    .await?;

    super::sandboxed_install::install_pack(
        state,
        instance_id,
        &file,
        &reporter,
        modpack_details,
        worlds,
    )
    .await?;
    Ok(())
}

/// Records what the pack holds under its version, and returns it.
pub(crate) async fn record_modpack_files(
    version_id: &str,
    file: &CreatePackFile,
    pool: &SqliteClient,
) -> crate::Result<ModpackFiles> {
    let mut zip_reader = MrpackZipReader::new(file).await?;
    let manifest_idx = zip_reader
        .entries()
        .iter()
        .position(|entry| entry.name == "modrinth.index.json")
        .ok_or(crate::ErrorKind::InputError(
            "no modrinth.index.json found in mrpack".to_string(),
        ))?;
    let manifest = zip_reader.read_entry_to_string(manifest_idx).await?;
    let pack: PackFormat = serde_json::from_str(&manifest)?;

    let mut file_hashes = pack
        .files
        .iter()
        .filter_map(|file| file.hashes.get(&PackFileHash::Sha1).cloned())
        .collect::<Vec<_>>();
    // The manifest does not name the files of the overrides folders.
    for index in 0..zip_reader.entries().len() {
        let name = &zip_reader.entries()[index].name;
        if !name.ends_with('/')
            && ["overrides/", "client-overrides/", "server-overrides/"]
                .iter()
                .any(|folder| name.starts_with(folder))
        {
            file_hashes.push(zip_reader.hash_entry(index, None).await?.1);
        }
    }
    let project_ids = pack
        .files
        .iter()
        .filter_map(|file| {
            file.downloads.iter().find_map(|url| {
                url.split('/')
                    .skip_while(|part| *part != "data")
                    .nth(1)
                    .map(str::to_string)
            })
        })
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    let files = ModpackFiles {
        file_hashes,
        project_ids,
        client_paths: mrpack_instance_paths(file, shared::Side::Client).await?,
        server_paths: mrpack_instance_paths(file, shared::Side::Server).await?,
    };
    save_modpack_files(version_id, &files, pool).await?;
    Ok(files)
}

/// Instance-relative paths installing or removing this pack on `side` can write: its
/// manifest files, its overrides and the instance icon.
pub(crate) async fn mrpack_instance_paths(
    mrpack_file: &CreatePackFile,
    side: shared::Side,
) -> crate::Result<Vec<String>> {
    let mut zip_reader = MrpackZipReader::new(mrpack_file).await?;
    let Some(manifest_idx) = zip_reader
        .entries()
        .iter()
        .position(|f| matches!(f.name.as_str(), "modrinth.index.json"))
    else {
        return Err(crate::Error::from(crate::ErrorKind::InputError(
            "No pack manifest found in mrpack".to_string(),
        )));
    };
    let manifest = zip_reader.read_entry_to_string(manifest_idx).await?;
    let pack: PackFormat = serde_json::from_str(&manifest)?;

    let own = match side {
        shared::Side::Client => "client-overrides/",
        shared::Side::Server => "server-overrides/",
    };
    let mut paths = vec!["icon.png".to_string()];
    paths.extend(pack.files.iter().map(|file| file.path.to_string()));
    for entry in zip_reader.entries() {
        // Only a server's install reads the `\` some Windows tools write as `/`.
        let filename = match side {
            shared::Side::Client => entry.name.clone(),
            shared::Side::Server => entry.name.replace('\\', "/"),
        };
        if filename.ends_with('/') {
            continue;
        }
        let Some(relative) = filename
            .strip_prefix("overrides/")
            .or_else(|| filename.strip_prefix(own))
        else {
            continue;
        };
        if let Ok(relative) =
            SafeRelativeUtf8UnixPathBuf::try_from(relative.to_string())
        {
            paths.push(relative.to_string());
        }
    }

    Ok(paths)
}

/// On this task: another thread would still delete it after a cancel, while the undo puts it back.
pub(crate) fn remove_file(path: &Path) -> crate::Result<()> {
    io::before_change();
    match std::fs::remove_file(path) {
        Err(error) if error.kind() != ErrorKind::NotFound => {
            Err(io::IOError::with_path(error, path).into())
        }
        _ => Ok(()),
    }
}

#[cfg(test)]
mod zip_reader_tests {
    use super::*;

    fn archive_bytes(contents: &[u8]) -> bytes::Bytes {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        writer
            .start_file(
                "overrides/mods/example.jar",
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Stored),
            )
            .unwrap();
        writer.write_all(contents).unwrap();
        writer.finish().unwrap().into_inner().into()
    }

    #[tokio::test]
    async fn resolves_unicode_override_names() {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let mut options = zip::write::FullFileOptions::default();
        let mut extra = vec![1];
        extra.extend_from_slice(&0x4b8e39ef_u32.to_le_bytes());
        extra.extend_from_slice("overrides/mods/日本語.jar".as_bytes());
        options.add_extra_field(0x7075, extra, false).unwrap();
        writer.start_file("abcdef", options).unwrap();
        writer.write_all(b"payload").unwrap();
        let source =
            CreatePackFile::Bytes(writer.finish().unwrap().into_inner().into());
        let reader = MrpackZipReader::new(&source).await.unwrap();
        assert_eq!(reader.entries()[0].name, "overrides/mods/日本語.jar");
    }

    #[tokio::test]
    async fn hashes_and_extracts_memory_and_disk_archives() {
        let contents = vec![b'a'; 600_000];
        let bytes = archive_bytes(&contents);
        let directory = tempfile::tempdir().unwrap();
        let archive_path = directory.path().join("pack.mrpack");
        std::fs::write(&archive_path, &bytes).unwrap();
        let expected_hash =
            sha1_smol::Sha1::from(&contents).digest().to_string();
        for source in [
            CreatePackFile::Bytes(bytes),
            CreatePackFile::Path(archive_path),
        ] {
            let mut reader = MrpackZipReader::new(&source).await.unwrap();
            assert_eq!(reader.entries()[0].name, "overrides/mods/example.jar");
            let mut reported = 0;
            let mut progress = |count| {
                reported += count;
                Ok(())
            };
            let (size, hash) =
                reader.hash_entry(0, Some(&mut progress)).await.unwrap();
            assert_eq!(size, contents.len() as u64);
            assert_eq!(reported, size);
            assert_eq!(hash, expected_hash);

            let destination = directory.path().join("output.jar");
            std::fs::write(&destination, b"previous contents").unwrap();
            let semaphore =
                ::instances::io::IoSemaphore(tokio::sync::Semaphore::new(1));
            assert_eq!(
                reader
                    .extract_entry(0, &destination, &semaphore, None)
                    .await
                    .unwrap(),
                (size, hash)
            );
            assert_eq!(std::fs::read(&destination).unwrap(), contents);
        }
    }

    #[tokio::test]
    async fn corrupt_entries_do_not_replace_destination() {
        let contents = b"unique stored payload for CRC validation";
        let mut bytes = archive_bytes(contents).to_vec();
        let offset = bytes
            .windows(contents.len())
            .position(|window| window == contents)
            .unwrap();
        bytes[offset] ^= 1;
        let source = CreatePackFile::Bytes(bytes.into());
        let mut reader = MrpackZipReader::new(&source).await.unwrap();
        assert!(reader.hash_entry(0, None).await.is_err());

        let directory = tempfile::tempdir().unwrap();
        let destination = directory.path().join("output.jar");
        std::fs::write(&destination, b"previous contents").unwrap();
        let semaphore =
            ::instances::io::IoSemaphore(tokio::sync::Semaphore::new(1));
        assert!(
            reader
                .extract_entry(0, &destination, &semaphore, None)
                .await
                .is_err()
        );
        assert_eq!(std::fs::read(&destination).unwrap(), b"previous contents");
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn failed_progress_does_not_publish_extracted_entry() {
        let source = CreatePackFile::Bytes(archive_bytes(&vec![b'a'; 600_000]));
        let mut reader = MrpackZipReader::new(&source).await.unwrap();
        let directory = tempfile::tempdir().unwrap();
        let destination = directory.path().join("output.jar");
        std::fs::write(&destination, b"previous contents").unwrap();
        let semaphore =
            ::instances::io::IoSemaphore(tokio::sync::Semaphore::new(1));
        let mut progress: Box<ExtractProgressFn<'_>> = Box::new(|_| {
            Box::pin(async { bail!("progress reporting stopped") })
        });
        assert!(
            reader
                .extract_entry(
                    0,
                    &destination,
                    &semaphore,
                    Some(&mut *progress)
                )
                .await
                .is_err()
        );
        assert_eq!(std::fs::read(&destination).unwrap(), b"previous contents");
    }
}
