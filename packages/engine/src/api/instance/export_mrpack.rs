use super::content::get_projects;
use super::get::get;
use super::paths::get_full_path;
use crate::ErrorKind;
use crate::feeds::LoadingBarType;
use crate::feeds::{emit_loading, init_loading};
use crate::modrinth::environment;
use crate::pack::install_from::{
    EnvType, PackDependency, PackFile, PackFileHash, PackFormat,
};
use crate::saved::Freshness;
use crate::state::content_store::{
    FileContent, ReadableContent, content_file_path, is_managed_content_path,
};
use crate::state::instances::adapters::sqlite::content_rows::{
    self, EntrySides,
};
use crate::state::instances::adapters::sqlite::instance_rows;
use crate::state::{
    ContentRequirement, Engine, InstanceMetadata, ModLoader, ProjectType,
};
use crate::util::content_hash::copy_and_hash;
use crate::util::io::{IOError, open_instance_folder};
use ::instances::addon_files::server_addon_type;
use anyhow::{Context, anyhow, bail};
use cap_std::fs::Metadata;
use copal_files::Folder;
use futures::{StreamExt, stream};
use serde::Serialize;
use shared::safe_path::SafeRelativeUtf8UnixPathBuf;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::io::AsyncReadExt;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

rsfx::import!({ Environment, SideSupport } from "@amberite/contracts/modrinth");

pub const DEFAULT_SELECTED_EXPORT_PATH_PREFIXES: &[&str] = &[
    "mods",
    "datapacks",
    "resourcepacks",
    "shaderpacks",
    "config",
];
const EXPORT_CANDIDATE_METADATA_CONCURRENCY: usize = 32;
const EXPORT_COPY_BUFFER_SIZE: usize = 256 * 1024;
const STANDARD_ZIP_FILE_SIZE_ERROR: &str = "your modpack cannot be exported as it contains a file over the size limit of 4 GB";

const NEVER_EXPORTABLE_PATH_PREFIXES: &[&str] = &[
    "profile.json",
    // A server on copal-run keeps it locked while it runs.
    "copal-run.lock",
    "modrinth_logs",
    "mods/.connector",
    ".sable/natives",
    "local/crash_assistant",
    "mods/mcef-libraries",
    "mods/mcef-cache",
    "config/super_resolution/libraries",
    "config/Veinminer/update",
    "config/epicfight/native",
    "essential",
    ".mixin.out",
    ".fabric",
    ".quilt",
    ".cache",
    ".bobby",
    ".voxy",
    ".git",
    "__MACOSX",
];
const NEVER_EXPORTABLE_PATH_SUFFIXES: &[&str] = &[".DS_Store"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackExportCandidate {
    pub path: SafeRelativeUtf8UnixPathBuf,
    #[serde(rename = "type")]
    pub kind: PackExportCandidateType,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<usize>,
    pub disabled: bool,
    pub default_selected: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PackExportCandidateType {
    Directory,
    File,
}

#[derive(Default)]
struct ExportSelectionNode {
    selected: Option<bool>,
    has_included_rule: bool,
    children: HashMap<String, ExportSelectionNode>,
}

#[derive(Default)]
struct ExportSelection {
    root: ExportSelectionNode,
}

impl ExportSelection {
    fn new(included_paths: Vec<String>, excluded_paths: Vec<String>) -> Self {
        let mut rules = HashMap::new();

        for (paths, selected) in
            [(included_paths, true), (excluded_paths, false)]
        {
            for path in paths {
                let Ok(path) = SafeRelativeUtf8UnixPathBuf::try_from(path)
                else {
                    continue;
                };
                if path.as_str().is_empty() || !is_path_exportable(&path) {
                    continue;
                }
                rules.insert(path.as_str().to_string(), selected);
            }
        }

        let mut selection = Self::default();
        for (path, selected) in rules {
            selection.root.insert(&path, selected);
        }
        selection
    }

    fn is_included(&self, path: &SafeRelativeUtf8UnixPathBuf) -> bool {
        self.resolve(path).0
    }

    fn should_visit_directory(
        &self,
        path: &SafeRelativeUtf8UnixPathBuf,
    ) -> bool {
        let (selected, node) = self.resolve(path);
        selected || node.is_some_and(|node| node.has_included_rule)
    }

    fn resolve(
        &self,
        path: &SafeRelativeUtf8UnixPathBuf,
    ) -> (bool, Option<&ExportSelectionNode>) {
        let mut node = &self.root;
        let mut selected = node.selected.unwrap_or(false);

        for segment in path.as_str().split('/') {
            let Some(child) = node.children.get(segment) else {
                return (selected, None);
            };
            node = child;
            selected = node.selected.unwrap_or(selected);
        }

        (selected, Some(node))
    }
}

impl ExportSelectionNode {
    fn insert(&mut self, path: &str, selected: bool) {
        if selected {
            self.has_included_rule = true;
        }

        let mut node = self;
        for segment in path.split('/') {
            node = node.children.entry(segment.to_string()).or_default();
            if selected {
                node.has_included_rule = true;
            }
        }
        node.selected = Some(selected);
    }
}

#[tracing::instrument(skip_all)]
#[expect(clippy::disallowed_methods, reason = "made again with a click")]
pub async fn export_mrpack(
    state: &Engine,
    instance_id: &str,
    export_path: PathBuf,
    included_export_candidates: Vec<String>,
    excluded_export_candidates: Vec<String>,
    version_id: Option<String>,
    description: Option<String>,
    name: Option<String>,
) -> crate::Result<()> {
    let destination = Path::new(&export_path);
    let parent = destination.parent().ok_or(ErrorKind::InputError(
        "invalid export destination".to_string(),
    ))?;
    let parent = tokio::fs::canonicalize(parent).await?;
    let store = tokio::fs::canonicalize(state.directories.store_dir()).await?;
    let profiles =
        tokio::fs::canonicalize(state.directories.instances_dir()).await?;
    if parent.starts_with(store)
        || parent.starts_with(profiles)
        || tokio::fs::symlink_metadata(destination)
            .await
            .is_ok_and(|metadata| metadata.file_type().is_symlink())
    {
        bail!(ErrorKind::InputError(
            "export to a regular file outside the store and instance directories"
                .to_string(),
        ));
    }
    let _permit: tokio::sync::SemaphorePermit =
        state.io_semaphore.0.acquire().await?;
    let metadata = get(state, instance_id).await?.context(format!(
        "tried to export a nonexistent instance {instance_id}"
    ))?;
    let export_selection = ExportSelection::new(
        included_export_candidates,
        excluded_export_candidates,
    );

    let instance_base_path = get_full_path(state, instance_id).await?;
    let version_id = version_id.unwrap_or("1.0.0".to_string());
    let mut packfile =
        create_mrpack_json(state, &metadata, version_id, description).await?;
    if let Some(name) = name.filter(|name| !name.trim().is_empty()) {
        packfile.name = name;
    }
    packfile.files.retain(|f| {
        let logical = SafeRelativeUtf8UnixPathBuf::try_from(
            f.path.as_str().trim_end_matches(".disabled").to_string(),
        );
        is_path_exportable(&f.path)
            && logical.is_ok_and(|path| export_selection.is_included(&path))
    });
    let packfile_paths = packfile
        .files
        .iter()
        .map(|file| file.path.as_str().to_string())
        .collect::<HashSet<_>>();

    let stored_files =
        content_rows::get_instance_files(instance_id, &state.pool)
            .await?
            .into_iter()
            .map(|file| (content_file_path(&file), file))
            .collect::<HashMap<_, _>>();
    let server_sides = server_export_sides(state, instance_id).await?;
    let mut override_files = Vec::new();
    let root = instance_base_path.clone();
    let selected = tokio::task::spawn_blocking(move || {
        selected_files(&root, &export_selection)
    })
    .await??;
    for SelectedFile {
        path: relative_path,
        logical_path,
        metadata,
    } in selected
    {
        if packfile_paths.contains(relative_path.as_str()) {
            continue;
        }
        let Some(content) = export_content(
            state,
            stored_files.get(relative_path.as_str()),
            &instance_base_path,
            &relative_path,
            metadata.is_symlink(),
        )
        .await?
        else {
            continue;
        };
        let (size, _) = content_size_and_time(&content, &metadata).await?;
        ensure_standard_zip_file_size(size)?;
        let entry = match &server_sides {
            Some(sides) => {
                let sides = sides
                    .get(logical_path.as_str())
                    .copied()
                    .unwrap_or_else(|| {
                        ExportSides::of(
                            logical_path.as_str(),
                            logical_path.as_str() == relative_path.as_str(),
                            None,
                        )
                    });
                format!(
                    "{}/{}",
                    sides.folder(),
                    sides.pack_path(logical_path.as_str())
                )
            }
            None => format!("overrides/{relative_path}"),
        };
        override_files.push((content, entry, size));
    }

    let total_bytes = override_files
        .iter()
        .fold(1_u64, |total, (_, _, size)| total.saturating_add(*size));
    let loading_bar = init_loading(
        &state.feeds,
        LoadingBarType::PackExport {
            instance_id: metadata.instance.id.clone(),
            instance_name: metadata.instance.name.clone(),
        },
        total_bytes as f64,
        "Exporting instance to .mrpack",
    )
    .await?;
    let data = serde_json::to_vec_pretty(&packfile)?;
    tokio::task::spawn_blocking(move || {
        let file = std::fs::File::create(&export_path)
            .map_err(|error| IOError::with_path(error, &export_path))?;
        write_mrpack_archive(file, override_files, &data, |bytes_written| {
            emit_loading(&loading_bar, bytes_written as f64, None)
        })
    })
    .await??;

    Ok(())
}

struct SelectedFile {
    path: SafeRelativeUtf8UnixPathBuf,
    /// Its path while it is on.
    logical_path: SafeRelativeUtf8UnixPathBuf,
    metadata: Metadata,
}

/// The files and links of the instance at `root` that `selection` includes.
fn selected_files(
    root: &Path,
    selection: &ExportSelection,
) -> crate::Result<Vec<SelectedFile>> {
    let folder = open_instance_folder(root)
        .map_err(|error| IOError::with_path(error, root))?;
    let mut selected = Vec::new();
    let mut directories = vec![None];
    while let Some(directory) = directories.pop() {
        for (path, metadata) in exportable_entries(&folder, directory.as_ref())?
        {
            if metadata.is_dir() {
                if selection.should_visit_directory(&path) {
                    directories.push(Some(path));
                }
                continue;
            }
            let logical_path = logical_content_path(&path)?;
            if (metadata.is_file() || metadata.is_symlink())
                && selection.is_included(&logical_path)
            {
                selected.push(SelectedFile {
                    path,
                    logical_path,
                    metadata,
                });
            }
        }
    }
    Ok(selected)
}

/// What is in `directory` of an instance's folder, or in the folder itself, and may be exported.
fn exportable_entries(
    folder: &Folder,
    directory: Option<&SafeRelativeUtf8UnixPathBuf>,
) -> crate::Result<Vec<(SafeRelativeUtf8UnixPathBuf, Metadata)>> {
    let mut entries = Vec::new();
    let directory_path = directory.map(|path| path.as_str());
    let found = folder.list(directory_path).map_err(|error| {
        IOError::with_path(error, directory_path.unwrap_or("."))
    })?;
    for (name, metadata) in found {
        let path = SafeRelativeUtf8UnixPathBuf::try_from(match directory {
            Some(directory) => format!("{directory}/{name}"),
            None => name,
        })?;
        if is_path_exportable(&path) {
            entries.push((path, metadata));
        }
    }
    Ok(entries)
}

/// The size of `content` and when it was last written. `found` is what the instance's folder has
/// at its path, which for a stored file can be a link.
async fn content_size_and_time(
    content: &ReadableContent,
    found: &Metadata,
) -> crate::Result<(u64, Option<SystemTime>)> {
    Ok(match content {
        ReadableContent::Local { .. } => (
            found.len(),
            found.modified().ok().map(|modified| modified.into_std()),
        ),
        ReadableContent::Stored(stored_file) => {
            let metadata = tokio::fs::metadata(stored_file.path()).await?;
            (metadata.len(), metadata.modified().ok())
        }
    })
}

fn ensure_standard_zip_file_size(size: u64) -> crate::Result<()> {
    if size > zip::ZIP64_BYTES_THR {
        bail!(STANDARD_ZIP_FILE_SIZE_ERROR);
    }

    Ok(())
}

fn write_mrpack_archive<W, F>(
    writer: W,
    override_files: Vec<(ReadableContent, String, u64)>,
    packfile_data: &[u8],
    mut emit_progress: F,
) -> crate::Result<()>
where
    W: Write + Seek,
    F: FnMut(u64) -> crate::Result<()>,
{
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated);
    let mut writer = ZipWriter::new(writer);
    let mut buffer = vec![0_u8; EXPORT_COPY_BUFFER_SIZE];

    for (content, entry, _) in override_files {
        writer
            .start_file(&entry, options)
            .map_err(std::io::Error::from)?;
        let mut source = content
            .open()
            .map_err(|error| IOError::with_path(error, &entry))?;
        loop {
            let bytes_read = source
                .read(&mut buffer)
                .map_err(|error| IOError::with_path(error, &entry))?;
            if bytes_read == 0 {
                break;
            }
            writer.write_all(&buffer[..bytes_read])?;
            emit_progress(bytes_read as u64)?;
        }
    }

    writer
        .start_file("modrinth.index.json", options)
        .map_err(std::io::Error::from)?;
    writer.write_all(packfile_data)?;
    writer.finish().map_err(std::io::Error::from)?;
    emit_progress(1)?;

    Ok(())
}

fn is_path_exportable(relative_path: &SafeRelativeUtf8UnixPathBuf) -> bool {
    is_exportable_path(relative_path.as_str())
}

/// Whether an instance-relative path may leave the instance, such as in an
/// exported pack or a shared instance version.
pub(crate) fn is_exportable_path(path: &str) -> bool {
    !NEVER_EXPORTABLE_PATH_PREFIXES.iter().any(|prefix| {
        path == *prefix
            || path
                .strip_prefix(prefix)
                .is_some_and(|suffix| suffix.starts_with('/'))
    }) && !NEVER_EXPORTABLE_PATH_SUFFIXES
        .iter()
        .any(|suffix| path.ends_with(suffix))
}

#[tracing::instrument(skip(state))]
pub async fn get_pack_export_candidates(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<Vec<PackExportCandidate>> {
    state.content_files.sync_content_files(instance_id).await?;
    get_pack_export_candidates_for_parent(state, instance_id, None).await
}

#[tracing::instrument(skip(state))]
pub async fn get_pack_export_candidates_for_parent(
    state: &crate::Engine,
    instance_id: &str,
    parent: Option<SafeRelativeUtf8UnixPathBuf>,
) -> crate::Result<Vec<PackExportCandidate>> {
    if parent.as_ref().is_some_and(|parent| {
        parent.as_str().is_empty() || !is_path_exportable(parent)
    }) {
        return Ok(Vec::new());
    }
    let root = get_full_path(state, instance_id).await?;
    let entries = tokio::task::spawn_blocking({
        let root = root.clone();
        move || {
            exportable_entries(&open_instance_folder(&root)?, parent.as_ref())
        }
    })
    .await??;

    let candidates = stream::iter(entries)
        .map(|(path, metadata)| {
            build_pack_export_candidate(
                state,
                instance_id,
                &root,
                path,
                metadata,
            )
        })
        .buffer_unordered(EXPORT_CANDIDATE_METADATA_CONCURRENCY)
        .collect::<Vec<_>>()
        .await;
    let mut path_list = Vec::with_capacity(candidates.len());
    for candidate in candidates {
        if let Some(candidate) = candidate? {
            path_list.push(candidate);
        }
    }

    Ok(path_list)
}

async fn build_pack_export_candidate(
    state: &Engine,
    instance_id: &str,
    root: &Path,
    path: SafeRelativeUtf8UnixPathBuf,
    metadata: Metadata,
) -> crate::Result<Option<PackExportCandidate>> {
    let (path, kind, size, modified) = if metadata.is_dir() {
        let modified = metadata.modified().ok();
        (
            path,
            PackExportCandidateType::Directory,
            None,
            modified.map(|modified| modified.into_std()),
        )
    } else if metadata.is_file() || metadata.is_symlink() {
        let logical_path = logical_content_path(&path)?;
        let file = content_rows::get_instance_file_by_relative_path(
            instance_id,
            logical_path.as_str(),
            &state.pool,
        )
        .await?;
        let Some(content) = export_content(
            state,
            file.as_ref(),
            root,
            &path,
            metadata.is_symlink(),
        )
        .await?
        else {
            return Ok(None);
        };
        let (size, modified) =
            content_size_and_time(&content, &metadata).await?;
        (
            logical_path,
            PackExportCandidateType::File,
            Some(size),
            modified,
        )
    } else {
        return Ok(None);
    };
    let modified = modified
        .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs());
    let default_selected = is_default_selected_export_candidate(&path);

    Ok(Some(PackExportCandidate {
        path,
        kind,
        size,
        modified,
        count: None,
        disabled: false,
        default_selected,
    }))
}

fn logical_content_path(
    path: &SafeRelativeUtf8UnixPathBuf,
) -> crate::Result<SafeRelativeUtf8UnixPathBuf> {
    if is_managed_content_path(path.as_str()) {
        Ok(SafeRelativeUtf8UnixPathBuf::try_from(
            path.as_str().trim_end_matches(".disabled").to_string(),
        )?)
    } else {
        Ok(path.clone())
    }
}

async fn export_content(
    state: &Engine,
    file: Option<&crate::state::InstanceFile>,
    root: &Path,
    path: &SafeRelativeUtf8UnixPathBuf,
    is_symlink: bool,
) -> crate::Result<Option<ReadableContent>> {
    let local = ReadableContent::Local {
        root: root.to_owned(),
        path: path.as_str().to_owned(),
    };
    if let Some(file) = file {
        match state.content_store.file_content(file).await? {
            FileContent::Stored { stored_file, .. } => {
                if file.missing
                    || !has_hash(local, &stored_file.sha512, stored_file.size())
                        .await?
                {
                    bail!(ErrorKind::InputError(format!(
                        "{} was changed outside the app; resolve it before exporting",
                        file.relative_path
                    )));
                }
                return Ok(Some(ReadableContent::Stored(stored_file)));
            }
            FileContent::Damaged(_) => {
                bail!(ErrorKind::InputError(format!(
                    "repair {} before exporting this instance",
                    file.relative_path
                )));
            }
            FileContent::Unmanaged => {}
        }
    }
    Ok((!is_symlink).then_some(local))
}

/// Whether `content` is a plain file with this hash, which is `size` bytes long. A game or server
/// that puts a pipe or an endless file in its place cannot make this wait.
async fn has_hash(
    content: ReadableContent,
    sha512: &str,
    size: u64,
) -> std::io::Result<bool> {
    let file = match tokio::task::spawn_blocking(move || content.open()).await?
    {
        Ok(file) => tokio::fs::File::from_std(file).take(size + 1),
        Err(error)
            if matches!(
                error.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::InvalidInput
            ) =>
        {
            return Ok(false);
        }
        Err(error) => return Err(error),
    };
    let hashes = copy_and_hash(file, &mut tokio::io::sink(), &|_| {}).await?;
    Ok(hashes.sha512 == sha512)
}

fn is_default_selected_export_candidate(
    relative_path: &SafeRelativeUtf8UnixPathBuf,
) -> bool {
    let path = relative_path.as_str();

    DEFAULT_SELECTED_EXPORT_PATH_PREFIXES.iter().any(|prefix| {
        path == *prefix
            || path
                .strip_prefix(prefix)
                .is_some_and(|suffix| suffix.starts_with('/'))
    })
}

/// Which sides take an addon of a server's export.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ExportSides {
    /// Off for both sides.
    disabled: bool,
    /// Never a plugin or a world's datapack, which only a server reads.
    for_players: bool,
    for_server: bool,
}

impl ExportSides {
    /// The sides of the addon at its enabled `path`, which is `.disabled` on disk unless
    /// `enabled`.
    fn of(path: &str, enabled: bool, recorded: Option<&EntrySides>) -> Self {
        let unsupported =
            |requirement| requirement == ContentRequirement::Unsupported;
        let disabled_server = !enabled
            && recorded
                .is_some_and(|sides| sides.enabled && sides.off_for_server());
        let server_only = matches!(
            server_addon_type(path),
            Some(ProjectType::Plugin | ProjectType::DataPack)
        );
        Self {
            disabled: !enabled && !disabled_server,
            for_players: !server_only
                && !recorded
                    .is_some_and(|sides| unsupported(sides.client_requirement)),
            for_server: !disabled_server,
        }
    }

    /// Where it goes as an override: `overrides/` for both sides, else the one side's folder.
    fn folder(self) -> &'static str {
        match (self.disabled, self.for_players, self.for_server) {
            (true, _, _) | (false, true, true) => "overrides",
            (false, true, false) => "client-overrides",
            (false, false, _) => "server-overrides",
        }
    }

    /// Its path in the pack: off for both sides it keeps `.disabled`, as upstream's export does.
    fn pack_path(self, path: &str) -> String {
        if self.disabled {
            format!("{path}.disabled")
        } else {
            path.to_owned()
        }
    }

    /// Narrows a Modrinth version's `env` to the sides the server has it on for.
    fn narrow(self, env: &mut HashMap<EnvType, SideSupport>) {
        if !self.for_players {
            env.insert(EnvType::Client, SideSupport::Unsupported);
        }
        if !self.for_server {
            env.insert(EnvType::Server, SideSupport::Unsupported);
        }
    }
}

/// For a server, the sides of every addon it tracks, by enabled path.
async fn server_export_sides(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<Option<HashMap<String, ExportSides>>> {
    if instance_rows::instance_side(instance_id, &state.pool).await?
        == shared::Side::Client
    {
        return Ok(None);
    }
    let enabled = content_rows::get_instance_files(instance_id, &state.pool)
        .await?
        .into_iter()
        .map(|file| (file.relative_path, file.enabled))
        .collect::<HashMap<_, _>>();
    Ok(Some(
        content_rows::tracked_files(&state.pool, instance_id)
            .await?
            .into_iter()
            .map(|(row, sides)| {
                let enabled =
                    enabled.get(&row.relative_path).copied().unwrap_or(true);
                let export =
                    ExportSides::of(&row.relative_path, enabled, Some(&sides));
                (row.relative_path, export)
            })
            .collect(),
    ))
}

pub(crate) fn get_mrpack_environment(
    environment: Option<Environment>,
) -> HashMap<EnvType, SideSupport> {
    let (client, server) = match environment.unwrap_or(Environment::Unknown) {
        Environment::ClientAndServer
        | Environment::ClientOnlyServerOptional
        | Environment::ServerOnly
        | Environment::ServerOnlyClientOptional
        | Environment::ClientOrServer
        | Environment::ClientOrServerPrefersBoth
        | Environment::Unknown => {
            (SideSupport::Required, SideSupport::Required)
        }
        Environment::ClientOnly | Environment::SingleplayerOnly => {
            (SideSupport::Required, SideSupport::Unsupported)
        }
        Environment::DedicatedServerOnly => {
            (SideSupport::Unsupported, SideSupport::Required)
        }
    };

    HashMap::from([(EnvType::Client, client), (EnvType::Server, server)])
}

#[tracing::instrument(skip_all)]
pub async fn create_mrpack_json(
    state: &Engine,
    metadata: &InstanceMetadata,
    version_id: String,
    description: Option<String>,
) -> crate::Result<PackFormat> {
    let mut dependencies = HashMap::new();
    match (
        metadata.applied_content_set.loader,
        metadata.applied_content_set.loader_version.clone(),
    ) {
        (ModLoader::Forge, Some(v)) => {
            dependencies.insert(PackDependency::Forge, v)
        }
        (ModLoader::NeoForge, Some(v)) => {
            dependencies.insert(PackDependency::NeoForge, v)
        }
        (ModLoader::Fabric, Some(v)) => {
            dependencies.insert(PackDependency::FabricLoader, v)
        }
        (ModLoader::Quilt, Some(v)) => {
            dependencies.insert(PackDependency::QuiltLoader, v)
        }
        (ModLoader::Vanilla, _) => None,
        _ => {
            bail!("loader version mismatch");
        }
    };
    dependencies.insert(
        PackDependency::Minecraft,
        metadata.applied_content_set.game_version.clone(),
    );

    let projects = get_projects(state, &metadata.instance.id, Freshness::Fresh)
        .await?
        .into_iter()
        .filter_map(|(path, file)| {
            let path = if file.enabled {
                path
            } else {
                format!("{path}.disabled")
            };
            file.metadata
                .map(|metadata| (path, file.hash, metadata.version_id))
        })
        .collect::<Vec<_>>();
    let version_ids = projects.iter().map(|x| &*x.2).collect::<Vec<_>>();
    let versions = state.modrinth.versions_v3(&version_ids).await?;
    let files = projects
        .into_iter()
        .filter_map(|(path, hash, version_id)| {
            let version = versions.iter().find(|x| x.id == version_id)?;
            let env = get_mrpack_environment(environment(version));
            let file = version.files.iter().find(|file| {
                file.hashes
                    .get("sha1")
                    .is_some_and(|file_hash| file_hash == &hash)
            })?;
            let file_size = u32::try_from(file.size).ok()?;
            let downloads = vec![file.url.clone()];
            let hashes = file
                .hashes
                .clone()
                .into_iter()
                .map(|(h1, h2)| (PackFileHash::from(h1), h2))
                .collect();

            Some(Ok(PackFile {
                path: match path.try_into() {
                    Ok(path) => path,
                    Err(_) => {
                        return Some(Err(anyhow!(
                            "invalid file path in project"
                        )));
                    }
                },
                hashes,
                env: Some(env),
                downloads,
                file_size,
            }))
        })
        .collect::<crate::Result<Vec<PackFile>>>()?;
    let mut files = files;
    if let Some(sides) =
        server_export_sides(state, &metadata.instance.id).await?
    {
        for file in &mut files {
            let logical = file.path.as_str().trim_end_matches(".disabled");
            let Some(sides) = sides.get(logical).copied() else {
                continue;
            };
            if let Some(env) = file.env.as_mut() {
                sides.narrow(env);
            }
            file.path = sides.pack_path(logical).try_into()?;
        }
    }

    Ok(PackFormat {
        game: "minecraft".to_string(),
        format_version: 1,
        version_id,
        name: metadata.instance.name.clone(),
        summary: description,
        files,
        dependencies,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::tests::link_dir;

    fn sides(disabled_server: bool, disabled_player: bool) -> EntrySides {
        let requirement = |off| {
            if off {
                ContentRequirement::Unsupported
            } else {
                ContentRequirement::Required
            }
        };
        EntrySides {
            server_requirement: requirement(disabled_server),
            client_requirement: requirement(disabled_player),
            ..EntrySides::default()
        }
    }

    #[test]
    fn a_link_the_game_made_is_not_exported() {
        let dir = tempfile::tempdir().unwrap();
        let (root, elsewhere) =
            (dir.path().join("instance"), dir.path().join("elsewhere"));
        for folder in [&root.join("config/a"), &elsewhere] {
            std::fs::create_dir_all(folder).unwrap();
            std::fs::write(folder.join("b.txt"), "b").unwrap();
        }
        link_dir(&elsewhere, &root.join("config").join("linked"));

        let selection = ExportSelection::new(vec!["config".into()], vec![]);
        let selected = selected_files(&root, &selection).unwrap();
        let files = selected
            .iter()
            .filter(|file| file.metadata.is_file())
            .map(|file| file.path.as_str())
            .collect::<Vec<_>>();
        assert_eq!(files, ["config/a/b.txt"]);

        // Swapped for a link after it was picked.
        std::fs::rename(root.join("config/a"), dir.path().join("a")).unwrap();
        link_dir(&elsewhere, &root.join("config").join("a"));
        let content = ReadableContent::Local {
            root,
            path: "config/a/b.txt".into(),
        };
        let files = vec![(content, "overrides/config/a/b.txt".into(), 1)];
        let archive = std::io::Cursor::new(Vec::new());
        assert!(
            write_mrpack_archive(archive, files, b"{}", |_| Ok(())).is_err()
        );
    }

    #[tokio::test]
    async fn only_a_plain_file_has_a_hash() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_owned();
        std::fs::create_dir(root.join("mods")).unwrap();
        std::fs::write(root.join("mods/a.jar"), "a").unwrap();
        let hash =
            crate::util::content_hash::hash_file(&root.join("mods/a.jar"))
                .await
                .unwrap()
                .sha512;
        link_dir(&root.join("mods"), &root.join("linked"));
        #[cfg(unix)]
        assert!(
            std::process::Command::new("mkfifo")
                .arg(root.join("mods/pipe.jar"))
                .status()
                .unwrap()
                .success()
        );

        for (path, expected) in [
            ("mods/a.jar", true),
            ("mods/gone.jar", false),
            ("linked/a.jar", false),
            // Waits forever when it is opened like a file.
            #[cfg(unix)]
            ("mods/pipe.jar", false),
        ] {
            let content = ReadableContent::Local {
                root: root.clone(),
                path: path.into(),
            };
            assert_eq!(
                has_hash(content, &hash, 1).await.unwrap(),
                expected,
                "{path}"
            );
        }
    }

    #[test]
    fn a_modrinth_file_keeps_its_sides_narrowed_by_the_server_s_own() {
        let mut env =
            get_mrpack_environment(Some(Environment::ClientAndServer));
        ExportSides::of("mods/a.jar", true, Some(&sides(false, true)))
            .narrow(&mut env);
        assert_eq!(
            (&env[&EnvType::Client], &env[&EnvType::Server]),
            (&SideSupport::Unsupported, &SideSupport::Required)
        );

        let mut env = get_mrpack_environment(Some(Environment::ClientOnly));
        ExportSides::of("mods/a.jar", false, Some(&sides(true, false)))
            .narrow(&mut env);
        assert_eq!(
            (&env[&EnvType::Client], &env[&EnvType::Server]),
            (&SideSupport::Required, &SideSupport::Unsupported)
        );
    }

    #[test]
    fn a_file_modrinth_does_not_know_goes_to_the_overrides_of_its_sides() {
        let entry = |path: &str, enabled, recorded: Option<EntrySides>| {
            let sides = ExportSides::of(path, enabled, recorded.as_ref());
            format!("{}/{}", sides.folder(), sides.pack_path(path))
        };
        assert_eq!(
            entry("mods/a.jar", true, Some(sides(false, false))),
            "overrides/mods/a.jar"
        );
        assert_eq!(
            entry("mods/a.jar", false, Some(sides(true, false))),
            "client-overrides/mods/a.jar"
        );
        assert_eq!(
            entry("plugins/a.jar", true, None),
            "server-overrides/plugins/a.jar"
        );
        assert_eq!(
            entry("mods/a.jar", false, None),
            "overrides/mods/a.jar.disabled"
        );
    }
}
