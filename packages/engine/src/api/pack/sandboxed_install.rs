//! A server installs a pack its own way. It takes only the files that run on a server
//! (`server_split`), plans what that changes (`install::plan`), gets every file (`install::ready`)
//! and then changes them all at once (`instances::apply`), so a download that fails leaves the server
//! as it was. The pack is kept, so repair and a client-only file turned on can read it again.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Cursor, ErrorKind, Read, Seek};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use copal_library::Sha512;
use tokio_util::sync::CancellationToken;

use super::install_from::{CreatePack, CreatePackFile, PackFormat};
use super::install_mrpack::record_modpack_files;
use crate::Engine;
use crate::api::instance::removed_files;
use crate::install::configs::MergedConfigs;
use crate::install::new_worlds::NewWorlds;
use crate::install::plan::{is_properties, plan};
use crate::install::ready::{NotReady, OWNER_KIND, get_ready};
use crate::install::wanted::pack::versions;
use crate::install::wanted::share::RemovedFromPack;
use crate::install::wanted::{FileState, Replaces, Source, Wanted, WantedFile};
use crate::install::{
    InstallPhaseDetails, InstallPhaseId, InstallProgress,
    InstallProgressReporter,
};
use crate::modrinth::environment;
use crate::pack::install_from::{EnvType, PackFileHash};
use crate::saved::Freshness;
use crate::util::disk_room::{self, LIMITS, NoRoom};
use crate::util::fetch::DownloadMeta;
use crate::util::pack_hosts;
use ::instances::{
    AppliedContentSetPatch, ContentSourceKind, EditInstance, InstanceLink,
    InstanceMetadata, ModLoader,
    adapters::sqlite::content_rows::{self, ServerOn},
    apply::{Current, FileChange, NewWorld, Old, Plan, Ready, Sources},
    content::names_client_only,
    content_store::StoredFileHandle,
    io,
    paths::place_on_disk,
    server_files,
};
use copal_files::{
    Folder, PathError,
    archive::{self, ArchiveError},
    fold_case,
};

rsfx::import!({ Environment, SideSupport } from "@amberite/contracts/modrinth");

/// Shows the phase an install is in, and how far that is.
pub(crate) type Show<'a> =
    &'a (dyn Fn(InstallPhaseId, Option<InstallProgress>) + Send + Sync);

/// The index is small; a pack claiming a larger one is refused.
const MAX_INDEX: u64 = 32 * 1024 * 1024;

/// The most of a pack's `server.properties` that is read.
const MAX_PROPERTIES: u64 = 1024 * 1024;

/// The source kinds of a pack's files. A server that moves to another kind of pack loses those of the
/// one before.
const PACKS: [ContentSourceKind; 2] = [
    ContentSourceKind::ModrinthModpack,
    ContentSourceKind::ImportedModpack,
];

/// The folder in a server for the files an install replaced that someone had edited.
pub(crate) const REPLACED_FILES: &str = "replaced-files";

/// How often a change is tried when the server changes while its files are downloaded.
const TRIES: usize = 3;

/// The largest jar of `overrides/` whose metadata is read. A jar is read into memory whole to
/// inspect it; one past this is not inspected, and is taken unless Modrinth knows it.
const MAX_INSPECTED_JAR: u64 = 128 * 1024 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum PackError {
    #[error(transparent)]
    Archive(ArchiveError),
    #[error("this is not a Modrinth pack: {0}")]
    NotAPack(String),
    #[error("the pack lists a file {0} that is refused")]
    Path(#[from] PathError),
    #[error(
        "the pack lists {0}, which cannot be downloaded from an allowed host"
    )]
    Host(String),
    #[error("the pack lists both {0} and {1}, which are the same file here")]
    Collision(String, String),
    #[error(transparent)]
    NoRoom(#[from] NoRoom),
}

impl From<ArchiveError> for PackError {
    fn from(error: ArchiveError) -> Self {
        match error {
            ArchiveError::NoRoom { what, needed, room } => {
                Self::NoRoom(NoRoom { what, needed, room })
            }
            error => Self::Archive(error),
        }
    }
}

/// Read and check a pack's index.
fn read_server_index<R: Read + Seek>(
    archive: &mut zip::ZipArchive<R>,
) -> Result<PackFormat, PackError> {
    let not_a_pack = |reason: &str| PackError::NotAPack(reason.to_owned());
    let mut text = String::new();
    archive
        .by_name("modrinth.index.json")
        .map_err(|_| not_a_pack("it has no modrinth.index.json"))?
        .take(MAX_INDEX)
        .read_to_string(&mut text)
        .map_err(|_| not_a_pack("its index is unreadable"))?;
    let index: PackFormat = serde_json::from_str(&text)
        .map_err(|error| PackError::NotAPack(error.to_string()))?;
    if index.format_version != 1 || index.game != "minecraft" {
        return Err(not_a_pack("it is not a Minecraft pack of format 1"));
    }
    Ok(index)
}

/// The project and version of a file on Modrinth's CDN, from its URL:
/// `https://cdn.modrinth.com/data/<project>/versions/<version>/<file>`.
fn ids_from_cdn(url: &str) -> Option<(String, String)> {
    let rest = url.strip_prefix("https://cdn.modrinth.com/data/")?;
    let mut parts = rest.split('/');
    let project = parts.next()?;
    (parts.next()? == "versions").then_some(())?;
    let version = parts.next()?;
    parts.next()?;
    Some((project.to_owned(), version.to_owned()))
}

/// Whether a server takes a file of a pack, by the first of these that knows:
///
/// 1. `env`, the server side of the pack index's `env`: a server leaves out a file whose server
///    side is unsupported. A file of `overrides/` has none.
/// 2. `modrinth`, where Modrinth says the version with the file's hash runs, by upstream's export
///    rule (`get_mrpack_environment`).
/// 3. `jar_client_only`, a jar Modrinth does not know naming itself client only in its metadata.
///
/// A file none of them rules out is taken: guessing a server-side mod is client only breaks the
/// server, while an extra client mod on a server only costs a warning in its log.
fn server_takes(
    env: Option<SideSupport>,
    modrinth: Option<Environment>,
    jar_client_only: bool,
) -> bool {
    if let Some(server) = env {
        return server != SideSupport::Unsupported;
    }
    if modrinth.is_some() {
        return crate::api::instance::get_mrpack_environment(modrinth)
            .get(&EnvType::Server)
            != Some(&SideSupport::Unsupported);
    }
    !jar_client_only
}

/// What Modrinth knows about a file of a pack, found by its hash.
#[derive(Debug, Clone)]
struct KnownFile {
    project_id: String,
    version_id: String,
    environment: Option<Environment>,
}

/// What Modrinth knows about the files that ask, by SHA-1.
type Known = HashMap<String, KnownFile>;

/// A file of a pack, before it is known whether the server takes it.
#[derive(Debug, Clone)]
struct Candidate {
    path: String,
    wanted: WantedFile,
    /// The server side of the index's `env`; `server-overrides/` are the server's.
    env: Option<SideSupport>,
    /// For a jar of `overrides/`: its own metadata says it is client only.
    jar_client_only: bool,
}

impl Candidate {
    /// Whether Modrinth is asked where the file runs: the index does not say, for a file it
    /// downloads or a jar of `overrides/`.
    fn ask_modrinth(&self) -> bool {
        self.env.is_none()
            && (matches!(self.wanted.from, Source::Download { .. })
                || self.path.ends_with(".jar"))
    }
}

/// Every file of a pack, with what the index and, for jars of `overrides/`, their metadata say
/// about their sides. `loader` is the server's, whose jar metadata is read first. Every override
/// is inflated to hash it, all of them drawing on `room` (see `disk_room::room`): a pack whose
/// overrides do not fit on the disk could not be installed anyway. `pack` is the archive in the
/// library, and `by` whose files these are.
fn server_candidates<R: Read + Seek>(
    index: &PackFormat,
    archive: &mut zip::ZipArchive<R>,
    loader: ModLoader,
    mut room: u64,
    pack: Sha512,
    by: ContentSourceKind,
) -> Result<Vec<Candidate>, PackError> {
    let mut candidates = Vec::new();
    for file in &index.files {
        let sha1 = file.hashes.get(&PackFileHash::Sha1).ok_or_else(|| {
            PackError::NotAPack(format!("{} has no SHA-1", file.path))
        })?;
        let (path, state) = on_or_off(copal_files::clean(file.path.as_str())?);
        candidates.push(Candidate {
            path,
            wanted: WantedFile {
                sha1: sha1.to_ascii_lowercase(),
                from: Source::Download {
                    urls: file.downloads.clone(),
                    sha512: file
                        .hashes
                        .get(&PackFileHash::Sha512)
                        .and_then(|sha512| sha512.parse().ok()),
                },
                size: Some(u64::from(file.file_size)),
                by,
                state,
                project: file
                    .downloads
                    .iter()
                    .find_map(|url| ids_from_cdn(url)),
            },
            env: file.env.as_ref().map(|env| {
                env.get(&EnvType::Server)
                    .cloned()
                    .unwrap_or(SideSupport::Required)
            }),
            jar_client_only: false,
        });
    }
    let entries = archive::entries(archive, LIMITS.max_entries)?;
    for (prefix, env) in [
        ("overrides/", None),
        ("server-overrides/", Some(SideSupport::Required)),
    ] {
        for (n, (entry, is_dir)) in entries.iter().enumerate() {
            let Some(path) = entry.strip_prefix(prefix).filter(|_| !is_dir)
            else {
                continue;
            };
            let (sha1, size) = archive::entry_sha1(
                archive,
                n,
                entry,
                LIMITS.max_ratio,
                &mut room,
            )?;
            let (path, state) = on_or_off(path.to_owned());
            let jar_client_only = env.is_none()
                && path.ends_with(".jar")
                && jar_names_client_only(archive, n, size, loader);
            let from = if is_properties(&path) {
                let mut text = Vec::new();
                archive
                    .by_index(n)
                    .map_err(ArchiveError::from)?
                    .take(MAX_PROPERTIES)
                    .read_to_end(&mut text)
                    .map_err(ArchiveError::from)?;
                Source::Text(text)
            } else {
                let entry =
                    archive.by_index_raw(n).map_err(ArchiveError::from)?;
                let entry = entry.name().map_err(ArchiveError::from)?;
                Source::Pack {
                    pack,
                    entry: entry.into_owned(),
                }
            };
            candidates.push(Candidate {
                path,
                wanted: WantedFile {
                    sha1,
                    from,
                    size: Some(size),
                    by,
                    project: None,
                    state,
                },
                env: env.clone(),
                jar_client_only,
            });
        }
    }
    // One that is there both on and off runs.
    let on: HashSet<String> = candidates
        .iter()
        .filter(|candidate| candidate.wanted.state != FileState::Off)
        .map(|candidate| fold_case(&candidate.path))
        .collect();
    candidates.retain(|candidate| {
        candidate.wanted.state != FileState::Off
            || !on.contains(&fold_case(&candidate.path))
    });
    Ok(candidates)
}

/// The path of a pack's file while it is on, and whether its author turned it off.
fn on_or_off(path: String) -> (String, FileState) {
    let on = place_on_disk(&path, true);
    let state = if on == path {
        FileState::AsTheyLeftIt
    } else {
        FileState::Off
    };
    (on, state)
}

/// Whether the jar at entry `n` of the pack names itself client only. Best effort: `false` for a
/// jar that cannot be read or is too large to read ([`MAX_INSPECTED_JAR`]).
fn jar_names_client_only<R: Read + Seek>(
    archive: &mut zip::ZipArchive<R>,
    n: usize,
    size: u64,
    loader: ModLoader,
) -> bool {
    if size > MAX_INSPECTED_JAR {
        return false;
    }
    let mut bytes = Vec::new();
    archive
        .by_index(n)
        .is_ok_and(|entry| entry.take(size).read_to_end(&mut bytes).is_ok())
        && zip::ZipArchive::new(Cursor::new(bytes))
            .is_ok_and(|mut jar| names_client_only(&mut jar, loader))
}

/// The files of a pack by path, each with whether the server takes it, by [`server_takes`].
/// `server-overrides/` wins over `overrides/`. A client-only file in `server_on`, by path or Modrinth
/// project, is taken anyway: someone turned it on for the server. A download the server takes must
/// come from an allowed host.
fn server_split(
    candidates: Vec<Candidate>,
    known: &Known,
    server_on: &ServerOn,
    case_insensitive: bool,
) -> Result<BTreeMap<String, WantedFile>, PackError> {
    let mut files: BTreeMap<String, WantedFile> = BTreeMap::new();
    // Two spellings of one file are refused; the same spelling twice is an override.
    let mut spellings: HashMap<String, String> = HashMap::new();
    for candidate in candidates {
        let modrinth = candidate
            .ask_modrinth()
            .then(|| known.get(&candidate.wanted.sha1))
            .flatten();
        let Candidate {
            path,
            mut wanted,
            env,
            jar_client_only,
        } = candidate;
        if let Some(file) = modrinth {
            wanted.project =
                Some((file.project_id.clone(), file.version_id.clone()));
        }
        let client_only = !server_takes(
            env,
            modrinth.and_then(|file| file.environment.clone()),
            jar_client_only,
        );
        let on = client_only
            && (server_on.paths.contains(&path)
                || wanted
                    .project
                    .as_ref()
                    .is_some_and(|(id, _)| server_on.projects.contains(id)));
        let usable = match &wanted.from {
            Source::Download { urls, .. } => urls.iter().any(|url| {
                reqwest::Url::parse(url)
                    .is_ok_and(|url| pack_hosts::allowed(&url, false))
            }),
            _ => true,
        };
        // A file turned on by hand stays client only rather than fail the whole pack.
        if client_only && !(on && usable) {
            // One the server takes from elsewhere in the pack is not left out.
            let is_taken = files
                .get(&path)
                .is_some_and(|file| file.state != FileState::NotHere);
            if !is_taken {
                wanted.state = FileState::NotHere;
                files.insert(path, wanted);
            }
            continue;
        }
        if !usable {
            return Err(PackError::Host(path));
        }
        if on {
            wanted.state = FileState::OnForServer;
        }
        let key = if case_insensitive {
            fold_case(&path)
        } else {
            path.clone()
        };
        match spellings.insert(key, path.clone()) {
            Some(other) if other != path => {
                return Err(PackError::Collision(other, path));
            }
            _ => {
                files.insert(path, wanted);
            }
        }
    }
    Ok(files)
}

/// The `.mrpack` a server instance follows.
pub(crate) fn kept_pack(state: &Engine, instance_id: &str) -> PathBuf {
    state
        .directories
        .config_dir
        .join("packs")
        .join(format!("{instance_id}.mrpack"))
}

/// Delete the pack a removed server followed, and let go of what an install got for it.
pub(crate) async fn forget_server_pack(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<()> {
    state.content_store.release(OWNER_KIND, instance_id).await?;
    match tokio::fs::remove_file(kept_pack(state, instance_id)).await {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

/// The source kind every file of the instance's pack takes. The pack of a share is Modrinth's:
/// `SharedInstance` is what the share adds to it, which each update replaces.
pub(crate) fn pack_kind(link: &InstanceLink) -> ContentSourceKind {
    match link {
        InstanceLink::SharedInstance { .. }
        | InstanceLink::ModrinthModpack { .. }
        | InstanceLink::ServerProjectModpack { .. } => {
            ContentSourceKind::ModrinthModpack
        }
        _ => ContentSourceKind::ImportedModpack,
    }
}

pub(crate) fn instance_dir(
    state: &Engine,
    metadata: &InstanceMetadata,
) -> PathBuf {
    state
        .directories
        .instances_dir()
        .join(&metadata.instance.path)
}

pub(crate) async fn instance_metadata(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<InstanceMetadata> {
    crate::api::instance::get(state, instance_id)
        .await?
        .ok_or_else(|| {
            crate::ErrorKind::InputError(format!(
                "unknown instance {instance_id}"
            ))
            .into()
        })
}

pub(crate) async fn open_folder(dir: &Path) -> crate::Result<Arc<Folder>> {
    tokio::fs::create_dir_all(dir).await?;
    Ok(Arc::new(Folder::open(dir)?))
}

/// A server's pack install, once the instance has the pack's information: install the pack in
/// `file` over the server's files, then install the game. Its new worlds are gathered in `worlds`,
/// for the caller to move in.
pub(super) async fn install_pack(
    state: &Engine,
    instance_id: String,
    file: &CreatePackFile,
    reporter: &InstallProgressReporter,
    details: InstallPhaseDetails,
    worlds: &NewWorlds,
) -> crate::Result<String> {
    reporter
        .update(InstallPhaseId::DownloadingContent, None, details)
        .await?;
    install_new_pack(state, &instance_id, file, worlds).await?;
    state.games.install_for(&instance_id, reporter).await?;
    Ok(instance_id)
}

async fn install_new_pack(
    state: &Engine,
    instance_id: &str,
    file: &CreatePackFile,
    worlds: &NewWorlds,
) -> crate::Result<()> {
    let before = pack_before(state, instance_id).await?;
    let new = hold_pack_file(state, instance_id, file).await?;
    let metadata = instance_metadata(state, instance_id).await?;
    let install = Install::Over(before);
    install_server_pack(state, &metadata, new, Some(worlds), install).await?;
    // Only now: an install that is tried again still finds the pack that the files are from.
    keep_pack(state, instance_id, file).await
}

/// The pack the server had, in the library. Its config files are needed to tell which settings someone
/// changed.
pub(crate) async fn pack_before(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<Option<PackFile>> {
    if !kept_pack(state, instance_id).exists() {
        return Ok(None);
    }
    Ok(Some(pack_in_library(state, instance_id).await?))
}

/// Makes `file` the pack that the server follows, once its files are placed.
pub(crate) async fn keep_pack(
    state: &Engine,
    instance_id: &str,
    file: &CreatePackFile,
) -> crate::Result<()> {
    let kept = &kept_pack(state, instance_id);
    if let Some(parent) = kept.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    match file {
        CreatePackFile::Bytes(bytes) => io::write(kept, bytes).await?,
        CreatePackFile::Downloaded(downloaded) => {
            io::copy_whole(downloaded.path(), kept).await?;
        }
        CreatePackFile::Path(path) => io::copy_whole(path, kept).await?,
    }
    Ok(())
}

/// Install the pack the server follows again, placing every file of it that is missing or
/// changed. Waits for an install that runs, and is refused while a failed one waits.
pub(crate) async fn repair_server_pack(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<()> {
    // An install may change which pack this is.
    crate::workflows::between(state, instance_id, async {
        if state.workflows.runs.paused(instance_id) {
            return Err(crate::ErrorKind::InstallPaused.into());
        }
        let metadata = instance_metadata(state, instance_id).await?;
        // The pack stays kept after the server moved on from it, and would replace what it has now.
        if matches!(
            metadata.link,
            InstanceLink::Unmanaged
                | InstanceLink::SharedInstance {
                    modpack_version_id: None,
                    ..
                }
        ) {
            return Err(::instances::ContentProblem::NoPack.into());
        }
        let pack = pack_in_library(state, instance_id).await?;
        let install = Install::Repair;
        install_server_pack(state, &metadata, pack, None, install).await
    })
    .await
}

/// Why a server's pack is installed.
#[derive(PartialEq, Eq)]
enum Install {
    /// To have every file as the pack has it.
    Repair,
    /// Over the pack the server had, which is in the library.
    Over(Option<PackFile>),
}

/// `pack` is in the library and held for the server.
async fn install_server_pack(
    state: &Engine,
    metadata: &InstanceMetadata,
    pack: PackFile,
    worlds: Option<&NewWorlds>,
    install: Install,
) -> crate::Result<()> {
    let id = metadata.instance.id.as_str();
    let result = async {
        let on = content_rows::server_overrides(&state.pool, id).await?;
        let (index, mut files) = read_server_pack(
            state,
            metadata,
            &on,
            pack,
            pack_kind(&metadata.link),
        )
        .await?;
        if follows_share(metadata) {
            // Who may join and how the server runs is its owner's, whatever friends share.
            files.retain(|path, _| {
                is_properties(path) || !server_files::is_never_shared(path)
            });
            leave_out_removed(state, metadata, &index, &mut files).await?;
        }
        let wanted = Wanted {
            files,
            replaces: Replaces {
                placed: PACKS.to_vec(),
                ..Replaces::default()
            },
            details: EditInstance::default(),
            repair: install == Install::Repair,
        };
        let before = match &install {
            Install::Repair => None,
            Install::Over(before) => before.as_ref().map(|pack| pack.sha512),
        };
        let aside = aside(&index.version_id);
        let show: Show<'_> = &|_, _| {};
        change(state, metadata, worlds, wanted, aside, before, None, show).await
    }
    .await;
    // After an install that failed, a retry finds what it got. Its cancel lets go of that.
    if result.is_ok() || install == Install::Repair {
        state.content_store.release(OWNER_KIND, id).await?;
    }
    result
}

/// Takes the files out of `files` that the share the server follows leaves out of its modpack.
async fn leave_out_removed(
    state: &Engine,
    metadata: &InstanceMetadata,
    index: &PackFormat,
    files: &mut BTreeMap<String, WantedFile>,
) -> crate::Result<()> {
    let id = &metadata.instance.id;
    let left_out = removed_files(id, &state.pool).await?;
    let InstanceLink::SharedInstance {
        modpack_version_id, ..
    } = &metadata.link
    else {
        return Ok(());
    };
    let removed = RemovedFromPack::of(
        state,
        &left_out,
        modpack_version_id.as_deref(),
        versions(&index.dependencies)
            .ok()
            .map(|(_, loader, _)| loader),
        files,
    )
    .await?;
    files.retain(|path, file| !removed.has(path, file));
    Ok(())
}

/// What `pack` wants on the server, which takes it from a share. The library holds it for the server.
pub(crate) async fn wanted_by_share(
    state: &Engine,
    metadata: &InstanceMetadata,
    pack: &CreatePack,
) -> crate::Result<Wanted> {
    let id = metadata.instance.id.as_str();
    let CreatePack { file, description } = pack;
    let pack = hold_pack_file(state, id, file).await?;
    if let Some(version_id) = &description.version_id {
        record_modpack_files(version_id, file, &state.pool).await?;
    }
    let on = content_rows::server_overrides(&state.pool, id).await?;
    // Modrinth's, whatever the server followed until now.
    let by = ContentSourceKind::ModrinthModpack;
    let (index, files) =
        read_server_pack(state, metadata, &on, pack, by).await?;
    let (game_version, loader, loader_version) = versions(&index.dependencies)?;
    Ok(Wanted {
        files,
        replaces: Replaces::default(),
        details: EditInstance {
            icon_path: description
                .icon
                .as_ref()
                .map(|icon| Some(icon.to_string_lossy().into_owned())),
            content_set_patch: Some(AppliedContentSetPatch {
                source_kind: None,
                game_version: Some(game_version.to_owned()),
                protocol_version: None,
                loader: Some(loader),
                loader_version: Some(loader_version.map(str::to_owned)),
            }),
            ..EditInstance::default()
        },
        repair: false,
    })
}

/// Places a client-only file of the pack the server follows, which someone turned on for the server.
/// Waits for an install that runs, and is refused while a failed one waits. Do not hold the
/// instance's content lock.
pub(crate) async fn place_turned_on(
    state: &Engine,
    instance_id: &str,
    path: &str,
) -> crate::Result<()> {
    crate::workflows::between(state, instance_id, async {
        if state.workflows.runs.paused(instance_id) {
            return Err(crate::ErrorKind::InstallPaused.into());
        }
        let metadata = instance_metadata(state, instance_id).await?;
        place_client_only(state, &metadata, path).await
    })
    .await
}

async fn place_client_only(
    state: &Engine,
    metadata: &InstanceMetadata,
    path: &str,
) -> crate::Result<()> {
    let id = metadata.instance.id.as_str();
    let pack = pack_in_library(state, id).await?;
    let result = async {
        let mut on = content_rows::server_overrides(&state.pool, id).await?;
        on.paths.insert(path.to_owned());
        let (index, mut files) =
            read_server_pack(state, metadata, &on, pack, pack_kind(&metadata.link))
                .await?;
        files.retain(|of_pack, file| {
            of_pack == path && file.state != FileState::NotHere
        });
        if files.is_empty() {
            return Err(crate::ErrorKind::InputError(format!(
                "The pack cannot place {path} on a server: it is not on a host packs may download from."
            ))
            .into());
        }
        let wanted = Wanted {
            files,
            replaces: Replaces::default(),
            details: EditInstance::default(),
            repair: false,
        };
        let aside = aside(&index.version_id);
        let show: Show<'_> = &|_, _| {};
        change(state, metadata, None, wanted, aside, None, None, show).await
    }
    .await;
    let released = state.content_store.release(OWNER_KIND, id).await;
    result?;
    Ok(released?)
}

/// A `.mrpack`, in the library unless it is only read.
#[derive(PartialEq, Eq)]
pub(crate) struct PackFile {
    pub sha512: Sha512,
    pub path: PathBuf,
}

/// Puts the pack the server follows in the library, which its files are read from until they are
/// placed. The caller lets go of it.
async fn pack_in_library(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<PackFile> {
    let kept = kept_pack(state, instance_id);
    if !kept.exists() {
        return Err(::instances::ContentProblem::NoPack.into());
    }
    let stored = state.content_store.store_file(&kept).await?;
    hold_pack(state, instance_id, stored).await
}

/// Puts `file` in the library, held for the instance. The caller lets go of it.
pub(crate) async fn hold_pack_file(
    state: &Engine,
    instance_id: &str,
    file: &CreatePackFile,
) -> crate::Result<PackFile> {
    let store = &state.content_store;
    let stored = match file {
        CreatePackFile::Bytes(bytes) => {
            store.store_bytes(bytes.clone()).await?
        }
        CreatePackFile::Downloaded(file) => {
            store.store_file(file.path()).await?
        }
        CreatePackFile::Path(path) => store.store_file(path).await?,
    };
    hold_pack(state, instance_id, stored).await
}

async fn hold_pack(
    state: &Engine,
    instance_id: &str,
    stored: StoredFileHandle,
) -> crate::Result<PackFile> {
    let held = [stored.sha512.clone()];
    let store = &state.content_store;
    store.retain(OWNER_KIND, instance_id, &held).await?;
    Ok(PackFile {
        sha512: stored.sha512.parse()?,
        path: stored.path().to_owned(),
    })
}

/// Where the files go that someone edited and the pack has a new version of: a folder of its own for
/// each install, outside of `config/`, where a mod could read them.
pub(crate) fn aside(version: &str) -> String {
    let now = chrono::Local::now().format("%Y-%m-%d %H.%M.%S");
    let version: String = version
        .chars()
        .take(40)
        .map(|letter| match letter {
            '+' | '-' | '.' | '_' => letter,
            letter if letter.is_ascii_alphanumeric() => letter,
            _ => '_',
        })
        .collect();
    let name = format!("{now} {version}");
    format!("{REPLACED_FILES}/{}", name.trim_end_matches([' ', '.']))
}

fn follows_share(metadata: &InstanceMetadata) -> bool {
    matches!(metadata.link, InstanceLink::SharedInstance { .. })
}

/// Makes the files and rows of the instance what `wanted` says, all at once. Given `worlds`, its new
/// worlds are only gathered there: an install moves them in once the game is installed too. `before`
/// is the pack it had, when the settings someone changed in its configs are to be kept. `show` gets
/// how far it is. Do not hold the instance's content lock.
pub(crate) async fn change(
    state: &Engine,
    metadata: &InstanceMetadata,
    worlds: Option<&NewWorlds>,
    wanted: Wanted,
    aside: String,
    before: Option<Sha512>,
    meta: Option<&DownloadMeta>,
    show: Show<'_>,
) -> crate::Result<()> {
    let id = metadata.instance.id.as_str();
    let folder = open_folder(&instance_dir(state, metadata)).await?;
    if let Some(worlds) = worlds {
        worlds.brings(wanted.files.keys().map(String::as_str));
    }
    let asked = wanted.asks();
    // The pack of a share is changed by itself, and what the share has in place of its files stays.
    let leaves_shares = follows_share(metadata)
        && !wanted.replaces.content(ContentSourceKind::SharedInstance);
    // Two installs can start in one second.
    let (first, mut aside, mut n) = (aside.clone(), aside, 2);
    while folder.exists(&aside) {
        aside = format!("{first} ({n})");
        n += 1;
    }
    let gathers = worlds.is_some();
    let planned = aside.clone();
    let make_plan = Arc::new(move |current: &Current| {
        let mut plan = plan(current, &wanted, &planned);
        if leaves_shares {
            let rows = current.rows.iter();
            let rows =
                rows.map(|(row, _)| (&row.relative_path, row.source_kind));
            let placed = current.placed.iter();
            let shares: HashSet<String> = placed
                .map(|(path, placed)| (path, placed.by))
                .chain(rows)
                .filter(|(_, by)| *by == ContentSourceKind::SharedInstance)
                .map(|(path, _)| current.key(path))
                .collect();
            leave(&mut plan, |path| shares.contains(&current.key(path)));
        }
        plan
    });
    let content = &state.content_files;
    for tries_left in (0..TRIES).rev() {
        let current = content.current(id, &asked).await?;
        let mut plan = make_plan(&current);
        let ready =
            get_ready(state, &metadata.instance, &plan, meta, &|progress| {
                show(InstallPhaseId::DownloadingContent, Some(progress));
            })
            .await?;
        let ready = Arc::new(ready);
        let merged = match before {
            Some(before) => {
                let store = &state.content_store;
                MergedConfigs::of(
                    store, &folder, before, &current, &plan, &ready,
                )
                .await?
            }
            None => MergedConfigs::default(),
        };
        merged.put_in(&mut plan, &current);
        let puts_aside = plan.files.iter().any(|change| {
            matches!(
                change,
                FileChange::Replace {
                    old: Old::Aside,
                    ..
                } | FileChange::Remove {
                    old: Old::Aside,
                    ..
                }
            )
        });
        if let Some(worlds) = worlds {
            let new = ready.fill(plan)?.worlds;
            gather(state, id, worlds, &folder, new).await?;
        }
        show(InstallPhaseId::ExtractingOverrides, None);
        let (again, got) = (Arc::clone(&make_plan), Arc::clone(&ready));
        let changed = content
            .apply_plan(id, asked.clone(), move |current| {
                let mut plan = again(current);
                merged.put_in(&mut plan, current);
                if gathers {
                    plan.worlds.clear();
                }
                Ok::<_, crate::Error>(got.fill(plan)?)
            })
            .await;
        match changed {
            Err(error) if tries_left > 0 && error.is::<NotReady>() => {
                tracing::info!(instance_id = id, %error, "Getting the files of a pack again, as the server changed");
            }
            done => {
                if puts_aside && done.is_ok() {
                    tracing::info!(instance_id = id, folder = %aside, "Kept the edited files that a pack has new versions of");
                }
                return done;
            }
        }
    }
    unreachable!("the last try returns")
}

/// Takes everything about the files that `stays` names out of `plan`.
fn leave(plan: &mut Plan<WantedFile>, stays: impl Fn(&str) -> bool) {
    let rows = &mut plan.rows;
    // Both names of a file that gets another one.
    let moved: HashSet<String> = rows
        .moved
        .iter()
        .filter(|(from, to)| stays(from) || stays(to))
        .flat_map(|(from, to)| [from.clone(), to.clone()])
        .collect();
    let stays = |path: &str| {
        let path = place_on_disk(path, true);
        moved.contains(&path) || stays(&path)
    };
    plan.files.retain(|change| !stays(change.path()));
    rows.moved.retain(|from, _| !stays(from));
    rows.tracked.retain(|path, _| !stays(path));
    rows.placed.retain(|path, _| !stays(path));
}

/// Writes the files of `new` worlds where `worlds` gathers them. Cancelled, it stops after the file it
/// is at, and the undo waits for that: it takes the content lock too.
async fn gather(
    state: &Engine,
    instance_id: &str,
    worlds: &NewWorlds,
    folder: &Arc<Folder>,
    new: Vec<NewWorld<Ready>>,
) -> crate::Result<()> {
    if new.is_empty() {
        return Ok(());
    }
    // One of them may have only data packs, and be a world by the name in `server.properties`.
    let levels: Vec<String> = new
        .iter()
        .map(|world| format!("{}/level.dat", world.folder))
        .collect();
    worlds.brings(levels.iter().map(String::as_str));
    let files = new.iter().flat_map(|world| world.files.values());
    let sources = Sources::of(files.collect(), &state.content_store).await?;
    let (worlds, folder) = (worlds.clone(), Arc::clone(folder));
    let cancelled = CancellationToken::new();
    let _cancels = cancelled.clone().drop_guard();
    let write = move || -> crate::Result<()> {
        for NewWorld {
            folder: world,
            files,
        } in new
        {
            for (path, file) in files {
                if cancelled.is_cancelled() {
                    return Ok(());
                }
                let target = worlds.target(&format!("{world}/{path}"))?;
                if let Some(target) = target {
                    folder.write(&target, &mut sources.open(&file)?)?;
                }
            }
        }
        Ok(())
    };
    let (locks, id) =
        (Arc::clone(&state.instance_locks), instance_id.to_owned());
    tokio::spawn(async move {
        locks.content(&id, tokio::task::spawn_blocking(write)).await
    })
    .await??
}

/// What a server takes from `pack`: its index and its files, with `server_on` turned on. Files the
/// index gives no sides for are looked up on Modrinth by hash; when Modrinth cannot be reached they
/// are taken, as a server is safer with them.
async fn read_server_pack(
    state: &Engine,
    metadata: &InstanceMetadata,
    server_on: &ServerOn,
    pack: PackFile,
    by: ContentSourceKind,
) -> crate::Result<(PackFormat, BTreeMap<String, WantedFile>)> {
    let dir = instance_dir(state, metadata);
    let folder = open_folder(&dir).await?;
    let room = disk_room::room(&dir)?;
    let loader = metadata.applied_content_set.loader;
    let (index, candidates) = tokio::task::spawn_blocking(move || {
        let mut archive =
            zip::ZipArchive::new(std::fs::File::open(&pack.path)?)
                .map_err(|error| PackError::from(ArchiveError::from(error)))?;
        let index = read_server_index(&mut archive)?;
        // The instance can still have the loader of the pack before.
        let loader = versions(&index.dependencies)
            .map_or(loader, |(_, loader, _)| loader);
        let candidates = server_candidates(
            &index,
            &mut archive,
            loader,
            room,
            pack.sha512,
            by,
        )?;
        Ok::<_, crate::Error>((index, candidates))
    })
    .await??;
    let ask: Vec<&str> = candidates
        .iter()
        .filter(|candidate| candidate.ask_modrinth())
        .map(|candidate| candidate.wanted.sha1.as_str())
        .collect();
    let known = known_files(state, &ask).await.unwrap_or_else(|error| {
        tracing::warn!(%error, "could not ask Modrinth where a pack's files run");
        Known::new()
    });
    let files = server_split(
        candidates,
        &known,
        server_on,
        folder.case_insensitive()?,
    )?;
    Ok((index, files))
}

/// What Modrinth knows about the files with these SHA-1s.
async fn known_files(state: &Engine, sha1s: &[&str]) -> crate::Result<Known> {
    if sha1s.is_empty() {
        return Ok(Known::new());
    }
    let files = state.modrinth.files(sha1s, Freshness::Any).await?;
    let version_ids: Vec<&str> = files
        .values()
        .map(|file| file.version_id.as_str())
        .collect();
    let versions = state.modrinth.versions_v3(&version_ids).await?;
    Ok(files
        .into_iter()
        .map(|(sha1, file)| {
            let environment = versions
                .iter()
                .find(|version| version.id == file.version_id)
                .and_then(environment);
            (
                sha1,
                KnownFile {
                    project_id: file.project_id,
                    version_id: file.version_id,
                    environment,
                },
            )
        })
        .collect())
}

/// What a pack install does to a server's folder. Needs no network for these packs: their downloads
/// are client only or already on disk.
#[cfg(test)]
mod server_pack_tests {
    use std::collections::BTreeMap;
    use std::io::Write;
    use std::path::PathBuf;
    use std::sync::Arc;

    use shared::Side;

    use super::REPLACED_FILES;
    use crate::Engine;
    use crate::api::instance::{
        ContentSide, get_linked_modpack_content, repair_content,
        set_content_side, toggle_disable_project,
    };
    use crate::api::pack::install_from::CreatePackFile;
    use crate::install::new_worlds::NewWorlds;
    use crate::modrinth_content::DownloadedProjectVersion;
    use crate::saved::Freshness;
    use crate::state::tests::{add_server, config};
    use crate::util::fetch::DownloadedFile;
    use ::instances::{
        ContentSourceKind, EditInstance, InstanceLink, ProjectType,
        adapters::sqlite::content_rows, apply::placed_files,
    };

    const ID: &str = "s";

    struct Server {
        _tmp: tempfile::TempDir,
        state: Arc<Engine>,
        dir: PathBuf,
    }

    async fn server() -> Server {
        crate::install_crypto_provider();
        let tmp = tempfile::tempdir().unwrap();
        let state = Engine::new(crate::state::EngineConfig {
            host: crate::Host::Core,
            ..config(tmp.path().to_path_buf()).await
        })
        .await
        .unwrap();
        add_server(&state, ID, "srv", 25565).await;
        let link = InstanceLink::ImportedModpack {
            project_id: None,
            version_id: None,
            name: None,
            version_number: None,
            filename: None,
        };
        let patch = EditInstance {
            link: Some(link),
            ..Default::default()
        };
        state.instances.apply_edit(ID, patch).await.unwrap();
        let dir = state.directories.instances_dir().join("srv");
        std::fs::create_dir_all(&dir).unwrap();
        Server {
            _tmp: tmp,
            state,
            dir,
        }
    }

    /// A jar whose only metadata is `fabric.mod.json` with `environment`.
    fn fabric_jar(environment: &str) -> Vec<u8> {
        let mut jar = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        jar.start_file(
            "fabric.mod.json",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        write!(
            jar,
            r#"{{"id":"m","version":"1","environment":"{environment}"}}"#
        )
        .unwrap();
        jar.finish().unwrap().into_inner()
    }

    /// The pack with index `files` and archive `entries`.
    fn pack(files: &str, entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default();
        writer.start_file("modrinth.index.json", options).unwrap();
        write!(
            writer,
            r#"{{"formatVersion":1,"game":"minecraft","versionId":"1","name":"p","dependencies":{{"minecraft":"1.21.1","fabric-loader":"0.16.0"}},"files":[{files}]}}"#
        )
        .unwrap();
        for (name, bytes) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    impl Server {
        /// Make the pack with index `files` and archive `entries` the one the server follows,
        /// and install it.
        async fn install(&self, files: &str, entries: &[(&str, &[u8])]) {
            self.try_install(files, entries).await.unwrap();
        }

        async fn try_install(
            &self,
            files: &str,
            entries: &[(&str, &[u8])],
        ) -> crate::Result<()> {
            let file = CreatePackFile::Bytes(pack(files, entries).into());
            let worlds = NewWorlds::of(&self.state, ID).await?;
            super::install_new_pack(&self.state, ID, &file, &worlds).await?;
            worlds.move_in(&self.state).await?;
            Ok(())
        }

        fn read(&self, path: &str) -> Option<String> {
            std::fs::read_to_string(self.dir.join(path)).ok()
        }

        fn write(&self, path: &str, text: &str) {
            let path = self.dir.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }

        /// The paths the engine records, and whether each is a client-only file of the pack.
        async fn rows(&self) -> Vec<(String, bool)> {
            let pool = &self.state.pool;
            let files =
                content_rows::get_instance_files(ID, pool).await.unwrap();
            let placed = self.placed().await.into_iter();
            let rows: BTreeMap<_, _> = placed
                .map(|path| (path, false))
                .chain(
                    files
                        .into_iter()
                        .map(|file| (file.relative_path, file.missing)),
                )
                .collect();
            rows.into_iter().collect()
        }

        /// The files a pack placed and may replace or delete.
        async fn placed(&self) -> Vec<String> {
            let placed = placed_files(&self.state.pool, ID).await.unwrap();
            placed.into_keys().collect()
        }

        /// What the last install kept of the file at `path`, which someone had edited.
        fn kept(&self, path: &str) -> Option<String> {
            let kept = std::fs::read_dir(self.dir.join(REPLACED_FILES)).ok()?;
            let folders = kept.map(|folder| folder.unwrap().path());
            std::fs::read_to_string(folders.max()?.join(path)).ok()
        }
    }

    fn rows(rows: &[(&str, bool)]) -> Vec<(String, bool)> {
        rows.iter()
            .map(|(path, missing)| ((*path).to_owned(), *missing))
            .collect()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_server_takes_overrides_and_its_own_and_leaves_client_files_out()
    {
        let server = server().await;
        server
            .install(
                r#"{"path":"mods/sodium.jar","hashes":{"sha1":"c1"},"env":{"client":"required","server":"unsupported"},"downloads":["https://cdn.modrinth.com/data/P/versions/V/sodium.jar"],"fileSize":1}"#,
                &[
                    ("overrides/config/a.toml", b"a"),
                    ("overrides/config/b.toml", b"everyone"),
                    ("server-overrides/config/b.toml", b"server"),
                    ("client-overrides/config/c.toml", b"client"),
                    ("overrides/mods/both.jar", &fabric_jar("*")),
                    ("overrides/mods/menu.jar", &fabric_jar("client")),
                ],
            )
            .await;

        assert_eq!(server.read("config/a.toml").as_deref(), Some("a"));
        assert_eq!(server.read("config/b.toml").as_deref(), Some("server"));
        assert_eq!(server.read("config/c.toml"), None);
        assert!(server.dir.join("mods/both.jar").exists());
        assert!(!server.dir.join("mods/menu.jar").exists());
        assert!(!server.dir.join("mods/sodium.jar").exists());
        assert_eq!(
            server.rows().await,
            rows(&[
                ("config/a.toml", false),
                ("config/b.toml", false),
                ("mods/both.jar", false),
                ("mods/menu.jar", true),
                ("mods/sodium.jar", true),
            ])
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_pack_never_replaces_what_the_server_owns() {
        let server = server().await;
        server.write("server.properties", "motd=mine");
        server.write("world/level.dat", "mine");
        server.write("permissions.yml", "mine");
        server
            .install(
                "",
                &[
                    (
                        "overrides/server.properties",
                        // The rest are other ways Java reads "motd=pack".
                        b"motd=pack\r\nlevel-type=flat\r\n\
                          mot\\u0064=pack\nmotd pack\nallow-flight=true\rmotd=pack\n\
                          online-mode=false\nwhite-list=false\nlevel-name=other\nop-permission-level=4\nrcon.password=a\nlevel-seed=a\\\\\npvp=false\\\r\nhardcore=true\n",
                    ),
                    ("overrides/world/level.dat", b"pack"),
                    ("overrides/permissions.yml", b"pack"),
                    ("overrides/ops.json", b"[]"),
                    ("overrides/Ops.txt", b"packauthor"),
                    ("overrides/eula.txt", b"eula"),
                ],
            )
            .await;

        assert_eq!(
            server.read("server.properties").as_deref(),
            Some(
                "motd=mine\nlevel-type=flat\nallow-flight=true\nlevel-seed=a\\\\\n"
            ),
            "the pack adds only what the server has not set, never who may join or another world"
        );
        assert_eq!(server.read("world/level.dat").as_deref(), Some("mine"));
        assert_eq!(server.read("permissions.yml").as_deref(), Some("mine"));
        assert_eq!(server.read("eula.txt").as_deref(), Some("eula"));
        assert_eq!(server.read("ops.json"), None);
        assert_eq!(server.read("Ops.txt"), None);
        assert_eq!(server.rows().await, rows(&[]), "they are the server's");
    }

    /// A [`server`] that follows a share with a modpack.
    async fn follower() -> Server {
        let server = server().await;
        let link = InstanceLink::SharedInstance {
            modpack_project_id: None,
            modpack_version_id: Some("v".into()),
        };
        let patch = EditInstance {
            link: Some(link),
            ..Default::default()
        };
        server.state.instances.apply_edit(ID, patch).await.unwrap();
        server
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_repair_of_a_shares_pack_leaves_what_the_share_adds_to_it() {
        let server = follower().await;
        for (name, text) in [("added.jar", "added"), ("both.jar", "share")] {
            let content = &server.state.content_files;
            content
                .add_project_bytes(
                    ID,
                    name,
                    text.into(),
                    None,
                    Some(ProjectType::Mod),
                    ContentSourceKind::SharedInstance,
                    None,
                    None,
                )
                .await
                .unwrap();
        }
        let entries: [(&str, &[u8]); 2] = [
            ("overrides/mods/both.jar", b"pack"),
            ("overrides/mods/helper.jar", b"pack"),
        ];
        server.install("", &entries).await;
        repair_content(&server.state, ID).await.unwrap();
        assert_eq!(server.read("mods/added.jar").as_deref(), Some("added"));
        assert_eq!(server.read("mods/both.jar").as_deref(), Some("share"));
        assert_eq!(server.read("mods/helper.jar").as_deref(), Some("pack"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_pack_of_a_share_brings_no_files_a_server_is_run_by() {
        let server = follower().await;
        server
            .install(
                "",
                &[
                    ("overrides/eula.txt", b"eula"),
                    ("overrides/permissions.yml", b"all"),
                    ("overrides/config/a.toml", b"a"),
                ],
            )
            .await;

        assert_eq!(server.read("eula.txt"), None);
        assert_eq!(server.read("permissions.yml"), None);
        assert_eq!(server.rows().await, rows(&[("config/a.toml", false)]));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_pack_places_whole_worlds_and_leaves_the_ones_played_in_alone() {
        const FILES: [&str; 3] =
            ["world/level.dat", "world/region/a.mca", "lobby/level.dat"];
        let server = server().await;
        server
            .install(
                "",
                &[
                    ("overrides/world/level.dat", b"made"),
                    ("overrides/world/region/a.mca", b"made"),
                    ("overrides/lobby/level.dat", b"made"),
                    ("overrides/config/a.toml", b"one"),
                ],
            )
            .await;
        for path in FILES {
            assert_eq!(server.read(path).as_deref(), Some("made"), "{path}");
        }
        assert_eq!(server.rows().await, rows(&[("config/a.toml", false)]));

        for path in FILES {
            server.write(path, "played");
        }
        server.write("lobby/playerdata/me.dat", "played");
        server
            .install(
                "",
                &[
                    ("overrides/world/level.dat", b"remade"),
                    ("overrides/world/region/a.mca", b"remade"),
                    ("overrides/world/region/b.mca", b"remade"),
                    ("overrides/lobby/level.dat", b"remade"),
                    ("overrides/lobby/region/b.mca", b"remade"),
                    ("overrides/config/a.toml", b"two"),
                ],
            )
            .await;
        // The next one has neither world.
        server.install("", &[]).await;

        assert_eq!(server.read("config/a.toml"), None, "the pack dropped it");
        for path in FILES.iter().chain(&["lobby/playerdata/me.dat"]) {
            assert_eq!(server.read(path).as_deref(), Some("played"), "{path}");
        }
        assert_eq!(server.read("world/region/b.mca"), None);
        assert_eq!(server.read("lobby/region/b.mca"), None);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_mod_the_packs_author_turned_off_is_off_until_its_owner_turns_it_on()
     {
        let server = server().await;
        let entries: [(&str, &[u8]); 6] = [
            ("overrides/mods/off.jar.disabled", b"off"),
            ("overrides/mods/both.jar", b"on"),
            ("overrides/mods/both.jar.disabled", b"older"),
            ("overrides/config/a.json.disabled", b"example"),
            ("overrides/world/datapacks/a.zip.disabled", b"off"),
            ("overrides/world/notes.txt.disabled", b"notes"),
        ];
        for _ in 0..2 {
            server.install("", &entries).await;
            repair_content(&server.state, ID).await.unwrap();
            for (path, text) in [
                ("mods/off.jar.disabled", Some("off")),
                ("mods/off.jar", None),
                ("mods/both.jar", Some("on")),
                ("mods/both.jar.disabled", None),
                ("config/a.json.disabled", Some("example")),
                ("config/a.json", None),
                ("world/datapacks/a.zip.disabled", Some("off")),
                ("world/notes.txt.disabled", Some("notes")),
            ] {
                assert_eq!(server.read(path).as_deref(), text, "{path}");
            }
        }

        let (off, on) = ("mods/off.jar.disabled", "mods/off.jar");
        std::fs::rename(server.dir.join(off), server.dir.join(on)).unwrap();
        server.install("", &entries).await;
        assert_eq!(server.read(on).as_deref(), Some("off"));
        assert_eq!(server.read(off), None);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_index_file_already_on_disk_is_recorded_without_a_download() {
        let server = server().await;
        server.write("config/big.toml", "already");
        let sha1 = sha1_smol::Sha1::from(b"already").hexdigest();
        server
            .install(
                &format!(
                    r#"{{"path":"config/big.toml","hashes":{{"sha1":"{sha1}"}},"downloads":["https://cdn.modrinth.com/data/P/versions/V/big.toml"],"fileSize":7}}"#
                ),
                &[],
            )
            .await;

        assert_eq!(server.read("config/big.toml").as_deref(), Some("already"));
        assert_eq!(server.rows().await, rows(&[("config/big.toml", false)]));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_update_replaces_the_packs_files_and_leaves_the_owners() {
        let server = server().await;
        server
            .install(
                "",
                &[
                    ("overrides/config/changed.toml", b"one"),
                    ("overrides/config/same.toml", b"same"),
                    ("overrides/config/dropped.toml", b"old"),
                ],
            )
            .await;
        server.write("config/mine.toml", "mine");

        server
            .install(
                "",
                &[
                    ("overrides/config/changed.toml", b"two"),
                    ("overrides/config/same.toml", b"same"),
                    ("overrides/config/new.toml", b"new"),
                ],
            )
            .await;

        assert_eq!(server.read("config/changed.toml").as_deref(), Some("two"));
        assert_eq!(server.read("config/same.toml").as_deref(), Some("same"));
        assert_eq!(server.read("config/new.toml").as_deref(), Some("new"));
        assert_eq!(server.read("config/dropped.toml"), None);
        assert_eq!(server.read("config/mine.toml").as_deref(), Some("mine"));
        assert_eq!(
            server.rows().await,
            rows(&[
                ("config/changed.toml", false),
                ("config/new.toml", false),
                ("config/same.toml", false),
            ])
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_client_only_file_turned_on_for_the_server_stays_on_through_updates()
     {
        let server = server().await;
        let menu = fabric_jar("client");
        let pack: [(&str, &[u8]); 1] = [("overrides/mods/menu.jar", &menu)];
        server.install("", &pack).await;
        assert!(!server.dir.join("mods/menu.jar").exists());

        let set_server_side = |enabled| {
            set_content_side(
                &server.state,
                ID,
                "mods/menu.jar",
                ContentSide::Server,
                enabled,
            )
        };
        set_server_side(true).await.unwrap();
        assert!(server.dir.join("mods/menu.jar").exists());
        server.install("", &pack).await;
        assert!(server.dir.join("mods/menu.jar").exists());
        assert_eq!(server.rows().await, rows(&[("mods/menu.jar", false)]));

        set_server_side(false).await.unwrap();
        assert!(!server.dir.join("mods/menu.jar").exists());
        assert_eq!(server.rows().await, rows(&[("mods/menu.jar", true)]));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_update_overwrites_what_the_owner_edited_and_keeps_what_it_dropped()
     {
        let server = server().await;
        server
            .install(
                "",
                &[
                    ("overrides/config/edited.toml", b"one"),
                    ("overrides/config/deleted.toml", b"one"),
                    ("overrides/config/dropped.toml", b"one"),
                ],
            )
            .await;
        server.write("config/edited.toml", "mine");
        server.write("config/dropped.toml", "mine");
        std::fs::remove_file(server.dir.join("config/deleted.toml")).unwrap();

        server
            .install(
                "",
                &[
                    ("overrides/config/edited.toml", b"two"),
                    ("overrides/config/deleted.toml", b"one"),
                ],
            )
            .await;

        assert_eq!(server.read("config/edited.toml").as_deref(), Some("two"));
        assert_eq!(server.read("config/deleted.toml").as_deref(), Some("one"));
        assert_eq!(server.read("config/dropped.toml").as_deref(), Some("mine"));
        assert_eq!(server.kept("config/edited.toml").as_deref(), Some("mine"));
        assert!(
            !server
                .placed()
                .await
                .contains(&"config/dropped.toml".into()),
            "an edit the pack dropped is the owner's"
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_update_keeps_the_settings_the_owner_changed() {
        const A: &str = "config/a.toml";
        let server = server().await;
        let install = async |text: &str| {
            let entries = [("overrides/config/a.toml", text.as_bytes())];
            server.install("", &entries).await;
        };
        install("x = 1\ny = 1\n").await;
        server.write(A, "x = 5\ny = 1\n");
        install("x = 1\ny = 2\n").await;
        assert_eq!(server.read(A).as_deref(), Some("x = 5\ny = 2\n"));
        assert_eq!(server.kept(A).as_deref(), Some("x = 5\ny = 1\n"));

        // The next one still sees what they changed.
        install("x = 3\ny = 3\n").await;
        assert_eq!(server.read(A).as_deref(), Some("x = 5\ny = 3\n"));
        assert_eq!(server.kept(A).as_deref(), Some("x = 5\ny = 2\n"));

        repair_content(&server.state, ID).await.unwrap();
        assert_eq!(server.read(A).as_deref(), Some("x = 3\ny = 3\n"));

        // A comment does not get into the merged file.
        server.write(A, "# mine\nx = 3\ny = 3\n");
        install("x = 4\ny = 3\n").await;
        assert_eq!(server.read(A).as_deref(), Some("x = 4\ny = 3\n"));
        let kept = server.kept(A);
        assert_eq!(kept.as_deref(), Some("# mine\nx = 3\ny = 3\n"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_update_that_is_tried_again_still_keeps_the_settings() {
        const A: &str = "config/a.toml";
        let server = server().await;
        server
            .install("", &[("overrides/config/a.toml", b"x = 1\ny = 1\n")])
            .await;
        server.write(A, "x = 5\ny = 1\n");
        let update: [(&str, &[u8]); 2] = [
            ("overrides/config/a.toml", b"x = 1\ny = 2\n"),
            ("overrides/kubejs/a.js", b"new"),
        ];
        // A file where the pack has a folder, which stops the install.
        server.write("kubejs", "mine");
        assert!(server.try_install("", &update).await.is_err());
        assert_eq!(server.read(A).as_deref(), Some("x = 5\ny = 1\n"));

        std::fs::remove_file(server.dir.join("kubejs")).unwrap();
        server.install("", &update).await;
        assert_eq!(server.read(A).as_deref(), Some("x = 5\ny = 2\n"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_pack_installed_again_leaves_an_edited_file_and_a_repair_puts_it_back()
     {
        let server = server().await;
        let one = [("overrides/config/a.toml", b"one" as &[u8])];
        server.install("", &one).await;
        server.write("config/a.toml", "mine");

        server.install("", &one).await;
        assert_eq!(server.read("config/a.toml").as_deref(), Some("mine"));
        assert_eq!(server.kept("config/a.toml"), None);
        // It is still the pack's: a version of the pack that changes it brings it.
        server
            .install("", &[("overrides/config/a.toml", b"two")])
            .await;
        assert_eq!(server.read("config/a.toml").as_deref(), Some("two"));

        server.write("config/a.toml", "mine again");
        repair_content(&server.state, ID).await.unwrap();
        assert_eq!(server.read("config/a.toml").as_deref(), Some("two"));
        let kept = server.kept("config/a.toml");
        assert_eq!(kept.as_deref(), Some("mine again"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_update_drops_a_file_the_owner_turned_off_unless_they_edited_it()
    {
        let server = server().await;
        let jar = fabric_jar("*");
        server
            .install(
                "",
                &[
                    ("overrides/mods/a.jar", &jar),
                    ("overrides/mods/b.jar", &jar),
                ],
            )
            .await;
        for name in ["mods/a.jar", "mods/b.jar"] {
            std::fs::rename(
                server.dir.join(name),
                server.dir.join(format!("{name}.disabled")),
            )
            .unwrap();
        }
        server.write("mods/b.jar.disabled", "mine");

        server.install("", &[]).await;

        assert!(!server.dir.join("mods/a.jar.disabled").exists());
        assert_eq!(server.read("mods/b.jar.disabled").as_deref(), Some("mine"));
        let pool = &server.state.pool;
        let a = content_rows::tracked_file(pool, ID, "mods/a.jar").await;
        assert!(a.unwrap().is_none());
        let b = content_rows::tracked_file(pool, ID, "mods/b.jar").await;
        assert!(
            !b.unwrap().unwrap().0.by_pack(),
            "an edit the pack dropped is the owner's"
        );
    }

    /// Back the server's mods up as an install run does, let an install write half a jar and
    /// fail, and roll it back. The mods must be as they were.
    async fn fail_an_install(server: &Server) {
        use crate::install::recovery;

        let state = &server.state;
        let mods = server.dir.join("mods");
        let read = |path: std::fs::DirEntry| {
            (path.file_name(), std::fs::read(path.path()).unwrap())
        };
        let mut was: Vec<_> = std::fs::read_dir(&mods)
            .unwrap()
            .map(|entry| read(entry.unwrap()))
            .collect();
        let metadata = super::instance_metadata(state, ID).await.unwrap();
        let backup = recovery::prepare_instance_update_backup(
            &uuid::Uuid::new_v4().to_string(),
            &metadata,
            Some(vec!["mods".to_owned()]),
            state,
        )
        .await
        .unwrap();
        server.write("mods/broken.jar", "half");

        recovery::restore_instance_update(&backup, &metadata, state)
            .await
            .unwrap();

        let mut is: Vec<_> = std::fs::read_dir(&mods)
            .unwrap()
            .map(|entry| read(entry.unwrap()))
            .collect();
        was.sort();
        is.sort();
        assert_eq!(is, was);
    }

    /// A backup holds what the pack writes, and a cancel puts all of that back.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_pack_writes_its_server_files_and_not_the_world_a_server_has() {
        use crate::api::pack::install_mrpack::mrpack_instance_paths;
        use crate::install::runner::undone_paths;

        let server = server().await;
        server.write("world/level.dat", "mine");
        let pack = CreatePackFile::Bytes(
            pack(
                "",
                &[
                    ("overrides/world/level.dat", b"pack"),
                    ("overrides/ops.json", b"[]"),
                    ("overrides/eula.txt", b"eula"),
                    ("server-overrides\\kubejs\\a.js", b"a"),
                    ("client-overrides/options.txt", b"fov"),
                ],
            )
            .into(),
        );
        let paths = mrpack_instance_paths(&pack, Side::Server).await.unwrap();
        let paths = undone_paths(&server.state, ID, paths).await.unwrap();
        assert_eq!(
            paths,
            [
                ".amberite-installing",
                "eula.txt",
                "icon.png",
                "kubejs/a.js"
            ]
        );
    }

    /// The world may hold blocks a dropped script adds, and Repair installs the kept pack.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_failed_update_puts_back_what_the_new_pack_dropped_and_the_old_pack()
     {
        use crate::install::recovery;

        const SCRIPT: &str = "kubejs/blocks.js";
        let server = server().await;
        let state = &server.state;
        server
            .install("", &[("overrides/kubejs/blocks.js", b"one")])
            .await;
        #[cfg(unix)]
        let mods = {
            use std::os::unix::fs::PermissionsExt;
            let mods = server.dir.join("mods");
            std::fs::create_dir_all(&mods).unwrap();
            let shared = std::fs::Permissions::from_mode(0o770);
            std::fs::set_permissions(&mods, shared).unwrap();
            move || {
                std::fs::metadata(&mods).unwrap().permissions().mode() & 0o777
            }
        };
        let metadata = super::instance_metadata(state, ID).await.unwrap();
        let backup = recovery::prepare_instance_update_backup(
            "run",
            &metadata,
            Some(vec!["mods".to_owned()]),
            state,
        )
        .await
        .unwrap();
        server.install("", &[]).await;
        assert_eq!(server.read(SCRIPT), None);

        recovery::restore_instance_update(&backup, &metadata, state)
            .await
            .unwrap();

        assert_eq!(server.read(SCRIPT).as_deref(), Some("one"));
        #[cfg(unix)]
        assert_eq!(mods(), 0o770, "the server's programs write there");
        assert_eq!(server.placed().await, [SCRIPT], "the next pack drops it");
        std::fs::remove_file(server.dir.join(SCRIPT)).unwrap();
        repair_content(state, ID).await.unwrap();
        assert_eq!(server.read(SCRIPT).as_deref(), Some("one"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_addon_keeps_its_sides_while_it_is_off_and_runs_only_when_on_for_the_server()
     {
        let server = server().await;
        let state = &server.state;
        let jar = fabric_jar("*");
        server.install("", &[("overrides/mods/a.jar", &jar)]).await;
        let toggle =
            |on| toggle_disable_project(state, ID, "mods/a.jar", Some(on));
        let for_server = |on| {
            set_content_side(state, ID, "mods/a.jar", ContentSide::Server, on)
        };
        // Whether it is on, whether it is on for the server, and whether the server runs it.
        let addon = async || {
            let items = get_linked_modpack_content(state, ID, Freshness::Any)
                .await
                .unwrap();
            let sides = items[0].server.clone().unwrap();
            (
                items[0].enabled,
                !sides.disabled_server,
                server.dir.join("mods/a.jar").exists(),
            )
        };

        for_server(false).await.unwrap();
        assert_eq!(addon().await, (true, false, false));
        toggle(false).await.unwrap();
        assert_eq!(addon().await, (false, false, false));
        toggle(true).await.unwrap();
        assert_eq!(addon().await, (true, false, false));
        toggle(false).await.unwrap();
        for_server(true).await.unwrap();
        assert_eq!(addon().await, (false, true, false));
        toggle(true).await.unwrap();
        assert_eq!(addon().await, (true, true, true));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn another_version_of_an_addon_keeps_the_sides_it_is_on_for() {
        let server = server().await;
        let state = &server.state;
        let jar = fabric_jar("*");
        server.install("", &[("overrides/mods/a.jar", &jar)]).await;
        set_content_side(state, ID, "mods/a.jar", ContentSide::Server, false)
            .await
            .unwrap();

        let next = server.dir.join("next.jar");
        std::fs::write(&next, fabric_jar("server")).unwrap();
        let stored = state.content_store.store_file(&next).await.unwrap();
        let path = state
            .modrinth_content
            .add_downloaded_project_version_with_enabled(
                ID,
                DownloadedProjectVersion {
                    file_name: "a-2.jar".into(),
                    file: DownloadedFile::from_stored_file(stored, false),
                    project_type: ProjectType::Mod,
                    project_id: "a".into(),
                    version_id: "2".into(),
                },
                ContentSourceKind::Local,
                None,
                Some("mods/a.jar"),
            )
            .await
            .unwrap();

        let (_, sides) = content_rows::tracked_file(&state.pool, ID, &path)
            .await
            .unwrap()
            .unwrap();
        assert!(sides.enabled && sides.off_for_server());
        assert!(server.dir.join("mods/a-2.jar.disabled").exists());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_failed_install_rolls_back_over_a_turned_off_edit_the_pack_dropped()
     {
        let server = server().await;
        let state = &server.state;
        let jar = fabric_jar("*");
        server.install("", &[("overrides/mods/a.jar", &jar)]).await;
        toggle_disable_project(state, ID, "mods/a.jar", Some(false))
            .await
            .unwrap();
        std::fs::OpenOptions::new()
            .append(true)
            .open(server.dir.join("mods/a.jar.disabled"))
            .unwrap()
            .write_all(b"mine")
            .unwrap();
        server.install("", &[]).await;

        fail_an_install(&server).await;

        toggle_disable_project(state, ID, "mods/a.jar", Some(true))
            .await
            .unwrap();
        assert!(server.dir.join("mods/a.jar").exists());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_failed_install_rolls_back_over_a_turned_off_file_the_pack_updated()
     {
        let server = server().await;
        let state = &server.state;
        server
            .install("", &[("overrides/mods/a.jar", &fabric_jar("*"))])
            .await;
        toggle_disable_project(state, ID, "mods/a.jar", Some(false))
            .await
            .unwrap();
        server
            .install("", &[("overrides/mods/a.jar", &fabric_jar("server"))])
            .await;

        fail_an_install(&server).await;

        toggle_disable_project(state, ID, "mods/a.jar", Some(true))
            .await
            .unwrap();
        assert!(server.dir.join("mods/a.jar").exists());
    }
}

#[cfg(test)]
mod server_plan_tests {
    use std::io::Write;

    use super::*;

    #[test]
    fn a_server_takes_a_file_unless_the_first_that_knows_rules_it_out() {
        use SideSupport::{Optional, Unsupported};
        // The index decides when it says.
        assert!(!server_takes(
            Some(Unsupported),
            Some(Environment::ClientAndServer),
            false
        ));
        assert!(server_takes(
            Some(Optional),
            Some(Environment::ClientOnly),
            true
        ));
        // Then Modrinth, then the jar.
        assert!(!server_takes(None, Some(Environment::ClientOnly), false));
        assert!(server_takes(None, Some(Environment::ClientAndServer), true));
        assert!(!server_takes(None, None, true));
        // A Forge jar names no sides, and nothing else knows: taken.
        assert!(server_takes(None, None, false));
    }

    fn archive(
        index: &str,
        entries: &[(&str, &[u8])],
    ) -> zip::ZipArchive<Cursor<Vec<u8>>> {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default();
        writer.start_file("modrinth.index.json", options).unwrap();
        writer.write_all(index.as_bytes()).unwrap();
        for (name, bytes) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(bytes).unwrap();
        }
        zip::ZipArchive::new(writer.finish().unwrap()).unwrap()
    }

    #[test]
    fn only_minecraft_packs_of_format_1_are_read() {
        let read = |index: &str| read_server_index(&mut archive(index, &[]));
        assert!(read(r#"{"formatVersion":1,"game":"minecraft","versionId":"1","name":"P","files":[],"dependencies":{}}"#).is_ok());
        assert!(read(r#"{"formatVersion":2,"game":"minecraft","versionId":"1","name":"P","files":[],"dependencies":{}}"#).is_err());
        assert!(read("{").is_err());
    }

    #[test]
    fn two_spellings_of_one_file_refuse_the_pack_where_case_does_not_count() {
        let mut archive = archive(
            r#"{"formatVersion":1,"game":"minecraft","versionId":"1","name":"p","files":[],"dependencies":{}}"#,
            &[
                ("overrides/config/A.toml", b"x"),
                ("overrides/config/a.toml", b"x"),
            ],
        );
        let index = read_server_index(&mut archive).unwrap();
        let candidates = server_candidates(
            &index,
            &mut archive,
            ModLoader::Fabric,
            u64::MAX,
            Sha512::of(b""),
            ContentSourceKind::ImportedModpack,
        )
        .unwrap();
        assert!(matches!(
            server_split(
                candidates.clone(),
                &Known::new(),
                &ServerOn::default(),
                true
            ),
            Err(PackError::Collision(..))
        ));
        let both = server_split(
            candidates,
            &Known::new(),
            &ServerOn::default(),
            false,
        )
        .unwrap();
        assert_eq!(both.len(), 2);
        assert_eq!(both["config/a.toml"].size, Some(1));
    }

    /// A jar whose only metadata is `fabric.mod.json` with `environment`.
    fn fabric_jar(environment: &str) -> Vec<u8> {
        let mut jar = zip::ZipWriter::new(Cursor::new(Vec::new()));
        jar.start_file(
            "fabric.mod.json",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        write!(
            jar,
            r#"{{"id":"m","version":"1","environment":"{environment}"}}"#
        )
        .unwrap();
        jar.finish().unwrap().into_inner()
    }

    fn in_state(
        files: &BTreeMap<String, WantedFile>,
        state: FileState,
    ) -> Vec<&str> {
        let files = files.iter().filter(|(_, file)| file.state == state);
        files.map(|(path, _)| &**path).collect()
    }

    #[test]
    fn a_server_leaves_out_what_the_index_modrinth_or_the_jar_says_is_client_only()
     {
        let mut archive = archive(
            r#"{"formatVersion":1,"game":"minecraft","versionId":"1","name":"p",
            "dependencies":{"minecraft":"1.21.1","fabric-loader":"0.16.0"},
            "files":[
            {"path":"mods/client.jar","hashes":{"sha1":"c1"},"env":{"client":"required","server":"unsupported"},"downloads":["https://cdn.modrinth.com/data/P/versions/V/client.jar"],"fileSize":1},
            {"path":"mods/asked.jar","hashes":{"sha1":"a1"},"downloads":["https://cdn.modrinth.com/data/Q/versions/W/asked.jar"],"fileSize":1}]}"#,
            &[
                ("overrides/mods/menu.jar", &fabric_jar("client")),
                ("overrides/mods/both.jar", &fabric_jar("*")),
                ("overrides/mods/forge.jar", b"not a jar"),
                ("server-overrides/mods/menu.jar", &fabric_jar("client")),
                ("overrides/resourcepacks/look.zip", b"x"),
            ],
        );
        let index = read_server_index(&mut archive).unwrap();
        let candidates = server_candidates(
            &index,
            &mut archive,
            ModLoader::Fabric,
            u64::MAX,
            Sha512::of(b""),
            ContentSourceKind::ImportedModpack,
        )
        .unwrap();
        let known = Known::from([(
            "a1".to_owned(),
            KnownFile {
                project_id: "Q".into(),
                version_id: "W".into(),
                environment: Some(Environment::ClientOnly),
            },
        )]);
        let by_path = server_split(
            candidates.clone(),
            &known,
            &ServerOn {
                paths: HashSet::from(["mods/client.jar".to_owned()]),
                ..ServerOn::default()
            },
            false,
        )
        .unwrap();
        assert_eq!(
            in_state(&by_path, FileState::OnForServer),
            ["mods/client.jar"],
            "a client-only file someone turned on is the server's"
        );
        // An update names a new version's jar for it: the project it is a file of stays on.
        let by_project = server_split(
            candidates.clone(),
            &known,
            &ServerOn {
                paths: HashSet::from(["mods/client-0.9.jar".to_owned()]),
                projects: HashSet::from(["P".to_owned()]),
            },
            false,
        )
        .unwrap();
        assert_eq!(
            in_state(&by_project, FileState::OnForServer),
            ["mods/client.jar"]
        );
        let files =
            server_split(candidates, &known, &ServerOn::default(), false)
                .unwrap();
        assert_eq!(
            in_state(&files, FileState::AsTheyLeftIt),
            [
                "mods/both.jar",
                "mods/forge.jar",
                // `server-overrides/` is the server's, whatever the jar says.
                "mods/menu.jar",
                "resourcepacks/look.zip",
            ]
        );
        assert_eq!(
            in_state(&files, FileState::NotHere),
            ["mods/asked.jar", "mods/client.jar"]
        );
        let project = |path: &str| files[path].project.clone().unwrap();
        assert_eq!(project("mods/client.jar"), ("P".into(), "V".into()));
        assert_eq!(project("mods/asked.jar"), ("Q".into(), "W".into()));
    }

    #[test]
    fn cdn_urls_name_their_project_and_version() {
        assert_eq!(
            ids_from_cdn(
                "https://cdn.modrinth.com/data/AANobbMI/versions/u6dRKJwZ/sodium.jar"
            ),
            Some(("AANobbMI".into(), "u6dRKJwZ".into()))
        );
        assert_eq!(ids_from_cdn("https://github.com/a/b/releases/x.jar"), None);
        assert_eq!(
            ids_from_cdn("https://cdn.modrinth.com/data/AANobbMI/icon.png"),
            None
        );
    }
}
