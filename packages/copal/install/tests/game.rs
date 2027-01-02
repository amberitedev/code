//! Installs a small made-up version of Minecraft from files in memory.
#![allow(
    clippy::disallowed_methods,
    reason = "no crash cuts off a test's files"
)]

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;

use copal_install::InstallError;
use copal_install::download::{
    DownloadError, Downloads, Existing, Hash, Source,
};
use copal_install::folders::Folders;
use copal_install::game::Install;
use copal_install::loaders::PickedLoader;
use copal_install::meta::minecraft::Version;
use copal_install::version::{
    ResolvedVersion, ServerProfileSource, VersionInfo,
};
use copal_install::{Side, paper, server};
use serde_json::json;
use tempfile::TempPath;

const JAVA_ARCH: &str = "x86_64";
const CLIENT: &str = "https://mojang.test/client.jar";
const SERVER: &str = "https://mojang.test/server.jar";
const INDEX: &str = "https://mojang.test/index.json";
const LIBRARY: &str = "https://mojang.test/library.jar";
const NATIVES: &str = "https://mojang.test/natives.jar";
const ASSET: &str = "https://resources.download.minecraft.net/aa/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const PAPER: &str = "https://paper.test/paper.jar";
const PAPER_BUILDS: &str =
    "https://fill.papermc.io/v3/projects/paper/versions/1.0/builds";
const GUESS: &str = "https://maven.test/org/guess/1/guess-1.jar";

/// Serves files by URL and remembers what it was asked for.
#[derive(Default)]
struct Files {
    files: HashMap<&'static str, Vec<u8>>,
    /// A URL that gives no answer.
    down: Option<&'static str>,
    asked: Mutex<Vec<(String, Hash)>>,
}

impl Files {
    fn asked(&self) -> Vec<String> {
        let mut urls: Vec<_> = self
            .asked
            .lock()
            .unwrap()
            .drain(..)
            .map(|(url, _)| url)
            .collect();
        urls.sort();
        urls
    }
}

impl Downloads for Files {
    async fn fetch(
        &self,
        source: &Source,
        folder: &Path,
        progress: &(dyn Fn(u64) + Send + Sync),
    ) -> Result<TempPath, DownloadError> {
        self.asked
            .lock()
            .unwrap()
            .push((source.url.clone(), source.hash));
        if self.down == Some(source.url.as_str()) {
            return Err(DownloadError::NoAnswer {
                url: source.url.clone(),
                source: "nobody is there".into(),
            });
        }
        let Some(bytes) = self.files.get(source.url.as_str()) else {
            return Err(DownloadError::NotFound {
                url: source.url.clone(),
            });
        };
        let mut file = tempfile::NamedTempFile::new_in(folder).unwrap();
        file.write_all(bytes).unwrap();
        // The first try breaks halfway and starts over.
        let size = bytes.len() as u64;
        for bytes in [size / 2, 0, size] {
            progress(bytes);
        }
        Ok(file.into_temp_path())
    }
}

fn jar(files: &[(&str, &str)]) -> Vec<u8> {
    let mut jar = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, text) in files {
        jar.start_file(*name, zip::write::SimpleFileOptions::default())
            .unwrap();
        jar.write_all(text.as_bytes()).unwrap();
    }
    jar.finish().unwrap().into_inner()
}

fn natives() -> Vec<u8> {
    jar(&[("native.txt", "native")])
}

fn files() -> Files {
    let index = json!({"objects": {
        "sounds/a.ogg": {"hash": "a".repeat(40), "size": 5},
        "sounds/same.ogg": {"hash": "a".repeat(40), "size": 5},
    }});
    Files {
        files: HashMap::from([
            (CLIENT, b"client".to_vec()),
            (SERVER, b"server".to_vec()),
            (INDEX, index.to_string().into_bytes()),
            (LIBRARY, b"library".to_vec()),
            (NATIVES, natives()),
            (ASSET, b"asset".to_vec()),
        ]),
        ..Files::default()
    }
}

fn version(assets: &str) -> ResolvedVersion {
    let file = |url: &str, size: usize| json!({"url": url, "sha1": "b".repeat(40), "size": size});
    let system = json!({
        "windows": "natives", "osx": "natives", "linux": "natives",
        "osx-arm64": "natives", "linux-arm64": "natives", "windows-arm64": "natives",
    });
    serde_json::from_value(json!({
        "assetIndex": {"id": "1", "sha1": "c".repeat(40), "size": 1, "totalSize": 5, "url": INDEX},
        "assets": assets,
        "downloads": {"client": file(CLIENT, 6), "server": file(SERVER, 6)},
        "id": "1.0",
        "libraries": [
            {"name": "org:library:1", "url": "https://maven.test/"},
            {"name": "org:library:1", "downloads": {"artifact": file(LIBRARY, 7)}},
            {"name": "org:library:1", "downloads": {"artifact": file(LIBRARY, 7)}},
            {"name": "org:guess:1", "url": "https://maven.test/"},
            {
                "name": "org:natives:1",
                "natives": system,
                "downloads": {"classifiers": {"natives": file(NATIVES, natives().len())}},
            },
        ],
        "mainClass": "Main",
        "minimumLauncherVersion": 1,
        "releaseTime": "2023-06-12T00:00:00Z",
        "time": "2023-06-12T00:00:00Z",
        "type": "release",
    }))
    .unwrap()
}

fn install<'a>(
    folders: &'a Folders,
    version: &'a ResolvedVersion,
    existing: Existing,
) -> Install<'a> {
    Install {
        folders,
        version,
        java_arch: JAVA_ARCH,
        minecraft_updated: false,
        existing,
    }
}

/// Every file under `folder`, by its path in it.
fn files_in(folder: &Path) -> Vec<String> {
    let mut found = Vec::new();
    let mut folders = vec![folder.to_owned()];
    while let Some(next) = folders.pop() {
        for entry in fs::read_dir(next).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                folders.push(path);
            } else {
                let path = path.strip_prefix(folder).unwrap();
                found.push(path.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    found.sort();
    found
}

#[tokio::test]
async fn a_game_gets_each_missing_file_once() {
    let folder = tempfile::tempdir().unwrap();
    let folders = Folders::new(folder.path());
    let version = version("legacy");
    let files = files();
    let game = install(&folders, &version, Existing::Keep);
    assert_eq!(
        game.missing_file().unwrap(),
        Some(folders.client_jar("1.0"))
    );

    let seen = Mutex::new(Vec::new());
    game.game(&files, &|done, total| {
        seen.lock().unwrap().push((done, total));
    })
    .await
    .unwrap();

    assert_eq!(
        files_in(folder.path()),
        [
            "assets/indexes/1.json".to_owned(),
            format!("assets/objects/aa/{}", "a".repeat(40)),
            "libraries/org/library/1/library-1.jar".to_owned(),
            "natives/1.0/native.txt".to_owned(),
            "resources/sounds/a.ogg".to_owned(),
            "resources/sounds/same.ogg".to_owned(),
            "versions/1.0/1.0.jar".to_owned(),
        ]
    );
    let seen = seen.into_inner().unwrap();
    assert!(seen.is_sorted());
    let total = 6 + 5 + 7 + natives().len() as u64;
    assert_eq!(seen.first(), Some(&(0, total)));
    assert_eq!(seen.iter().max(), Some(&(total, total)));
    assert!(files.asked.lock().unwrap().iter().all(|(url, hash)| {
        (*hash == Hash::NotPublished) == (url == GUESS)
    }));

    let asked = files.asked();
    assert_eq!(asked.iter().filter(|url| *url == ASSET).count(), 1);
    game.game(&files, &|_, _| ()).await.unwrap();
    // Natives are unpacked again every time, and a guess that found nothing is made again.
    assert_eq!(files.asked(), [GUESS, NATIVES]);
}

#[tokio::test]
async fn only_a_repair_replaces_a_file_that_is_there() {
    let folder = tempfile::tempdir().unwrap();
    let folders = Folders::new(folder.path());
    let version = version("1");
    let files = files();
    let client = folders.client_jar("1.0");
    fs::create_dir_all(client.parent().unwrap()).unwrap();
    fs::write(&client, "changed").unwrap();

    let keep = install(&folders, &version, Existing::Keep);
    keep.game(&files, &|_, _| ()).await.unwrap();
    assert_eq!(fs::read(&client).unwrap(), b"changed");

    let repair = install(&folders, &version, Existing::Replace);
    repair.game(&files, &|_, _| ()).await.unwrap();
    assert_eq!(fs::read(&client).unwrap(), b"client");
}

#[tokio::test]
async fn a_download_never_takes_the_place_of_a_file_made_meanwhile() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("jar");
    let source = Source {
        url: CLIENT.to_owned(),
        hash: Hash::NotPublished,
        max_bytes: None,
    };
    copal_install::download::download(
        &files(),
        &source,
        &path,
        Existing::Keep,
        &|_| fs::write(&path, "made meanwhile").unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"made meanwhile");
    assert_eq!(files_in(folder.path()), ["jar"]);
}

#[tokio::test]
async fn a_failed_download_fails_the_install() {
    let folder = tempfile::tempdir().unwrap();
    let folders = Folders::new(folder.path());
    let version = version("1");
    let mut files = files();
    files.files.remove(CLIENT);

    let game = install(&folders, &version, Existing::Keep);
    let error = game.game(&files, &|_, _| ()).await.unwrap_err();

    assert!(matches!(
        error,
        InstallError::Download(DownloadError::NotFound { url }) if url == CLIENT
    ));
    assert!(!folders.client_jar("1.0").exists());
}

/// Has no room left for the library whose address is a guess.
struct FullDisk(Files);

impl Downloads for FullDisk {
    async fn fetch(
        &self,
        source: &Source,
        folder: &Path,
        progress: &(dyn Fn(u64) + Send + Sync),
    ) -> Result<TempPath, DownloadError> {
        if source.url == GUESS {
            let full = std::io::ErrorKind::StorageFull.into();
            return Err(DownloadError::disk(folder, full));
        }
        self.0.fetch(source, folder, progress).await
    }
}

#[tokio::test]
async fn a_guessed_library_may_be_missing_but_not_for_a_full_disk() {
    let folder = tempfile::tempdir().unwrap();
    let folders = Folders::new(folder.path());
    let version = version("1");

    let error = install(&folders, &version, Existing::Keep)
        .game(&FullDisk(files()), &|_, _| ())
        .await
        .unwrap_err();

    assert!(matches!(
        error,
        InstallError::Download(DownloadError::DiskFull(_))
    ));
}

#[tokio::test]
async fn a_server_gets_its_jar_and_libraries_only() {
    let folder = tempfile::tempdir().unwrap();
    let folders = Folders::new(folder.path());
    let version = version("legacy");
    let files = files();

    install(&folders, &version, Existing::Keep)
        .server("1.0", &files, &|_, _| ())
        .await
        .unwrap();

    assert_eq!(files.asked(), [GUESS, LIBRARY, SERVER]);
    assert_eq!(
        files_in(folder.path()),
        [
            "libraries/org/library/1/library-1.jar",
            "versions/1.0/server.jar"
        ]
    );
}

#[tokio::test]
async fn a_server_needs_the_libraries_it_names_whatever_mojangs_rules_say() {
    let other = if cfg!(windows) { "osx" } else { "windows" };
    let library = |name: &str| {
        json!({
            "name": name,
            "url": "https://maven.test/",
            "rules": [{"action": "allow", "os": {"name": other}}],
        })
    };
    let mut version = version("legacy");
    version.libraries = serde_json::from_value(json!([
        library("org:guess:1"),
        library("org:other:1")
    ]))
    .unwrap();
    for (arguments, asked) in [
        (None, vec![SERVER]),
        (
            Some(
                "-DlegacyClassPath=${library_directory}/org/guess/1/guess-1.jar",
            ),
            vec![GUESS, SERVER],
        ),
    ] {
        version.server_arguments =
            arguments.map(|argument: &str| vec![argument.to_owned()]);
        let folder = tempfile::tempdir().unwrap();
        let folders = Folders::new(folder.path());
        let mut files = files();
        files.files.insert(GUESS, b"guess".to_vec());
        install(&folders, &version, Existing::Keep)
            .server("1.0", &files, &|_, _| ())
            .await
            .unwrap();
        assert_eq!(files.asked(), asked);
    }

    let folder = tempfile::tempdir().unwrap();
    let folders = Folders::new(folder.path());
    let error = install(&folders, &version, Existing::Keep)
        .server("1.0", &files(), &|_, _| ())
        .await
        .unwrap_err();
    assert!(matches!(
        error,
        InstallError::Download(DownloadError::NotFound { url }) if url == GUESS
    ));
}

/// Paper for 1.0: build 2 is stable, build 3 is not.
fn paper_files() -> Files {
    let build = |id: u32, channel: &str| {
        json!({
            "id": id,
            "channel": channel,
            "downloads": {"server:default": {"url": PAPER, "checksums": {"sha256": "d".repeat(64)}}},
        })
    };
    let builds =
        json!([build(1, "STABLE"), build(3, "BETA"), build(2, "STABLE")]);
    Files {
        files: HashMap::from([
            (PAPER_BUILDS, builds.to_string().into_bytes()),
            (PAPER, b"paper".to_vec()),
        ]),
        ..Files::default()
    }
}

#[tokio::test]
async fn paper_installs_its_newest_stable_build_or_the_one_asked_for() {
    let folder = tempfile::tempdir().unwrap();
    let folders = Folders::new(folder.path());
    let files = paper_files();
    let install =
        |build| paper::install(&files, &folders, "1.0", build, Existing::Keep);

    assert_eq!(install(None).await.unwrap(), "2");
    assert!(
        files
            .asked
            .lock()
            .unwrap()
            .contains(&(PAPER.to_owned(), Hash::Sha256([0xdd; 32])))
    );
    assert_eq!(install(Some("3")).await.unwrap(), "3");
    assert_eq!(
        files_in(folder.path()),
        ["paper/paper-1.0-2.jar", "paper/paper-1.0-3.jar"]
    );
    assert_eq!(
        server::paper_arguments(&folders, "1.0", "2").unwrap(),
        [
            "-jar",
            &folders.paper_jar("1.0", "2").to_string_lossy(),
            "--nogui"
        ]
    );

    files.asked();
    install(Some("2")).await.unwrap();
    assert_eq!(files.asked(), [PAPER_BUILDS]);
}

#[tokio::test]
async fn a_paper_build_that_is_not_there_is_named() {
    let folder = tempfile::tempdir().unwrap();
    let folders = Folders::new(folder.path());
    let files = paper_files();
    let error =
        paper::install(&files, &folders, "1.0", Some("9"), Existing::Keep)
            .await
            .unwrap_err();
    assert_eq!(error.to_string(), "Paper has no build 9 for Minecraft 1.0");
    assert!(matches!(
        server::paper_arguments(&folders, "1.0", "9"),
        Err(InstallError::NoPaperJar { .. })
    ));
    assert!(matches!(
        server::paper_arguments(&folders, "1.0", "../9"),
        Err(InstallError::NotAVersion(_))
    ));
}

const GAME: &str = "https://mojang.test/1.0.json";
const FORGE: &str = "https://meta.test/forge/v0/versions/9.json";
const FORGE_SERVER: &str = "https://servers.test/forge/v0/versions/9.json";

/// The version info of Minecraft 1.0, of Forge 9, and of a server on it.
fn version_files() -> Files {
    let forge = json!({
        "id": "forge-9",
        "inheritsFrom": "1.0",
        "releaseTime": "2023-06-12T00:00:00Z",
        "time": "2023-06-12T00:00:00Z",
        "mainClass": "ForgeMain",
        "libraries": [{"name": "org:forge:9"}],
        "type": "release",
    });
    let server = json!({
        "arguments": ["-p", "forge.jar"],
        "libraries": [{"name": "org:forge-server:9"}],
        "processors": [],
    });
    let files = [
        (GAME, serde_json::to_vec(&version("1")).unwrap()),
        (FORGE, forge.to_string().into_bytes()),
        (FORGE_SERVER, server.to_string().into_bytes()),
    ];
    Files {
        files: HashMap::from(files),
        ..Files::default()
    }
}

fn game_version() -> Version {
    serde_json::from_value(json!({
        "id": "1.0",
        "type": "release",
        "url": GAME,
        "time": "2023-06-12T00:00:00Z",
        "releaseTime": "2023-06-12T00:00:00Z",
        "sha1": "0".repeat(40),
        "complianceLevel": 1,
    }))
    .unwrap()
}

#[tokio::test]
async fn version_info_is_downloaded_once_for_each_side() {
    let folder = tempfile::tempdir().unwrap();
    let folders = Folders::new(folder.path());
    let game = game_version();
    let files = version_files();
    let forge = PickedLoader {
        id: "9".to_owned(),
        url: Some(FORGE.parse().unwrap()),
    };
    let info = |side| VersionInfo {
        folders: &folders,
        game: &game,
        loader: Some(&forge),
        side,
        server_profiles: ServerProfileSource::MetaUrl("https://servers.test/"),
    };

    let client = info(Side::Client);
    let loaded = client.load(&files, Existing::Keep).await.unwrap();
    assert_eq!(loaded.id.to_string(), "1.0-9");
    assert_eq!(loaded.main_class, "ForgeMain");
    assert_eq!(loaded.server_arguments, None);
    assert_eq!(files.asked(), [FORGE, GAME]);

    let server = info(Side::Server);
    server.load(&files, Existing::Keep).await.unwrap();
    assert_eq!(files.asked(), [FORGE, GAME, FORGE_SERVER]);
    let again = server.load(&files, Existing::Keep).await.unwrap();
    assert_eq!(again.server_arguments.unwrap(), ["-p", "forge.jar"]);
    assert!(files.asked().is_empty());
    assert_eq!(
        files_in(folder.path()),
        [
            "versions/1.0-9/1.0-9-server.json",
            "versions/1.0-9/1.0-9.json"
        ]
    );

    server.load(&files, Existing::Replace).await.unwrap();
    assert_eq!(files.asked(), [FORGE, GAME, FORGE_SERVER]);
}

#[tokio::test]
async fn a_loader_that_is_no_longer_listed_starts_from_what_is_installed() {
    let folder = tempfile::tempdir().unwrap();
    let folders = Folders::new(folder.path());
    let game = game_version();
    let files = version_files();
    let forge = PickedLoader {
        id: "9".to_owned(),
        url: Some(FORGE.parse().unwrap()),
    };
    let info = |loader| VersionInfo {
        folders: &folders,
        game: &game,
        loader: Some(loader),
        side: Side::Client,
        server_profiles: ServerProfileSource::DirectInstaller,
    };
    let gone = PickedLoader {
        url: None,
        ..forge.clone()
    };

    let error = info(&gone).load(&files, Existing::Keep).await.unwrap_err();
    assert!(matches!(error, InstallError::NoLongerListed { .. }));

    info(&forge).load(&files, Existing::Keep).await.unwrap();
    files.asked();
    // Not even a repair can download it again.
    let loaded = info(&gone).load(&files, Existing::Replace).await.unwrap();
    assert_eq!(loaded.main_class, "ForgeMain");
    assert!(files.asked().is_empty());
}

const FORGE_BUILDS: &str = "https://files.minecraftforge.net/net/minecraftforge/forge/maven-metadata.json";
const INSTALLER: &str = "https://maven.minecraftforge.net/net/minecraftforge/forge/1.0-9/forge-1.0-9-installer.jar";
const NETTY: &str =
    "https://libraries.minecraft.net/io/netty/netty/4/netty-4.jar";

/// What can be downloaded of Forge 9 decides where its server profile comes from.
#[tokio::test]
async fn a_server_profile_comes_from_the_link_or_the_installer() {
    const LINK: &str = "https://servers.test/";
    let game = game_version();
    let forge = PickedLoader {
        id: "9".to_owned(),
        url: Some(FORGE.parse().unwrap()),
    };
    let published = json!({
        "arguments": ["published"],
        "libraries": [],
        "processors": [],
    });
    // Both files name the same libraries, one of which launcher-meta does not list.
    let arguments = |separator| {
        format!(
            "-p libraries/org/forge/9/forge-9.jar{separator}libraries/io/netty/netty/4/netty-4.jar Main"
        )
    };
    let installer = jar(&[
        ("data/unix_args.txt", &arguments(":")),
        ("data/win_args.txt", &arguments(";")),
    ]);
    let read = [
        "-p",
        "${library_directory}/org/forge/9/forge-9.jar${classpath_separator}${library_directory}/io/netty/netty/4/netty-4.jar",
        "Main",
    ];

    #[derive(Clone, Copy, Debug)]
    enum Link {
        Has,
        Lacks,
        Down,
        Broken,
    }
    use ServerProfileSource::{DirectInstaller, MetaUrl, MetaWithFallback};
    for (source, link, arguments, asked) in [
        (
            MetaUrl(LINK),
            Link::Has,
            Some(&["published"][..]),
            &[FORGE_SERVER][..],
        ),
        (MetaUrl(LINK), Link::Lacks, None, &[FORGE_SERVER]),
        (
            DirectInstaller,
            Link::Has,
            Some(&read),
            &[FORGE_BUILDS, NETTY, INSTALLER],
        ),
        (
            MetaWithFallback(LINK),
            Link::Has,
            Some(&["published"]),
            &[FORGE_SERVER],
        ),
        (
            MetaWithFallback(LINK),
            Link::Lacks,
            Some(&read),
            &[FORGE_BUILDS, NETTY, INSTALLER, FORGE_SERVER],
        ),
        (
            MetaWithFallback(LINK),
            Link::Down,
            Some(&read),
            &[FORGE_BUILDS, NETTY, INSTALLER, FORGE_SERVER],
        ),
        (MetaWithFallback(LINK), Link::Broken, None, &[FORGE_SERVER]),
    ] {
        let case = format!("{source:?} {link:?}");
        let folder = tempfile::tempdir().unwrap();
        let folders = Folders::new(folder.path());
        let mut files = version_files();
        files.files.extend([
            (FORGE_BUILDS, br#"{"1.0": ["1.0-9"]}"#.to_vec()),
            (INSTALLER, installer.clone()),
            (NETTY, b"netty".to_vec()),
        ]);
        match link {
            Link::Has => {
                let published = published.to_string().into_bytes();
                files.files.insert(FORGE_SERVER, published);
            }
            Link::Lacks => {
                files.files.remove(FORGE_SERVER);
            }
            Link::Down => files.down = Some(FORGE_SERVER),
            Link::Broken => {
                files.files.insert(FORGE_SERVER, b"<html>".to_vec());
            }
        }
        let info = VersionInfo {
            folders: &folders,
            game: &game,
            loader: Some(&forge),
            side: Side::Server,
            server_profiles: source,
        };

        let loaded = info.load(&files, Existing::Keep).await;

        let mut urls = files.asked();
        urls.retain(|url| url != GAME && url != FORGE);
        assert_eq!(urls, asked, "{case}");
        let Some(arguments) = arguments else {
            assert!(
                matches!(
                    loaded,
                    Err(InstallError::ServerProfile { loader, .. }) if loader == "9"
                ),
                "{case}"
            );
            assert!(!info.path().exists(), "{case}");
            continue;
        };
        let loaded = loaded.unwrap();
        assert_eq!(
            loaded.server_arguments.as_deref().unwrap(),
            arguments,
            "{case}"
        );
        let netty = loaded
            .libraries
            .iter()
            .any(|library| library.name == "io.netty:netty:4");
        assert_eq!(netty, arguments == read, "{case}");
    }
}
