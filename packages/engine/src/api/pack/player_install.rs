//! A player's instance installs a pack as a server does (`sandboxed_install`), with the files for
//! players: every file is downloaded first, and then all files and rows change together.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;

use zip::result::ZipError;

use super::install_from::{CreatePack, CreatePackDescription};
use super::install_mrpack::record_modpack_files;
use super::sandboxed_install::{
    PackFile, aside, change, hold_pack_file, instance_dir, instance_metadata,
};
use crate::Engine;
use crate::api::server_list::MODPACK_SERVER_PATHS;
use crate::install::new_worlds::NewWorlds;
use crate::install::ready::OWNER_KIND;
use crate::install::wanted::pack::{PLACED, read, wanted};
use crate::install::wanted::{FileState, Source, Wanted, WantedFile};
use crate::install::{
    InstallPhaseDetails, InstallPhaseId as Phase, InstallProgressReporter,
};
use crate::state::{
    GameOptionsPackSource as Options, PackGameOptions, PackOverrides,
    PackServers,
};
use crate::util::fetch::{DownloadMeta, DownloadReason};
use ::instances::apply::{Placed, placed_files, set_placed_file};
use ::instances::{InstanceMetadata, RecordError};

/// The largest list of servers or `options.txt` of a pack that settings sync gets.
const MAX_SYNCED: u64 = 16 * 1024 * 1024;

/// How a pack goes over a player's instance.
pub(crate) struct Over {
    pub reason: DownloadReason,
    /// The instance keeps its own list of servers.
    pub ignore_servers: bool,
    pub keep_icon: bool,
    /// The other pack the instance follows now.
    pub old: Option<CreatePack>,
    /// It follows this pack already: its files come back also where someone edited them.
    pub repair: bool,
}

/// Installs `pack`, then the game. Its new worlds are gathered in `worlds`, for the caller to move in.
pub(crate) async fn install_pack(
    state: &Engine,
    pack: CreatePack,
    over: Over,
    reporter: &InstallProgressReporter,
    worlds: &NewWorlds,
) -> crate::Result<()> {
    let CreatePack { file, description } = pack;
    let id = description.instance_id.as_str();
    let show = |phase, progress| {
        let details = InstallPhaseDetails::Modpack {
            project_id: description.project_id.clone(),
            version_id: description.version_id.clone(),
            title: description.override_title.clone(),
        };
        reporter.show(phase, progress, details);
    };
    show(Phase::ReadingPackManifest, None);
    let pack = hold_pack_file(state, id, &file).await?;
    if let Some(version_id) = &description.version_id {
        record_modpack_files(version_id, &file, &state.pool).await?;
    }

    let brings_icon = !over.keep_icon && description.icon.is_none();
    let contents = read(state, &pack, &description, brings_icon).await?;
    let overrides = synced(&pack, &contents.files, over.ignore_servers).await?;
    show(Phase::ResolvingPack, None);
    let version = contents.index.version_id.clone();
    let mut wanted = wanted(state, contents, &description, over.repair).await?;
    if over.ignore_servers {
        wanted
            .files
            .retain(|path, _| !MODPACK_SERVER_PATHS.contains(&&**path));
    }

    let metadata = instance_metadata(state, id).await?;
    let old = match over.old {
        Some(old) => {
            let file = hold_pack_file(state, id, &old.file).await?;
            adopt(state, &metadata, &file, &old.description).await?;
            Some(file.sha512)
        }
        None => None,
    };
    let meta = download_meta(&wanted, &description, over.reason);
    change(
        state,
        &metadata,
        Some(worlds),
        wanted,
        aside(&version),
        old,
        meta.as_ref(),
        &show,
    )
    .await?;
    // After an install that failed, a retry finds what it got. Its cancel lets go of that.
    state.content_store.release(OWNER_KIND, id).await?;

    state.after_pack_update(id, overrides).await?;
    let icon = instance_dir(state, &metadata).join("icon.png");
    if brings_icon && tokio::fs::try_exists(&icon).await? {
        crate::api::instance::edit_icon(state, id, Some(&icon)).await?;
    }
    state.games.install_for(id, reporter).await
}

fn download_meta(
    wanted: &Wanted,
    description: &CreatePackDescription,
    reason: DownloadReason,
) -> Option<DownloadMeta> {
    let versions = wanted.details.content_set_patch.as_ref()?;
    Some(DownloadMeta {
        reason,
        game_version: versions.game_version.clone()?,
        loader: versions.loader?.as_str().to_owned(),
        dependent_on: description.version_id.clone(),
    })
}

/// Writes down which files the pack `old` placed, when nobody did, as after an import from a launcher
/// that says which pack it is: those that are still as the pack has them.
async fn adopt(
    state: &Engine,
    metadata: &InstanceMetadata,
    old: &PackFile,
    description: &CreatePackDescription,
) -> crate::Result<()> {
    let id = metadata.instance.id.as_str();
    let placed = placed_files(&state.pool, id).await?;
    if placed.values().any(|placed| PLACED.contains(&placed.by)) {
        return Ok(());
    }
    let files = read(state, old, description, false).await?.files;
    let asked = files.keys().cloned().collect();
    let current = state.content_files.current(id, &asked).await?;
    let placed: Vec<_> = files
        .into_iter()
        .filter(|(path, file)| {
            current.file(path).is_some_and(|found| {
                found.sha1.eq_ignore_ascii_case(&file.sha1)
            })
        })
        .map(|(path, file)| {
            let placed = Placed {
                sha1: file.sha1,
                by: file.by,
                project_id: file.project.map(|(project, _)| project),
                on: file.state != FileState::Off,
            };
            (path, placed)
        })
        .collect();
    state
        .pool
        .with_transaction(async |tx| {
            for (path, placed) in &placed {
                set_placed_file(&mut *tx, id, path, Some(placed)).await?;
            }
            Ok::<_, RecordError>(())
        })
        .await?;
    Ok(())
}

/// The list of servers and the game settings of `pack`, for settings sync.
async fn synced(
    pack: &PackFile,
    files: &BTreeMap<String, WantedFile>,
    ignore_servers: bool,
) -> crate::Result<PackOverrides> {
    let entry = |path: &str| match &files.get(path)?.from {
        Source::Pack { entry, .. } => Some(entry.clone()),
        _ => None,
    };
    let servers = (!ignore_servers)
        .then(|| MODPACK_SERVER_PATHS.into_iter().find_map(entry));
    let keybindings = entry(Options::DEFAULT_KEYBINDINGS_PATH);
    let options = [
        ("options.txt", Options::ClientOverrides, Options::Overrides),
        (
            Options::YOSBR_OPTIONS_PATH,
            Options::ClientOverridesYosbr,
            Options::OverridesYosbr,
        ),
        (
            Options::DEFAULT_OPTIONS_PATH,
            Options::ClientOverridesDefaultOptions,
            Options::OverridesDefaultOptions,
        ),
    ]
    .into_iter()
    .find_map(|(path, client, both)| {
        let document = entry(path);
        let of_default = (path == Options::DEFAULT_OPTIONS_PATH)
            .then_some(keybindings.as_ref())
            .flatten();
        let is_client = document
            .iter()
            .chain(of_default)
            .map(|entry| entry.starts_with("client-"))
            .reduce(|one, other| one || other)?;
        Some((if is_client { client } else { both }, document))
    });
    let path = pack.path.clone();
    tokio::task::spawn_blocking(move || {
        let text = |entry: Option<String>| {
            entry.map(|entry| bytes_of(&path, &entry)).transpose()
        };
        Ok(PackOverrides {
            servers: match servers {
                Some(list) => PackServers::Pack(text(list)?),
                None => PackServers::Ignored,
            },
            game_options: match options {
                Some((source, document)) => Some(PackGameOptions {
                    source,
                    document: text(document)?,
                    keybindings: text(keybindings)?,
                }),
                None => None,
            },
        })
    })
    .await?
}

fn bytes_of(pack: &Path, entry: &str) -> crate::Result<Vec<u8>> {
    let mut pack = zip::ZipArchive::new(BufReader::new(File::open(pack)?))?;
    let entry = pack.by_name(entry)?;
    if entry.size() > MAX_SYNCED {
        return Err(ZipError::InvalidArchive(
            "its game settings are too large".into(),
        )
        .into());
    }
    let mut bytes = Vec::new();
    entry.take(MAX_SYNCED).read_to_end(&mut bytes)?;
    Ok(bytes)
}
