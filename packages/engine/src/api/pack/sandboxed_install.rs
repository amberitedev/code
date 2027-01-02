//! A server installs a pack its own way. It takes only the files that run on a server
//! (`server_split`), plans what that changes (`install::plan`), and places them through the folder
//! sandbox, after staging every download through its pack client, so a download that fails leaves
//! the server as it was. The pack is kept, so repair and a client-only file turned on can read it
//! again. It only adds to `server.properties` what the server has not set.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Cursor, ErrorKind, Read, Seek};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use futures::{StreamExt, TryStreamExt};
use rsfx::sql_sqlite::SqliteClient;

use super::install_from::{CreatePackFile, PackFormat};
use crate::Engine;
use crate::install::new_worlds::NewWorlds;
use crate::install::plan::{
    self, Current, FileChange, Plan, Source, Wanted, WantedFile, fold,
    turned_off,
};
use crate::install::{
    InstallPhaseDetails, InstallPhaseId, InstallProgressReporter,
};
use crate::modrinth::environment;
use crate::pack::install_from::{EnvType, PackFile, PackFileHash};
use crate::saved::Freshness;
use crate::util::disk_room::{self, LIMITS, NoRoom};
use crate::util::fetch::{PackHash, fetch_pack_file};
use crate::util::pack_hosts;
use ::instances::{
    ContentSourceKind, InstanceLink, InstanceMetadata, ModLoader,
    adapters::sqlite::content_rows::{
        self, ServerOn, SkippedFile, TrackedFile,
    },
    content::names_client_only,
    io,
    server_files::{self, PROPERTIES},
};
use copal_files::{
    Folder, PathError,
    archive::{self, ArchiveError},
};

rsfx::import!({ Environment, SideSupport } from "@amberite/contracts/modrinth");

/// Pack files a server downloads at once.
const SERVER_DOWNLOAD_CONCURRENCY: usize = 6;

/// The index is small; a pack claiming a larger one is refused.
const MAX_INDEX: u64 = 32 * 1024 * 1024;

/// The most of a pack's `server.properties` that is read.
const MAX_PROPERTIES: u64 = 1024 * 1024;
/// The settings a pack may add to `server.properties`: those of the game and its world. The others
/// decide who may join, who may run commands or what the server opens to the network, and each
/// version of Minecraft can bring more of those.
const PACK_SETTINGS: [&str; 37] = [
    "allow-flight",
    "allow-nether",
    "announce-player-achievements",
    "difficulty",
    "enable-command-block",
    "entity-broadcast-range-percentage",
    "force-gamemode",
    "gamemode",
    "generate-structures",
    "generator-settings",
    "hardcore",
    "initial-disabled-packs",
    "initial-enabled-packs",
    "level-name",
    "level-seed",
    "level-type",
    "max-build-height",
    "max-chained-neighbor-updates",
    "max-players",
    "max-tick-time",
    "max-world-size",
    "motd",
    "network-compression-threshold",
    "pause-when-empty-seconds",
    "player-idle-timeout",
    "pvp",
    "require-resource-pack",
    "resource-pack",
    "resource-pack-id",
    "resource-pack-prompt",
    "resource-pack-sha1",
    "simulation-distance",
    "spawn-animals",
    "spawn-monsters",
    "spawn-npcs",
    "spawn-protection",
    "view-distance",
];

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

/// What [`server_split`] makes of a pack's files.
#[derive(Debug, Default)]
struct Split {
    /// The files a server takes, by path.
    wanted: BTreeMap<String, WantedFile>,
    /// The client-only files it leaves out.
    skipped: Vec<SkippedFile>,
    /// The paths of `wanted` taken only because someone turned them on ([`ServerOn`]).
    turned_on: HashSet<String>,
}

/// A file of a pack, before it is known whether the server takes it.
#[derive(Debug, Clone)]
struct Candidate {
    path: String,
    wanted: WantedFile,
    /// The server side of the index's `env`; `server-overrides/` are the server's.
    env: Option<SideSupport>,
    /// For a jar of `overrides/`: its own metadata says it is client only.
    jar_client_only: bool,
    /// For an index file, its download URLs, which may name its Modrinth project and version.
    downloads: Vec<String>,
}

impl Candidate {
    /// Whether Modrinth is asked where the file runs: the index does not say, for a file it
    /// downloads or a jar of `overrides/`.
    fn ask_modrinth(&self) -> bool {
        self.env.is_none()
            && (matches!(self.wanted.source, Source::Download(_))
                || self.path.ends_with(".jar"))
    }
}

/// Every file of a pack, with what the index and, for jars of `overrides/`, their metadata say
/// about their sides. `loader` is the server's, whose jar metadata is read first. Every override
/// is inflated to hash it, all of them drawing on `room` (see `disk_room::room`): a pack whose
/// overrides do not fit on the disk could not be installed anyway.
fn server_candidates<R: Read + Seek>(
    index: &PackFormat,
    archive: &mut zip::ZipArchive<R>,
    loader: ModLoader,
    mut room: u64,
) -> Result<Vec<Candidate>, PackError> {
    let mut candidates = Vec::new();
    for (n, file) in index.files.iter().enumerate() {
        let sha1 = file.hashes.get(&PackFileHash::Sha1).ok_or_else(|| {
            PackError::NotAPack(format!("{} has no SHA-1", file.path))
        })?;
        candidates.push(Candidate {
            path: copal_files::clean(file.path.as_str())?,
            wanted: WantedFile {
                sha1: sha1.to_ascii_lowercase(),
                source: Source::Download(n),
                size: u64::from(file.file_size),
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
            downloads: file.downloads.clone(),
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
            let jar_client_only = env.is_none()
                && path.ends_with(".jar")
                && jar_names_client_only(archive, n, size, loader);
            candidates.push(Candidate {
                path: path.to_owned(),
                wanted: WantedFile {
                    sha1,
                    source: Source::Override(n),
                    size,
                    project: None,
                },
                env: env.clone(),
                jar_client_only,
                downloads: Vec::new(),
            });
        }
    }
    Ok(candidates)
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

/// The files a server takes, by path, and the ones it leaves out because they are client only,
/// by [`server_takes`]. `server-overrides/` wins over `overrides/`. A client-only file in
/// `server_on`, by path or Modrinth project, is taken anyway: someone turned it on for the server.
/// A download the server takes must come from an allowed host.
fn server_split(
    candidates: Vec<Candidate>,
    known: &Known,
    server_on: &ServerOn,
    case_insensitive: bool,
) -> Result<Split, PackError> {
    let mut wanted = BTreeMap::new();
    let mut skipped = Vec::new();
    let mut turned_on = HashSet::new();
    // Two spellings of one file are refused; the same spelling twice is an override.
    let mut spellings: HashMap<String, String> = HashMap::new();
    for candidate in candidates {
        let modrinth = candidate
            .ask_modrinth()
            .then(|| known.get(&candidate.wanted.sha1))
            .flatten();
        let (project_id, version_id) = modrinth
            .map(|file| (file.project_id.clone(), file.version_id.clone()))
            .or_else(|| candidate.wanted.project.clone())
            .unzip();
        let client_only = !server_takes(
            candidate.env.clone(),
            modrinth.and_then(|file| file.environment.clone()),
            candidate.jar_client_only,
        );
        let on = client_only
            && (server_on.paths.contains(&candidate.path)
                || project_id
                    .as_ref()
                    .is_some_and(|id| server_on.projects.contains(id)));
        let skip = |candidate: Candidate| SkippedFile {
            relative_path: candidate.path,
            sha1: candidate.wanted.sha1,
            size: candidate.wanted.size,
            project_id,
            version_id,
        };
        if client_only && !on {
            skipped.push(skip(candidate));
            continue;
        }
        let usable = matches!(candidate.wanted.source, Source::Override(_))
            || candidate.downloads.iter().any(|url| {
                reqwest::Url::parse(url)
                    .is_ok_and(|url| pack_hosts::allowed(&url, false))
            });
        // A file turned on by hand stays client only rather than fail the whole pack.
        if !usable && on {
            skipped.push(skip(candidate));
            continue;
        }
        if !usable {
            return Err(PackError::Host(candidate.path));
        }
        let path = candidate.path;
        match spellings.insert(fold(&path, case_insensitive), path.clone()) {
            Some(other) if other != path => {
                return Err(PackError::Collision(other, path));
            }
            _ => {
                if on {
                    turned_on.insert(path.clone());
                } else {
                    turned_on.remove(&path);
                }
                wanted.insert(path, candidate.wanted);
            }
        }
    }
    // A file the server takes from elsewhere in the pack is not left out.
    skipped.retain(|file| !wanted.contains_key(&file.relative_path));
    Ok(Split {
        wanted,
        skipped,
        turned_on,
    })
}

/// The most `plan` writes, refused before anything is written unless it fits in `room` (see
/// `disk_room::room`): one check for the whole install. A download is written twice, staged and then
/// placed, so it counts twice. Download sizes are the index's word, so for them this is an estimate;
/// each download is cut off once it no longer fits.
fn check_room(plan: &Plan, room: u64) -> Result<u64, PackError> {
    let total = plan
        .files
        .iter()
        .filter_map(FileChange::writes)
        .map(|file| match file.source {
            Source::Download(_) => file.size.saturating_mul(2),
            Source::Override(_) => file.size,
        })
        .fold(0u64, u64::saturating_add);
    NoRoom::check("the pack", total, room)?;
    Ok(total)
}

/// The `.mrpack` a server instance follows.
pub(crate) fn kept_pack(state: &Engine, instance_id: &str) -> PathBuf {
    state
        .directories
        .config_dir
        .join("packs")
        .join(format!("{instance_id}.mrpack"))
}

fn pack_staging(state: &Engine, instance_id: &str) -> PathBuf {
    state
        .directories
        .config_dir
        .join("pack-staging")
        .join(instance_id)
}

/// Delete the pack a removed server followed and what its last install staged.
pub(crate) async fn forget_server_pack(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<()> {
    for result in [
        tokio::fs::remove_file(kept_pack(state, instance_id)).await,
        tokio::fs::remove_dir_all(pack_staging(state, instance_id)).await,
    ] {
        match result {
            Err(error) if error.kind() != ErrorKind::NotFound => {
                return Err(error.into());
            }
            _ => {}
        }
    }
    Ok(())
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

/// A server's pack install, once the instance has the pack's information: keep the pack
/// in `file`, install it over the server's files, then install the game. Its new worlds are gathered
/// in `worlds`, for the caller to move in.
pub(super) async fn install_pack(
    state: &Engine,
    instance_id: String,
    file: &CreatePackFile,
    reporter: &InstallProgressReporter,
    details: InstallPhaseDetails,
    worlds: &NewWorlds,
) -> crate::Result<String> {
    keep_pack(file, &kept_pack(state, &instance_id)).await?;
    reporter
        .update(InstallPhaseId::DownloadingContent, None, details)
        .await?;
    install_kept_pack(
        state,
        &instance_metadata(state, &instance_id).await?,
        worlds,
        false,
    )
    .await?;
    state.games.install_for(&instance_id, reporter).await?;
    Ok(instance_id)
}

async fn keep_pack(file: &CreatePackFile, kept: &Path) -> crate::Result<()> {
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
    // An install gathers its new worlds in the same folder, and may change which pack this is.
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
        state
            .instance_locks
            .content(instance_id, async {
                let worlds = NewWorlds::of(state, instance_id).await?;
                install_kept_pack(state, &metadata, &worlds, true).await?;
                worlds.move_in(state).await
            })
            .await
    })
    .await
}

async fn install_kept_pack(
    state: &Engine,
    metadata: &InstanceMetadata,
    worlds: &NewWorlds,
    repair: bool,
) -> crate::Result<()> {
    let id = metadata.instance.id.as_str();
    let set_id = metadata.applied_content_set.id.as_str();
    let folder = open_folder(&instance_dir(state, metadata)).await?;
    let server_on = content_rows::server_overrides(&state.pool, id).await?;
    let (
        index,
        Split {
            wanted: files,
            skipped,
            turned_on,
        },
    ) = read_kept_pack(state, metadata, &folder, &server_on).await?;
    let plan =
        plan_files(state, metadata, &folder, worlds, files, repair).await?;
    // What is replaced is still counted, so an update asks for a little more than it needs.
    check_room(&plan, disk_room::room(&instance_dir(state, metadata))?)?;
    let staging = pack_staging(state, id);
    let result = async {
        let staged = stage_downloads(state, &staging, &index, &plan).await?;
        apply(state, metadata, &folder, worlds, plan, &staged).await?;
        content_rows::set_server_overrides(&state.pool, id, &turned_on).await?;
        let by = pack_kind(&metadata.link);
        content_rows::set_skipped_files(&state.pool, id, set_id, by, &skipped)
            .await?;
        Ok(())
    }
    .await;
    let _ = tokio::fs::remove_dir_all(&staging).await;
    result
}

/// What gives the server the `files` of its pack.
async fn plan_files(
    state: &Engine,
    metadata: &InstanceMetadata,
    folder: &Arc<Folder>,
    worlds: &NewWorlds,
    files: BTreeMap<String, WantedFile>,
    repair: bool,
) -> crate::Result<Plan> {
    let rows: Vec<TrackedFile> =
        content_rows::tracked_files(&state.pool, &metadata.instance.id)
            .await?
            .into_iter()
            .map(|(row, _)| row)
            .collect();
    let wanted = Wanted {
        files,
        by: pack_kind(&metadata.link),
        shared: matches!(metadata.link, InstanceLink::SharedInstance { .. }),
        repair,
    };
    let (folder, worlds) = (Arc::clone(folder), worlds.clone());
    Ok(tokio::task::spawn_blocking(move || {
        worlds.brings(wanted.files.keys().map(String::as_str));
        let current = Current::read(&folder, rows, &wanted)?;
        let mut plan = plan::plan(&current, &wanted);
        plan.files.retain(|change| !worlds.keeps(change.path()));
        std::io::Result::Ok(plan)
    })
    .await??)
}

/// Deletes the files of the pack a server had, when it gets none in its place. One its owner edited
/// stays, as theirs.
pub(crate) async fn remove_server_pack(
    state: &Engine,
    metadata: &InstanceMetadata,
    worlds: &NewWorlds,
) -> crate::Result<()> {
    let id = metadata.instance.id.as_str();
    let folder = open_folder(&instance_dir(state, metadata)).await?;
    let plan =
        plan_files(state, metadata, &folder, worlds, BTreeMap::new(), false)
            .await?;
    apply(state, metadata, &folder, worlds, plan, &HashMap::new()).await?;
    content_rows::set_skipped_files(
        &state.pool,
        id,
        &metadata.applied_content_set.id,
        pack_kind(&metadata.link),
        &[],
    )
    .await?;
    Ok(())
}

/// The SHA-1 of every file the server takes from the pack it follows, by path, or `None` when that
/// pack is gone.
pub(crate) async fn server_pack_files(
    state: &Engine,
    metadata: &InstanceMetadata,
) -> crate::Result<Option<HashMap<String, String>>> {
    let id = &metadata.instance.id;
    if !kept_pack(state, id).exists() {
        return Ok(None);
    }
    let folder = open_folder(&instance_dir(state, metadata)).await?;
    let server_on = content_rows::server_overrides(&state.pool, id).await?;
    let (_, split) =
        read_kept_pack(state, metadata, &folder, &server_on).await?;
    let files = split.wanted.into_iter();
    Ok(Some(files.map(|(path, file)| (path, file.sha1)).collect()))
}

/// The pack the server follows, read again: its index and what the server takes, with
/// `server_on` turned on. Files the index gives no sides for are looked up on Modrinth by hash;
/// when Modrinth cannot be reached they are taken, as a server is safer with them.
async fn read_kept_pack(
    state: &Engine,
    metadata: &InstanceMetadata,
    folder: &Folder,
    server_on: &ServerOn,
) -> crate::Result<(PackFormat, Split)> {
    let path = kept_pack(state, &metadata.instance.id);
    if !path.exists() {
        return Err(::instances::ContentProblem::NoPack.into());
    }
    let room = disk_room::room(&instance_dir(state, metadata))?;
    let loader = metadata.applied_content_set.loader;
    let (index, candidates) = tokio::task::spawn_blocking(move || {
        let mut archive = zip::ZipArchive::new(std::fs::File::open(&path)?)
            .map_err(|error| PackError::from(ArchiveError::from(error)))?;
        let index = read_server_index(&mut archive)?;
        let candidates = server_candidates(&index, &mut archive, loader, room)?;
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
    let split = server_split(
        candidates,
        &known,
        server_on,
        folder.case_insensitive()?,
    )?;
    Ok((index, split))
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

/// Download every file the plan places from the index, checked, into `staging`. Returns where
/// each landed, by index file.
async fn stage_downloads(
    state: &Engine,
    staging: &Path,
    index: &PackFormat,
    plan: &Plan,
) -> crate::Result<HashMap<usize, PathBuf>> {
    let _ = tokio::fs::remove_dir_all(staging).await;
    tokio::fs::create_dir_all(staging).await?;
    let needed: Vec<usize> = plan
        .files
        .iter()
        .filter_map(FileChange::writes)
        .filter_map(|file| match file.source {
            Source::Download(n) => Some(n),
            Source::Override(_) => None,
        })
        .collect();
    futures::stream::iter(needed)
        .map(|n| async move {
            let path = staging.join(n.to_string());
            fetch_index_file(state, &index.files[n], &path).await?;
            Ok::<_, crate::Error>((n, path))
        })
        .buffer_unordered(SERVER_DOWNLOAD_CONCURRENCY)
        .try_collect()
        .await
}

/// Download one file of a pack index from the first allowed URL that works. The room is read when
/// the download starts, so downloads that run at once each count what the others have not
/// written yet; the whole install was checked against the disk before any of them started.
async fn fetch_index_file(
    state: &Engine,
    file: &PackFile,
    path: &Path,
) -> crate::Result<()> {
    let client = &state.pack_client;
    let hash = match (
        file.hashes.get(&PackFileHash::Sha512),
        file.hashes.get(&PackFileHash::Sha1),
    ) {
        (Some(sha512), _) => PackHash::Sha512(sha512),
        (None, Some(sha1)) => PackHash::Sha1(sha1),
        (None, None) => {
            return Err(PackError::NotAPack(format!(
                "{} has no SHA-1",
                file.path
            ))
            .into());
        }
    };
    let room = disk_room::room(path.parent().unwrap_or(path))?;
    let mut last = None;
    for url in &file.downloads {
        match fetch_pack_file(client, url, path, hash, room).await {
            Ok(()) => return Ok(()),
            Err(error) => last = Some(error),
        }
    }
    Err(last.unwrap_or_else(|| {
        crate::ErrorKind::InputError(format!(
            "{} has no allowed download",
            file.path
        ))
        .into()
    }))
}

/// Carry out a plan, recording every file as it is placed. The downloads took a while, so a file
/// the plan removes is looked at again right before that: one edited meanwhile is the owner's.
async fn apply(
    state: &Engine,
    metadata: &InstanceMetadata,
    folder: &Arc<Folder>,
    worlds: &NewWorlds,
    plan: Plan,
    staged: &HashMap<usize, PathBuf>,
) -> crate::Result<()> {
    let (pool, id) = (&state.pool, metadata.instance.id.as_str());
    let set_id = metadata.applied_content_set.id.as_str();
    let archive_path = kept_pack(state, id);
    let Plan { files, mut rows } = plan;
    for change in files {
        let recorded = match change {
            FileChange::Add { path, file } => {
                match worlds.target(&path)? {
                    Some(target) if !folder.exists(&target) => {
                        place(folder, &archive_path, &target, &file, staged)
                            .await?;
                    }
                    _ => {}
                }
                path
            }
            FileChange::Write { path, file, off } => {
                let target = if off { turned_off(&path) } else { path.clone() };
                place(folder, &archive_path, &target, &file, staged).await?;
                path
            }
            FileChange::FillProperties { entry } => {
                fill_properties(folder, &archive_path, entry).await?;
                PROPERTIES.to_owned()
            }
            FileChange::Remove(row) => {
                let path = &row.relative_path;
                // Someone may have made a world around it, or turned it on or off.
                let is_servers = server_files::is_server_owned(
                    path,
                    &server_files::level_name(folder),
                ) || worlds.world_of(path).is_some();
                for path in [path.clone(), turned_off(path)] {
                    if is_servers {
                        break;
                    }
                    let Some((sha1, size)) = on_disk_now(folder, &path).await?
                    else {
                        continue;
                    };
                    if sha1 == row.sha1 {
                        let folder = Arc::clone(folder);
                        tokio::task::spawn_blocking(move || {
                            folder.remove(&path)
                        })
                        .await??;
                    } else {
                        let theirs = plan::theirs(&row, sha1, size);
                        rows.insert(row.relative_path.clone(), Some(theirs));
                    }
                    break;
                }
                row.relative_path
            }
        };
        if let Some(row) = rows.remove(&recorded) {
            record(pool, id, set_id, &recorded, row).await?;
        }
    }
    for (path, row) in rows {
        record(pool, id, set_id, &path, row).await?;
    }
    Ok(())
}

async fn record(
    pool: &SqliteClient,
    id: &str,
    set_id: &str,
    path: &str,
    row: Option<TrackedFile>,
) -> crate::Result<()> {
    match row {
        Some(row) => {
            content_rows::upsert_tracked_file(pool, id, set_id, &row).await?;
        }
        None => content_rows::remove_tracked_file(pool, id, path).await?,
    }
    Ok(())
}

/// The SHA-1 and size of the file at `path` as it is now.
async fn on_disk_now(
    folder: &Arc<Folder>,
    path: &str,
) -> crate::Result<Option<(String, u64)>> {
    let folder = Arc::clone(folder);
    let path = path.to_owned();
    Ok(tokio::task::spawn_blocking(move || -> std::io::Result<_> {
        let Some(sha1) = folder.sha1(&path)? else {
            return Ok(None);
        };
        Ok(Some((sha1, folder.metadata(&path)?.len())))
    })
    .await??)
}

/// Adds to the server's `server.properties` the [`PACK_SETTINGS`] of the pack's that it does not
/// have. The files are bytes: an old one can be in Latin-1. Java reads more spellings of a key than
/// `key=value`, such as escapes, so only a plain key is taken: another could be one the server has.
async fn fill_properties(
    folder: &Arc<Folder>,
    archive_path: &Path,
    entry: usize,
) -> crate::Result<()> {
    let folder = Arc::clone(folder);
    let archive_path = archive_path.to_owned();
    tokio::task::spawn_blocking(move || -> crate::Result<()> {
        let mut theirs = Vec::new();
        zip::ZipArchive::new(std::fs::File::open(archive_path)?)?
            .by_index(entry)?
            .take(MAX_PROPERTIES)
            .read_to_end(&mut theirs)?;
        let mut ours = Vec::new();
        if let Some(mut file) = folder.open_file(PROPERTIES)? {
            file.read_to_end(&mut ours)?;
        }
        let key = |line: &[u8]| {
            server_files::property_key(&String::from_utf8_lossy(line))
                .map(str::to_owned)
        };
        let ends_line = |byte: &u8| b"\r\n".contains(byte);
        let set: HashSet<String> =
            ours.split(ends_line).filter_map(key).collect();
        let mut goes_on = false;
        let mut left_out = Vec::new();
        // The world a server has would look lost, and the Core backs up the world at a clean path.
        let has_world = folder.exists(&server_files::level_name(&folder));
        let names_new_world = |line: &[u8]| {
            let line = String::from_utf8_lossy(line);
            let name =
                line.split_once(['=', ':']).map_or("", |(_, v)| v.trim());
            !has_world && copal_files::clean(name).is_ok()
        };
        let missing: Vec<&[u8]> = theirs
            .split(ends_line)
            .filter(|line| !line.is_empty())
            // One ending in a lone backslash takes in the next; a pair of them is a backslash.
            .filter(|line| {
                let slashes =
                    line.iter().rev().take_while(|byte| **byte == b'\\');
                let is_rest = goes_on;
                goes_on = slashes.count() % 2 == 1;
                !is_rest && !goes_on
            })
            .filter(|line| {
                let Some(key) = key(line).filter(|key| !set.contains(key))
                else {
                    return false;
                };
                let is_allowed = PACK_SETTINGS.contains(&&*key)
                    && (key != "level-name" || names_new_world(line));
                if !is_allowed {
                    left_out.push(key);
                }
                is_allowed
            })
            .collect();
        if !left_out.is_empty() {
            tracing::warn!(
                "Left out settings of a pack's server.properties: {left_out:?}"
            );
        }
        if missing.is_empty() {
            return Ok(());
        }
        if !ours.is_empty() && !ours.ends_with(b"\n") {
            ours.push(b'\n');
        }
        for line in missing {
            ours.extend_from_slice(line);
            ours.push(b'\n');
        }
        folder.write(PROPERTIES, &mut ours.as_slice())?;
        Ok(())
    })
    .await?
}

/// Write one file the pack wants at `path`: a staged download, or an entry of the pack's own
/// archive. An entry that inflates past the size it was planned with is refused before it
/// replaces anything, so the budget checked before the install holds.
async fn place(
    folder: &Arc<Folder>,
    archive_path: &Path,
    path: &str,
    wanted: &WantedFile,
    staged: &HashMap<usize, PathBuf>,
) -> crate::Result<()> {
    let folder = Arc::clone(folder);
    let path = path.to_owned();
    let size = wanted.size;
    let source = match &wanted.source {
        Source::Download(n) => {
            Err(staged.get(n).cloned().ok_or_else(|| {
                crate::ErrorKind::InputError(format!(
                    "{path} was not downloaded"
                ))
            })?)
        }
        Source::Override(entry) => Ok(*entry),
    };
    let archive_path = archive_path.to_owned();
    tokio::task::spawn_blocking(move || -> crate::Result<()> {
        match source {
            Err(staged) => {
                folder.write(&path, &mut std::fs::File::open(staged)?)?;
            }
            Ok(entry) => {
                let mut archive =
                    zip::ZipArchive::new(std::fs::File::open(archive_path)?)?;
                let entry = archive.by_index(entry)?;
                folder.write(
                    &path,
                    &mut archive::AtMost {
                        inner: entry,
                        left: size,
                    },
                )?;
            }
        }
        Ok(())
    })
    .await?
}

/// Place a client-only file of the pack the server follows, which someone turned on for the
/// server: the pack is read again with it on, its download staged first, and it must fit on the
/// disk. Returns the SHA-1 and size of what was placed.
pub(crate) async fn place_turned_on(
    state: &Engine,
    metadata: &InstanceMetadata,
    folder: &Arc<Folder>,
    path: &str,
) -> crate::Result<(String, u64)> {
    let id = metadata.instance.id.as_str();
    let mut server_on = content_rows::server_overrides(&state.pool, id).await?;
    server_on.paths.insert(path.to_owned());
    let (index, split) =
        read_kept_pack(state, metadata, folder, &server_on).await?;
    let want = split.wanted.get(path).cloned().ok_or_else(|| {
        crate::ErrorKind::InputError(format!(
            "The pack cannot place {path} on a server: it is not on a host packs may download from."
        ))
    })?;
    NoRoom::check(
        path,
        want.size,
        disk_room::room(&instance_dir(state, metadata))?,
    )
    .map_err(PackError::from)?;
    let staging = pack_staging(state, id);
    let result = async {
        let mut staged = HashMap::new();
        if let Source::Download(n) = want.source {
            tokio::fs::create_dir_all(&staging).await?;
            let target = staging.join(n.to_string());
            fetch_index_file(state, &index.files[n], &target).await?;
            staged.insert(n, target);
        }
        place(folder, &kept_pack(state, id), path, &want, &staged).await
    }
    .await;
    let _ = tokio::fs::remove_dir_all(&staging).await;
    result.map(|()| (want.sha1, want.size))
}

/// What a pack install does to a server's folder. Installs and updates both read the pack the
/// server keeps and run through `repair_content`, which needs no network for these packs: their
/// downloads are client only or already on disk.
#[cfg(test)]
mod server_pack_tests {
    use std::io::Write;
    use std::path::PathBuf;
    use std::sync::Arc;

    use shared::Side;

    use crate::Engine;
    use crate::api::instance::{
        ContentSide, get_linked_modpack_content, repair_content,
        set_content_side, toggle_disable_project,
    };
    use crate::install::new_worlds::NewWorlds;
    use crate::modrinth_content::DownloadedProjectVersion;
    use crate::saved::Freshness;
    use crate::state::tests::{add_server, config};
    use crate::util::fetch::DownloadedFile;
    use ::instances::{
        ContentSourceKind, EditInstance, InstanceLink, ProjectType,
        adapters::sqlite::content_rows,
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
            self.follow(files, entries);
            repair_content(&self.state, ID).await.unwrap();
        }

        /// As [`Self::install`], the way a pack is installed or updated and not repaired.
        async fn update(&self, files: &str, entries: &[(&str, &[u8])]) {
            self.follow(files, entries);
            let metadata =
                super::instance_metadata(&self.state, ID).await.unwrap();
            let worlds = NewWorlds::of(&self.state, ID).await.unwrap();
            super::install_kept_pack(&self.state, &metadata, &worlds, false)
                .await
                .unwrap();
            worlds.move_in(&self.state).await.unwrap();
        }

        fn follow(&self, files: &str, entries: &[(&str, &[u8])]) {
            let kept = self
                .state
                .directories
                .config_dir
                .join("packs")
                .join(format!("{ID}.mrpack"));
            std::fs::create_dir_all(kept.parent().unwrap()).unwrap();
            std::fs::write(kept, pack(files, entries)).unwrap();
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
            let mut rows: Vec<_> =
                content_rows::get_instance_files(ID, &self.state.pool)
                    .await
                    .unwrap()
                    .into_iter()
                    .map(|file| (file.relative_path, file.missing))
                    .collect();
            rows.sort();
            rows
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
        let dropped = content_rows::tracked_file(
            &server.state.pool,
            ID,
            "config/dropped.toml",
        )
        .await
        .unwrap()
        .unwrap()
        .0;
        assert!(
            !dropped.by_pack(),
            "an edit the pack dropped is the owner's"
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_pack_installed_again_leaves_an_edited_file_and_a_repair_puts_it_back()
     {
        let server = server().await;
        let one = [("overrides/config/a.toml", b"one" as &[u8])];
        server.update("", &one).await;
        server.write("config/a.toml", "mine");

        server.update("", &one).await;
        assert_eq!(server.read("config/a.toml").as_deref(), Some("mine"));
        // It is still the pack's: a version of the pack that changes it brings it.
        server
            .update("", &[("overrides/config/a.toml", b"two")])
            .await;
        assert_eq!(server.read("config/a.toml").as_deref(), Some("two"));

        server.write("config/a.toml", "mine");
        repair_content(&server.state, ID).await.unwrap();
        assert_eq!(server.read("config/a.toml").as_deref(), Some("two"));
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
        use crate::api::pack::install_from::CreatePackFile;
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
        assert_eq!(paths, ["icon.png", "eula.txt", "kubejs/a.js"]);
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
        let row = content_rows::tracked_file(&state.pool, ID, SCRIPT).await;
        assert!(row.unwrap().unwrap().0.by_pack(), "the next pack drops it");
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
        .unwrap()
        .wanted;
        assert_eq!(both.len(), 2);
        assert_eq!(both["config/a.toml"].size, 1);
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
        assert!(
            by_path.wanted.contains_key("mods/client.jar"),
            "a client-only file someone turned on is the server's"
        );
        assert_eq!(
            by_path.turned_on,
            HashSet::from(["mods/client.jar".to_owned()])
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
        assert!(by_project.turned_on.contains("mods/client.jar"));
        let Split {
            wanted,
            skipped,
            turned_on,
        } = server_split(candidates, &known, &ServerOn::default(), false)
            .unwrap();
        assert!(turned_on.is_empty());
        assert_eq!(
            wanted.keys().collect::<Vec<_>>(),
            [
                "mods/both.jar",
                "mods/forge.jar",
                // `server-overrides/` is the server's, whatever the jar says.
                "mods/menu.jar",
                "resourcepacks/look.zip",
            ]
        );
        let skipped: Vec<_> = skipped
            .iter()
            .map(|file| {
                (
                    file.relative_path.as_str(),
                    file.project_id.as_deref(),
                    file.version_id.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            skipped,
            [
                ("mods/client.jar", Some("P"), Some("V")),
                ("mods/asked.jar", Some("Q"), Some("W")),
            ]
        );
    }

    #[test]
    fn the_whole_install_must_fit_on_the_disk() {
        let add = |size, source| FileChange::Add {
            path: "mods/m.jar".into(),
            file: WantedFile {
                sha1: "m1".into(),
                source,
                size,
                project: None,
            },
        };
        let plan = Plan {
            files: vec![
                add(10, Source::Override(0)),
                add(10, Source::Download(0)),
            ],
            ..Plan::default()
        };
        // The download is staged before it is placed.
        assert_eq!(check_room(&plan, 30).unwrap(), 30);
        // Each file fits on its own; together they do not.
        assert!(matches!(check_room(&plan, 29), Err(PackError::NoRoom(_))));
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
