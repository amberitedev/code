//! A player's instance installs a pack as a server does (`sandboxed_install`), with the files for
//! players: every file is downloaded first, and then all files and rows change together.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;

use copal_library::Sha512;
use zip::result::ZipError;

use super::install_from::{CreatePack, CreatePackDescription};
use super::install_mrpack::record_modpack_files;
use super::sandboxed_install::{
    PackFile, Show, aside, change, hold_pack_file, instance_dir,
    instance_metadata,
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
    let id = pack.description.instance_id.clone();
    place(state, pack, over, reporter, worlds).await?;
    state.games.install_for(&id, reporter).await
}

/// Gives the instance everything of `pack` but its new worlds and the game.
async fn place(
    state: &Engine,
    pack: CreatePack,
    over: Over,
    reporter: &InstallProgressReporter,
    worlds: &NewWorlds,
) -> crate::Result<()> {
    let id = pack.description.instance_id.clone();
    let details = InstallPhaseDetails::Modpack {
        project_id: pack.description.project_id.clone(),
        version_id: pack.description.version_id.clone(),
        title: pack.description.override_title.clone(),
    };
    let show = |phase, progress| {
        reporter.show(phase, progress, details.clone());
    };
    let metadata = instance_metadata(state, &id).await?;
    let pack = read_pack(state, &metadata, pack, over, &show).await?;
    change(
        state,
        &metadata,
        Some(worlds),
        pack.wanted,
        aside(&pack.version),
        pack.before,
        pack.meta.as_ref(),
        &show,
    )
    .await?;
    // After an install that failed, a retry finds what it got. Its cancel lets go of that.
    state.content_store.release(OWNER_KIND, &id).await?;
    pack.settings.settle(state, &metadata).await
}

/// A pack on its way to a player's instance. The library holds it for the instance.
pub(crate) struct PlayerPack {
    pub wanted: Wanted,
    /// The version its index names.
    pub version: String,
    /// The pack whose files are there now.
    pub before: Option<Sha512>,
    pub meta: Option<DownloadMeta>,
    pub settings: PackSettings,
}

/// What an instance takes from a pack once the pack's files are there.
pub(crate) struct PackSettings {
    overrides: PackOverrides,
    brings_icon: bool,
}

impl PackSettings {
    /// A server has no list of servers and no options to take.
    pub(crate) fn of_server(brings_icon: bool) -> Self {
        Self {
            overrides: PackOverrides {
                servers: PackServers::Ignored,
                game_options: None,
            },
            brings_icon,
        }
    }

    pub(crate) async fn settle(
        self,
        state: &Engine,
        metadata: &InstanceMetadata,
    ) -> crate::Result<()> {
        let id = &metadata.instance.id;
        state.after_pack_update(id, self.overrides).await?;
        let icon = instance_dir(state, metadata).join("icon.png");
        if self.brings_icon && tokio::fs::try_exists(&icon).await? {
            crate::api::instance::edit_icon(state, id, Some(&icon)).await?;
        }
        Ok(())
    }
}

/// Reads what `pack` has for the instance. Changes none of its files.
pub(crate) async fn read_pack(
    state: &Engine,
    metadata: &InstanceMetadata,
    pack: CreatePack,
    over: Over,
    show: Show<'_>,
) -> crate::Result<PlayerPack> {
    let CreatePack { file, description } = pack;
    let id = metadata.instance.id.as_str();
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
    let before = match over.old {
        Some(old) => Some(old_pack(state, metadata, &old).await?),
        None => None,
    };
    let meta = download_meta(&wanted, &description, over.reason);
    Ok(PlayerPack {
        wanted,
        version,
        before,
        meta,
        settings: PackSettings {
            overrides,
            brings_icon,
        },
    })
}

/// Holds the pack whose files the instance has, and makes sure that these are written down.
pub(crate) async fn old_pack(
    state: &Engine,
    metadata: &InstanceMetadata,
    old: &CreatePack,
) -> crate::Result<Sha512> {
    let id = metadata.instance.id.as_str();
    let file = hold_pack_file(state, id, &old.file).await?;
    adopt(state, metadata, &file, &old.description).await?;
    Ok(file.sha512)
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

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::path::PathBuf;
    use std::sync::Arc;

    use super::*;
    use crate::api::pack::install_from::CreatePackFile;
    use crate::api::pack::sandboxed_install::REPLACED_FILES;
    use crate::state::tests::{add_instance, engine};

    type Entries<'a> = &'a [(&'a str, &'a str)];

    const ID: &str = "local:a";

    struct Player {
        _tmp: tempfile::TempDir,
        state: Arc<Engine>,
        dir: PathBuf,
    }

    /// The pack with these entries, for the instance `id`.
    fn pack(id: &str, entries: Entries) -> CreatePack {
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default();
        let index = r#"{"formatVersion":1,"game":"minecraft","versionId":"1","name":"Pack","files":[],"dependencies":{"minecraft":"1.21.1"}}"#;
        for (path, text) in
            [("modrinth.index.json", index)].iter().chain(entries)
        {
            zip.start_file(*path, options).unwrap();
            zip.write_all(text.as_bytes()).unwrap();
        }
        CreatePack {
            file: CreatePackFile::Bytes(
                zip.finish().unwrap().into_inner().into(),
            ),
            description: CreatePackDescription {
                icon: None,
                override_title: None,
                project_id: None,
                version_id: None,
                instance_id: id.to_owned(),
                source_filename: Some("a.mrpack".to_owned()),
            },
        }
    }

    async fn player() -> Player {
        crate::install_crypto_provider();
        let tmp = tempfile::tempdir().unwrap();
        let state = engine(tmp.path().join("app")).await;
        add_instance(&state, ID, "a").await;
        let dir = state.directories.instances_dir().join("a");
        std::fs::create_dir_all(&dir).unwrap();
        Player {
            _tmp: tmp,
            state,
            dir,
        }
    }

    impl Player {
        async fn install(&self, new: Entries<'_>, old: Option<Entries<'_>>) {
            self.install_in(ID, new, old, false).await;
        }

        async fn install_in(
            &self,
            id: &str,
            new: Entries<'_>,
            old: Option<Entries<'_>>,
            repair: bool,
        ) {
            let over = Over {
                reason: DownloadReason::Modpack,
                ignore_servers: false,
                keep_icon: true,
                old: old.map(|old| pack(id, old)),
                repair,
            };
            let progress = self.state.workflows.runs.progress(id);
            let reporter = InstallProgressReporter::run(progress);
            let worlds = NewWorlds::of(&self.state, id).await.unwrap();
            place(&self.state, pack(id, new), over, &reporter, &worlds)
                .await
                .unwrap();
            worlds.move_in(&self.state).await.unwrap();
        }

        fn read(&self, path: &str) -> Option<String> {
            std::fs::read_to_string(self.dir.join(path)).ok()
        }

        fn write(&self, path: &str, text: &str) {
            let path = self.dir.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
    }

    const ONE: Entries = &[
        ("overrides/config/a.toml", "x = 1\ny = 1\n"),
        ("overrides/kubejs/dropped.js", "one"),
        ("overrides/kubejs/edited.js", "one"),
        ("overrides/mods/a.jar", "one"),
        ("overrides/mods/off.jar", "one"),
        ("overrides/options.txt", "fov:1"),
    ];

    const TWO: Entries = &[
        ("overrides/config/a.toml", "x = 1\ny = 2\n"),
        ("overrides/mods/a.jar", "two"),
        ("overrides/mods/off.jar", "two"),
        ("overrides/options.txt", "fov:2"),
        ("overrides/saves/New/level.dat", "made"),
    ];

    #[tokio::test(flavor = "multi_thread")]
    async fn an_update_replaces_what_the_old_pack_placed_and_leaves_the_players()
     {
        let player = player().await;
        player.install(ONE, None).await;
        assert_eq!(player.read("options.txt").as_deref(), Some("fov:1"));
        player.write("config/a.toml", "x = 5\ny = 1\n");
        player.write("kubejs/edited.js", "mine");
        player.write("mods/mine.jar", "mine");
        player.write("options.txt", "fov:mine");
        let off = player.dir.join("mods/off.jar");
        std::fs::rename(&off, off.with_extension("jar.disabled")).unwrap();

        player.install(TWO, Some(ONE)).await;

        for (path, text) in [
            ("config/a.toml", Some("x = 5\ny = 2\n")),
            ("kubejs/dropped.js", None),
            ("kubejs/edited.js", Some("mine")),
            ("mods/a.jar", Some("two")),
            ("mods/off.jar", None),
            ("mods/off.jar.disabled", Some("two")),
            ("mods/mine.jar", Some("mine")),
            ("options.txt", Some("fov:mine")),
            ("saves/New/level.dat", Some("made")),
        ] {
            assert_eq!(player.read(path).as_deref(), text, "{path}");
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_repair_puts_back_what_the_player_edited_and_keeps_theirs() {
        let player = player().await;
        player.install(ONE, None).await;
        player.write("kubejs/edited.js", "mine");
        std::fs::remove_file(player.dir.join("mods/a.jar")).unwrap();

        player.install_in(ID, ONE, None, true).await;

        assert_eq!(player.read("kubejs/edited.js").as_deref(), Some("one"));
        assert_eq!(player.read("mods/a.jar").as_deref(), Some("one"));
        let kept = std::fs::read_dir(player.dir.join(REPLACED_FILES)).unwrap();
        let kept: Vec<_> = kept.map(|folder| folder.unwrap().path()).collect();
        assert_eq!(kept.len(), 1);
        let theirs = kept[0].join("kubejs/edited.js");
        assert_eq!(std::fs::read_to_string(theirs).unwrap(), "mine");
    }

    /// As after an import: the files are there, and nobody wrote down that the pack placed them.
    #[tokio::test(flavor = "multi_thread")]
    async fn an_update_finds_the_old_packs_files_where_nobody_wrote_them_down()
    {
        let player = player().await;
        for (path, text) in ONE {
            player.write(path.strip_prefix("overrides/").unwrap(), text);
        }
        player.write("kubejs/edited.js", "mine");

        player.install(TWO, Some(ONE)).await;

        assert_eq!(player.read("mods/a.jar").as_deref(), Some("two"));
        assert_eq!(player.read("kubejs/dropped.js"), None);
        assert_eq!(player.read("kubejs/edited.js").as_deref(), Some("mine"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_copy_knows_which_files_its_pack_placed() {
        const COPY: &str = "local:b";
        let player = player().await;
        player.install(ONE, None).await;
        add_instance(&player.state, COPY, "b").await;
        let worlds = NewWorlds::of(&player.state, COPY).await.unwrap();
        let progress = player.state.workflows.runs.progress(COPY);
        crate::api::pack::import::copy_dotminecraft_with_reporter(
            &player.state,
            COPY,
            player.dir.clone(),
            &player.state.io_semaphore,
            InstallProgressReporter::run(progress),
            InstallPhaseDetails::Empty,
            &worlds,
        )
        .await
        .unwrap();

        player.install_in(COPY, TWO, Some(ONE), false).await;

        let copy = player.dir.with_file_name("b");
        assert!(!copy.join("kubejs/dropped.js").exists());
        let mod_a = std::fs::read_to_string(copy.join("mods/a.jar"));
        assert_eq!(mod_a.unwrap(), "two");
        assert_eq!(player.read("mods/a.jar").as_deref(), Some("one"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn settings_sync_gets_what_the_pack_has_for_players() {
        let player = player().await;
        let of = async |entries: Entries<'_>, ignore_servers| {
            let CreatePack { file, description } = pack(ID, entries);
            let state = &player.state;
            let pack = hold_pack_file(state, ID, &file).await.unwrap();
            let files = read(state, &pack, &description, false).await;
            let files = files.unwrap().files;
            synced(&pack, &files, ignore_servers).await.unwrap()
        };
        let given = of(
            &[
                ("overrides/config/yosbr/options.txt", "for all"),
                ("client-overrides/config/yosbr/options.txt", "for players"),
                ("overrides/config/yosbr/servers.dat", "servers"),
            ],
            false,
        )
        .await;
        let options = given.game_options.unwrap();
        assert_eq!(options.source, Options::ClientOverridesYosbr);
        assert_eq!(options.document.as_deref(), Some(&b"for players"[..]));
        assert!(matches!(
            given.servers,
            PackServers::Pack(Some(list)) if list == b"servers"
        ));

        let keys = ("overrides/config/defaultoptions/keybindings.txt", "keys");
        let entries = [keys, ("overrides/servers.dat", "servers")];
        let given = of(&entries, true).await;
        let options = given.game_options.unwrap();
        assert_eq!(options.source, Options::OverridesDefaultOptions);
        assert_eq!(options.document, None);
        assert_eq!(options.keybindings.as_deref(), Some(&b"keys"[..]));
        assert!(matches!(given.servers, PackServers::Ignored));
    }
}
