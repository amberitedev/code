//! What a modpack wants on a player's PC. A server's is in `api::pack::sandboxed_install`.

use std::collections::{BTreeMap, HashMap};
use std::fs::File;
use std::io::{BufReader, Read, Seek};
use std::path::Path;

use ::instances::paths::is_managed_content_path;
use ::instances::{
    AppliedContentSetPatch, ContentSourceKind, EditInstance,
    InstanceInstallStage, InstanceLink, ModLoader,
};
use copal_files::archive::{self, ArchiveError};
use copal_files::fold_case;
use copal_library::Sha512;
use shared::Side;
use shared::safe_path::SafeRelativeUtf8UnixPathBuf;

use super::{FileState, Replaces, Source, Wanted, WantedFile};
use crate::Engine;
use crate::api::pack::sandboxed_install::PackFile as PackOnDisk;
use crate::pack::install_from::{
    CreatePackDescription, EnvType, PackDependency, PackFile, PackFileHash,
    PackFormat,
};
use crate::saved::Freshness;
use crate::util::disk_room::LIMITS;

rsfx::import!({ SideSupport } from "@amberite/contracts/modrinth");

const INDEX: &str = "modrinth.index.json";
const ICON: &str = "icon.png";

/// The index is small; a pack claiming a larger one is refused.
const MAX_INDEX: u64 = 32 * 1024 * 1024;

/// Whether paths that differ only in case are one file, as they are on most disks of this system.
pub(super) const IGNORES_CASE: bool = cfg!(any(windows, target_os = "macos"));

/// What both of a pack's kinds of link place. An update can turn one into the other.
pub(crate) const PLACED: [ContentSourceKind; 2] = [
    ContentSourceKind::ModrinthModpack,
    ContentSourceKind::ImportedModpack,
];

#[derive(Debug, thiserror::Error)]
pub(crate) enum PackError {
    #[error(
        "This file is not a Modrinth modpack: it has no list of files inside."
    )]
    NoIndex,
    #[error("This modpack is for {0}, not for Minecraft.")]
    OtherGame(String),
    #[error("This modpack needs a newer version of Amberite.")]
    NewerFormat,
    #[error("This modpack does not say which version of Minecraft it is for.")]
    NoMinecraft,
    #[error(
        "This modpack needs {} for Minecraft {game_version}, which it has no version for.",
        loader.as_str()
    )]
    NoLoader {
        loader: ModLoader,
        game_version: String,
    },
    #[error("This modpack's list of files is damaged: {0}")]
    BadIndex(String),
    #[error(
        "This modpack cannot be installed: it has a file with the path \"{0}\", which is not allowed."
    )]
    Path(String),
    #[error(
        "This cannot be installed: it uses \"{0}\" both as a file and as a folder."
    )]
    FileAndFolder(String),
    #[error("This modpack does not say where to download \"{0}\".")]
    NoDownload(String),
    #[error("This modpack cannot be read: {0}")]
    Archive(#[from] ArchiveError),
}

/// What a pack's file holds for players.
pub(crate) struct Contents {
    pub index: PackFormat,
    pub files: BTreeMap<String, WantedFile>,
}

/// The files the modpack `pack` has for players. `brings_icon` also takes the icon next to its index,
/// for an instance that gets none from elsewhere.
pub(crate) async fn read(
    state: &Engine,
    pack: &PackOnDisk,
    description: &CreatePackDescription,
    brings_icon: bool,
) -> crate::Result<Contents> {
    let by = if description.version_id.is_some() {
        ContentSourceKind::ModrinthModpack
    } else {
        ContentSourceKind::ImportedModpack
    };
    let reading = Reading {
        pack: pack.sha512,
        by,
        brings_icon,
        ignores_case: IGNORES_CASE,
    };
    let path = pack.path.clone();
    let Contents { index, mut files } =
        tokio::task::spawn_blocking(move || reading.read_file(&path)).await??;

    let sha1s: Vec<_> = files
        .values()
        .filter(|file| matches!(file.from, Source::Download { .. }))
        .map(|file| file.sha1.clone())
        .collect();
    let sha1s: Vec<_> = sha1s.iter().map(String::as_str).collect();
    let known = state.modrinth.files(&sha1s, Freshness::Any).await?;
    for file in files.values_mut() {
        if matches!(file.from, Source::Download { .. }) {
            file.project = known.get(&file.sha1).map(|known| {
                (known.project_id.clone(), known.version_id.clone())
            });
        }
    }

    Ok(Contents { index, files })
}

/// What an instance of a player should have with the pack of `contents`. `repair` puts the files that
/// someone edited back too.
pub(crate) async fn wanted(
    state: &Engine,
    contents: Contents,
    description: &CreatePackDescription,
    repair: bool,
) -> crate::Result<Wanted> {
    Ok(Wanted {
        details: details(state, &contents.index, description).await?,
        files: contents.files,
        replaces: Replaces {
            placed: PLACED.to_vec(),
            ..Replaces::default()
        },
        repair,
    })
}

struct Reading {
    pack: Sha512,
    by: ContentSourceKind,
    /// Whether the icon next to the index is a file of the instance. Nothing else gives it one.
    brings_icon: bool,
    ignores_case: bool,
}

impl Reading {
    fn read_file(&self, path: &Path) -> Result<Contents, PackError> {
        let file = File::open(path).map_err(ArchiveError::Io)?;
        self.read(BufReader::new(file))
    }

    fn read<R: Read + Seek>(&self, pack: R) -> Result<Contents, PackError> {
        let mut archive =
            zip::ZipArchive::new(pack).map_err(ArchiveError::Zip)?;
        if archive.len() > LIMITS.max_entries {
            return Err(ArchiveError::TooMany(LIMITS.max_entries).into());
        }
        let index = read_index(&mut archive)?;
        let mut files = Files::new(self.ignores_case);
        for file in &index.files {
            if is_for_players(file) {
                let path = path_in_instance(file.path.as_str())?;
                files.add(&path, self.download(file)?);
            }
        }
        // Any size and compression: whether it fits on the disk is checked with the rest of the
        // install, by the sizes found here.
        let mut budget = u64::MAX;
        for Override { path, n, entry } in self.overrides(&mut archive)? {
            let (sha1, size) = archive::entry_sha1(
                &mut archive,
                n,
                &entry,
                u64::MAX,
                &mut budget,
            )?;
            files.add(
                &path,
                WantedFile {
                    from: Source::Pack {
                        pack: self.pack,
                        entry,
                    },
                    sha1,
                    size: Some(size),
                    by: self.by,
                    project: None,
                    state: FileState::AsTheyLeftIt,
                },
            );
        }
        Ok(Contents {
            index,
            files: files.checked()?,
        })
    }

    fn download(&self, file: &PackFile) -> Result<WantedFile, PackError> {
        let path = file.path.as_str();
        let hash = |kind| file.hashes.get(&kind);
        let sha1 = hash(PackFileHash::Sha1)
            .filter(|sha1| {
                sha1.len() == 40 && sha1.bytes().all(|b| b.is_ascii_hexdigit())
            })
            .ok_or_else(|| {
                PackError::BadIndex(format!("\"{path}\" has no valid SHA-1"))
            })?;
        let sha512 = hash(PackFileHash::Sha512)
            .map(|sha512| sha512.parse())
            .transpose()
            .map_err(|_| {
                PackError::BadIndex(format!("\"{path}\" has no valid SHA-512"))
            })?;
        let urls: Vec<_> = file
            .downloads
            .iter()
            .filter(|url| {
                reqwest::Url::parse(url)
                    .is_ok_and(|url| matches!(url.scheme(), "http" | "https"))
            })
            .cloned()
            .collect();
        if urls.is_empty() {
            return Err(PackError::NoDownload(path.to_owned()));
        }
        Ok(WantedFile {
            from: Source::Download { urls, sha512 },
            sha1: sha1.to_ascii_lowercase(),
            size: Some(file.file_size.into()),
            by: self.by,
            project: None,
            state: FileState::AsTheyLeftIt,
        })
    }

    /// The files the pack itself has; one that comes later wins. An entry with a path no instance
    /// can have is left out: packs made on another system have them, and the rest works.
    fn overrides<R: Read + Seek>(
        &self,
        archive: &mut zip::ZipArchive<R>,
    ) -> Result<Vec<Override>, PackError> {
        let mut icon = Vec::new();
        let mut overrides = Vec::new();
        let mut client = Vec::new();
        for n in 0..archive.len() {
            let entry = archive.by_index_raw(n).map_err(ArchiveError::Zip)?;
            let name = entry.name().map_err(ArchiveError::Zip)?;
            // As Windows PowerShell 5.1 writes them.
            let slashed = name.replace('\\', "/");
            if slashed.ends_with('/') {
                continue;
            }
            let (found, path) = if slashed == ICON && self.brings_icon {
                (&mut icon, ICON)
            } else if let Some(path) = slashed.strip_prefix("overrides/") {
                (&mut overrides, path)
            } else if let Some(path) = slashed.strip_prefix("client-overrides/")
            {
                (&mut client, path)
            } else {
                continue;
            };
            match path_in_instance(path) {
                Ok(path) if !entry.is_symlink() => found.push(Override {
                    path,
                    n,
                    entry: name.into_owned(),
                }),
                _ => tracing::warn!(
                    "Leaving out {name:?} of a modpack, which no instance can have"
                ),
            }
        }
        Ok(icon.into_iter().chain(overrides).chain(client).collect())
    }
}

/// A file the pack itself has: where it goes in the instance, and its entry.
struct Override {
    path: String,
    n: usize,
    entry: String,
}

fn read_index<R: Read + Seek>(
    archive: &mut zip::ZipArchive<R>,
) -> Result<PackFormat, PackError> {
    let damaged =
        |error: serde_json::Error| PackError::BadIndex(error.to_string());
    let mut text = Vec::new();
    archive
        .by_name(INDEX)
        .map_err(|error| match error {
            zip::result::ZipError::FileNotFound => PackError::NoIndex,
            error => ArchiveError::Zip(error).into(),
        })?
        .take(MAX_INDEX + 1)
        .read_to_end(&mut text)
        .map_err(ArchiveError::Io)?;
    if text.len() as u64 > MAX_INDEX {
        return Err(PackError::BadIndex("it is too large".to_owned()));
    }
    let index: serde_json::Value =
        serde_json::from_slice(&text).map_err(damaged)?;
    // Before the whole index is read, which a later format or a bad path fails without saying why.
    if let Some(game) = index["game"].as_str()
        && game != "minecraft"
    {
        return Err(PackError::OtherGame(game.to_owned()));
    }
    if index["formatVersion"]
        .as_i64()
        .is_some_and(|format| format != 1)
    {
        return Err(PackError::NewerFormat);
    }
    for file in index["files"].as_array().into_iter().flatten() {
        if let Some(path) = file["path"].as_str() {
            path_in_instance(path)?;
        }
    }
    serde_json::from_value(index).map_err(damaged)
}

/// A path of a pack as the instance has it, or an error when it could lead out of the instance or
/// name a file that not every system can have.
fn path_in_instance(path: &str) -> Result<String, PackError> {
    let refused = || PackError::Path(path.to_owned());
    SafeRelativeUtf8UnixPathBuf::try_from(path.to_owned())
        .map_err(|_| refused())?;
    let parts: Vec<_> = path
        .split('/')
        .filter(|part| !matches!(*part, "" | "."))
        .collect();
    copal_files::clean(&parts.join("/")).map_err(|_| refused())
}

fn is_for_players(file: &PackFile) -> bool {
    file.env.as_ref().and_then(|env| env.get(&EnvType::Client))
        != Some(&SideSupport::Unsupported)
}

fn fold(path: &str, ignores_case: bool) -> String {
    if ignores_case {
        fold_case(path)
    } else {
        path.to_owned()
    }
}

/// The files of a pack or a share. Two spellings of a path are one file where the file system
/// ignores case, and the one that was added last stays.
pub(super) struct Files {
    by_folded: BTreeMap<String, (String, WantedFile)>,
    ignores_case: bool,
}

impl Files {
    pub(super) fn new(ignores_case: bool) -> Self {
        Self {
            by_folded: BTreeMap::new(),
            ignores_case,
        }
    }

    pub(super) fn has(&self, path: &str) -> bool {
        self.by_folded.contains_key(&fold(path, self.ignores_case))
    }

    /// Adds the file at `path`. Content whose name says it is turned off is wanted off.
    pub(super) fn add(&mut self, path: &str, mut file: WantedFile) {
        let mut path = path;
        if is_managed_content_path(path) {
            let on = path.trim_end_matches(".disabled");
            if on != path {
                file.state = FileState::Off;
                path = on;
            }
        }
        self.by_folded
            .insert(fold(path, self.ignores_case), (path.to_owned(), file));
    }

    pub(super) fn checked(
        self,
    ) -> Result<BTreeMap<String, WantedFile>, PackError> {
        for folded in self.by_folded.keys() {
            for (end, _) in folded.match_indices('/') {
                if let Some((path, _)) = self.by_folded.get(&folded[..end]) {
                    return Err(PackError::FileAndFolder(path.clone()));
                }
            }
        }
        Ok(self.by_folded.into_values().collect())
    }
}

/// The Minecraft version, loader and loader version a pack asks for.
pub(crate) fn versions(
    dependencies: &HashMap<PackDependency, String>,
) -> Result<(&str, ModLoader, Option<&str>), PackError> {
    let game_version = dependencies
        .get(&PackDependency::Minecraft)
        .ok_or(PackError::NoMinecraft)?;
    let loader = [
        (PackDependency::Forge, ModLoader::Forge),
        (PackDependency::NeoForge, ModLoader::NeoForge),
        (PackDependency::FabricLoader, ModLoader::Fabric),
        (PackDependency::QuiltLoader, ModLoader::Quilt),
    ]
    .into_iter()
    .find_map(|(dependency, loader)| {
        Some((loader, dependencies.get(&dependency)?.as_str()))
    });
    Ok(match loader {
        Some((loader, version)) => (game_version, loader, Some(version)),
        None => (game_version, ModLoader::Vanilla, None),
    })
}

/// The version `wanted` of a loader for `game_version`, or its stable one when that does not exist.
pub(super) async fn loader_version(
    state: &Engine,
    game_version: &str,
    loader: ModLoader,
    wanted: &str,
    side: Side,
) -> crate::Result<Option<String>> {
    for version in [wanted, "stable"] {
        let picked = state
            .games
            .loader(game_version, loader, Some(version), side)
            .await?;
        if let Some(picked) = picked {
            return Ok(Some(picked.id));
        }
    }
    Ok(None)
}

async fn details(
    state: &Engine,
    index: &PackFormat,
    description: &CreatePackDescription,
) -> crate::Result<EditInstance> {
    let (game_version, loader, wanted) = versions(&index.dependencies)?;
    let loader_version = match wanted {
        Some(wanted) => {
            let found = loader_version(
                state,
                game_version,
                loader,
                wanted,
                Side::Client,
            )
            .await?;
            Some(found.ok_or_else(|| PackError::NoLoader {
                loader,
                game_version: game_version.to_owned(),
            })?)
        }
        None => None,
    };
    let existing =
        ::instances::get_instance(&description.instance_id, &state.pool)
            .await?
            .map(|metadata| metadata.link);
    let link = link(index, description, existing);
    let name = description.override_title.as_ref().unwrap_or(&index.name);
    Ok(EditInstance {
        install_stage: Some(InstanceInstallStage::PackInstalling),
        // A share names its instance itself.
        name: (!matches!(link, Some(InstanceLink::SharedInstance { .. })))
            .then(|| name.clone()),
        icon_path: description
            .icon
            .as_ref()
            .map(|icon| Some(icon.to_string_lossy().into_owned())),
        content_set_patch: Some(AppliedContentSetPatch {
            source_kind: link.as_ref().and_then(content_kind),
            game_version: Some(game_version.to_owned()),
            protocol_version: Some(None),
            loader: Some(loader),
            loader_version: Some(loader_version),
        }),
        link,
        ..EditInstance::default()
    })
}

/// The link the instance gets. One that belongs to a share or a server it follows stays.
fn link(
    index: &PackFormat,
    description: &CreatePackDescription,
    existing: Option<InstanceLink>,
) -> Option<InstanceLink> {
    if let Some(
        link @ (InstanceLink::ServerProject { .. }
        | InstanceLink::ServerProjectModpack { .. }
        | InstanceLink::ModrinthHosting { .. }
        | InstanceLink::SharedInstance { .. }),
    ) = existing
    {
        return Some(link);
    }
    match (&description.project_id, &description.version_id) {
        (Some(project_id), Some(version_id)) => {
            Some(InstanceLink::ModrinthModpack {
                project_id: project_id.clone(),
                version_id: version_id.clone(),
            })
        }
        _ => description.source_filename.as_ref().map(|filename| {
            InstanceLink::ImportedModpack {
                project_id: None,
                version_id: None,
                name: Some(index.name.clone()),
                version_number: Some(index.version_id.clone()),
                filename: Some(filename.clone()),
            }
        }),
    }
}

fn content_kind(link: &InstanceLink) -> Option<ContentSourceKind> {
    match link {
        InstanceLink::ModrinthModpack { .. } => {
            Some(ContentSourceKind::ModrinthModpack)
        }
        InstanceLink::ImportedModpack { .. } => {
            Some(ContentSourceKind::ImportedModpack)
        }
        InstanceLink::ServerProject { .. }
        | InstanceLink::ServerProjectModpack { .. } => {
            Some(ContentSourceKind::ServerProject)
        }
        InstanceLink::ModrinthHosting { .. } => {
            Some(ContentSourceKind::ModrinthHosting)
        }
        InstanceLink::SharedInstance { .. } => {
            Some(ContentSourceKind::SharedInstance)
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use std::io::{Cursor, Write};

    use serde_json::json;
    use zip::write::{FullFileOptions, SimpleFileOptions};

    use super::*;
    use crate::state::tests::{add_instance, engine};

    fn sha1(text: &str) -> String {
        sha1_smol::Sha1::from(text).digest().to_string()
    }

    /// A file of the index, downloaded from a place that does not exist.
    fn listed(path: &str) -> serde_json::Value {
        json!({
            "path": path, "hashes": { "sha1": sha1(path) }, "fileSize": 7,
            "downloads": ["https://cdn.modrinth.com/a.jar"],
        })
    }

    fn index(files: &[serde_json::Value]) -> String {
        json!({
            "game": "minecraft", "formatVersion": 1, "versionId": "1.2",
            "name": "A pack", "files": files,
            "dependencies": { "minecraft": "1.21.1" },
        })
        .to_string()
    }

    /// A pack with this index and these entries.
    fn pack(index: &str, entries: &[(&str, &str)]) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default();
        for (name, text) in [(INDEX, index)].iter().chain(entries) {
            writer.start_file(*name, options).unwrap();
            writer.write_all(text.as_bytes()).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    fn read_on(
        ignores_case: bool,
        pack: &[u8],
    ) -> Result<BTreeMap<String, WantedFile>, PackError> {
        let reading = Reading {
            pack: Sha512::of(pack),
            by: ContentSourceKind::ModrinthModpack,
            brings_icon: true,
            ignores_case,
        };
        reading.read(Cursor::new(pack)).map(|pack| pack.files)
    }

    fn read(pack: &[u8]) -> Result<BTreeMap<String, WantedFile>, PackError> {
        read_on(false, pack)
    }

    fn refusal(index: &str) -> String {
        read(&pack(index, &[])).unwrap_err().to_string()
    }

    fn entry(file: &WantedFile) -> &str {
        match &file.from {
            Source::Pack { entry, .. } => entry,
            from => panic!("it comes from {from:?}"),
        }
    }

    #[test]
    fn a_pack_names_its_downloads_and_the_files_inside_it() {
        let server_only = json!({
            "path": "mods/server.jar", "hashes": { "sha1": sha1("") },
            "fileSize": 1, "downloads": ["https://cdn.modrinth.com/a.jar"],
            "env": { "client": "unsupported", "server": "required" },
        });
        let bytes = pack(
            &index(&[listed("./mods/a.jar"), server_only]),
            &[
                ("icon.png", "icon"),
                ("client-overrides/options.txt", "for players"),
                ("overrides/config/", ""),
                ("overrides/options.txt", "for all"),
                ("overrides/config/a.toml", "a"),
                ("overrides\\kubejs\\a.js", "zipped by PowerShell"),
                ("server-overrides/server.properties", "motd=a"),
                ("readme.txt", "hello"),
            ],
        );
        let files = read(&bytes).unwrap();
        let paths: Vec<_> = files.keys().map(String::as_str).collect();
        assert_eq!(
            paths,
            [
                "config/a.toml",
                "icon.png",
                "kubejs/a.js",
                "mods/a.jar",
                "options.txt"
            ]
        );
        assert_eq!(entry(&files["kubejs/a.js"]), "overrides\\kubejs\\a.js");
        let options = &files["options.txt"];
        assert_eq!(entry(options), "client-overrides/options.txt");
        assert_eq!(options.sha1, sha1("for players"));
        assert_eq!(options.size, Some(11));
        assert!(matches!(
            files["mods/a.jar"].from,
            Source::Download { ref urls, .. } if urls.len() == 1
        ));
    }

    #[test]
    fn a_listed_path_never_leads_out_of_the_instance() {
        for path in [
            "../a.jar",
            "mods/../../a.jar",
            "/etc/a",
            "C:/a.jar",
            "mods\\..\\a.jar",
            "mods/a.jar:ads",
            "mods/NUL.jar",
            "mods/a.jar. ",
            "",
        ] {
            let error = read(&pack(&index(&[listed(path)]), &[])).err();
            assert!(
                matches!(&error, Some(PackError::Path(p)) if p == path),
                "{path}: {error:?}"
            );
        }
    }

    #[test]
    fn a_file_inside_the_pack_never_leads_out_of_the_instance() {
        let bytes = pack(
            &index(&[]),
            &[
                ("overrides/../out.txt", "a"),
                ("overrides//etc/passwd", "a"),
                ("overrides/C:/out.txt", "a"),
                ("client-overrides/config/../../out.txt", "a"),
                ("overrides/..\\out.txt", "a"),
                ("overrides/fine.txt", "a"),
            ],
        );
        let files = read(&bytes).unwrap();
        assert_eq!(files.keys().collect::<Vec<_>>(), ["fine.txt"]);

        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default();
        writer.start_file(INDEX, options).unwrap();
        writer.write_all(index(&[]).as_bytes()).unwrap();
        writer
            .add_symlink("overrides/config", "../../..", options)
            .unwrap();
        let bytes = writer.finish().unwrap().into_inner();
        assert!(read(&bytes).unwrap().is_empty());
    }

    #[test]
    fn a_broken_pack_says_what_is_wrong() {
        let not_a_zip = read(b"<html>not found</html>").unwrap_err();
        assert!(
            not_a_zip
                .to_string()
                .starts_with("This modpack cannot be read")
        );
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        writer
            .start_file("a.txt", SimpleFileOptions::default())
            .unwrap();
        let no_index = writer.finish().unwrap().into_inner();
        assert!(matches!(read(&no_index), Err(PackError::NoIndex)));

        assert!(refusal("{").contains("list of files is damaged"));
        assert!(refusal("{}").contains("list of files is damaged"));
        assert_eq!(
            refusal(r#"{"game":"terraria","formatVersion":1}"#),
            "This modpack is for terraria, not for Minecraft."
        );
        assert_eq!(
            refusal(r#"{"game":"minecraft","formatVersion":2}"#),
            "This modpack needs a newer version of Amberite."
        );
        let mut file = listed("mods/a.jar");
        file["downloads"] = json!(["file:///etc/passwd", "nowhere"]);
        assert_eq!(
            refusal(&index(&[file])),
            "This modpack does not say where to download \"mods/a.jar\"."
        );
        for hash in [json!({}), json!({ "sha1": "abc" })] {
            let mut file = listed("mods/a.jar");
            file["hashes"] = hash;
            assert!(refusal(&index(&[file])).contains("no valid SHA-1"));
        }
        let files = index(&[listed("config"), listed("config/a.toml")]);
        assert!(refusal(&files).contains("both as a file and as a folder"));
    }

    #[test]
    fn a_damaged_file_inside_a_pack_refuses_it_and_a_swelling_one_has_its_size()
    {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let stored = SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        writer.start_file(INDEX, stored).unwrap();
        writer.write_all(index(&[]).as_bytes()).unwrap();
        writer.start_file("overrides/a.txt", stored).unwrap();
        writer.write_all(b"the contents").unwrap();
        let mut bytes = writer.finish().unwrap().into_inner();
        let at = bytes
            .windows(12)
            .position(|part| part == b"the contents")
            .unwrap();
        bytes[at] = b'T';
        assert!(matches!(read(&bytes), Err(PackError::Archive(_))));

        let zeros = "0".repeat(8 * 1024 * 1024);
        let swells = pack(&index(&[]), &[("overrides/a.txt", &zeros)]);
        let files = read(&swells).unwrap();
        assert_eq!(files["a.txt"].size, Some(zeros.len() as u64));
    }

    #[test]
    fn a_mod_the_pack_turned_off_is_wanted_off() {
        let bytes = pack(
            &index(&[listed("mods/a.jar.disabled")]),
            &[
                ("overrides/mods/b.jar.disabled", "b"),
                ("overrides/config/c.toml.disabled", "c"),
            ],
        );
        let files = read(&bytes).unwrap();
        assert_eq!(files["mods/a.jar"].state, FileState::Off);
        assert_eq!(files["mods/b.jar"].state, FileState::Off);
        assert_eq!(
            entry(&files["mods/b.jar"]),
            "overrides/mods/b.jar.disabled"
        );
        let config = &files["config/c.toml.disabled"];
        assert_eq!(config.state, FileState::AsTheyLeftIt);
    }

    #[test]
    fn two_spellings_are_one_file_where_the_system_ignores_case() {
        let bytes = pack(
            &index(&[listed("mods/A.jar")]),
            &[("overrides/mods/a.jar", "a")],
        );
        assert_eq!(read_on(false, &bytes).unwrap().len(), 2);
        let files = read_on(true, &bytes).unwrap();
        assert_eq!(files.keys().collect::<Vec<_>>(), ["mods/a.jar"]);
        assert_eq!(entry(&files["mods/a.jar"]), "overrides/mods/a.jar");
    }

    #[test]
    fn a_name_kept_in_the_unicode_field_is_the_one_used() {
        const NAME: &str = "overrides/mods/日本語.jar";
        let mut extra = vec![1];
        extra.extend_from_slice(&0x4b8e39ef_u32.to_le_bytes());
        extra.extend_from_slice(NAME.as_bytes());
        let mut options = FullFileOptions::default();
        options.add_extra_field(0x7075, extra, false).unwrap();
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        writer
            .start_file(INDEX, SimpleFileOptions::default())
            .unwrap();
        writer.write_all(index(&[]).as_bytes()).unwrap();
        writer.start_file("abcdef", options).unwrap();
        writer.write_all(b"payload").unwrap();
        let files = read(&writer.finish().unwrap().into_inner()).unwrap();
        assert_eq!(entry(&files["mods/日本語.jar"]), NAME);
    }

    #[test]
    fn a_followed_server_or_share_keeps_its_link() {
        let index: PackFormat = serde_json::from_str(&index(&[])).unwrap();
        let description = CreatePackDescription {
            icon: None,
            override_title: None,
            project_id: Some("project".into()),
            version_id: Some("version".into()),
            instance_id: "local:a".into(),
            source_filename: None,
        };
        let shared = InstanceLink::SharedInstance {
            modpack_project_id: Some("project".into()),
            modpack_version_id: Some("version".into()),
        };
        assert!(matches!(
            link(&index, &description, Some(shared)),
            Some(InstanceLink::SharedInstance { .. })
        ));
        assert!(matches!(
            link(&index, &description, Some(InstanceLink::Unmanaged)),
            Some(InstanceLink::ModrinthModpack { .. })
        ));
    }

    #[tokio::test]
    async fn a_pack_from_a_file_gives_the_instance_its_name_and_version() {
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path().join("app")).await;
        add_instance(&engine, "local:a", "a").await;
        let bytes = pack(&index(&[]), &[("overrides/a.txt", "a")]);
        let file = dir.path().join("a.mrpack");
        std::fs::write(&file, &bytes).unwrap();
        let file = PackOnDisk {
            sha512: Sha512::of(&bytes),
            path: file,
        };
        let description = CreatePackDescription {
            icon: None,
            override_title: None,
            project_id: None,
            version_id: None,
            instance_id: "local:a".into(),
            source_filename: Some("a.mrpack".into()),
        };
        let contents = super::read(&engine, &file, &description, true);
        let contents = contents.await.unwrap();
        let wanted = super::wanted(&engine, contents, &description, false);
        let wanted = wanted.await.unwrap();
        let file = &wanted.files["a.txt"];
        assert_eq!(file.by, ContentSourceKind::ImportedModpack);
        assert!(matches!(
            file.from,
            Source::Pack { pack, .. } if pack == Sha512::of(&bytes)
        ));
        assert_eq!(wanted.replaces.placed, PLACED);
        assert_eq!(wanted.details.name.as_deref(), Some("A pack"));
        let versions = wanted.details.content_set_patch.unwrap();
        assert_eq!(versions.game_version.as_deref(), Some("1.21.1"));
        assert_eq!(versions.loader, Some(ModLoader::Vanilla));
        assert_eq!(
            versions.source_kind,
            Some(ContentSourceKind::ImportedModpack)
        );
    }
}
