//! The version info a game or a server starts from: Mojang's, with its loader's on top.

use std::path::PathBuf;

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use url::Url;

use crate::download::{DownloadError, Downloads, Existing, json, save};
use crate::folders::Folders;
use crate::loaders::PickedLoader;
use crate::meta::minecraft::{
    Download, DownloadType, Version, VersionManifest,
};
use crate::meta::profile::{
    DUMMY_REPLACE_STRING, Processor, ProfileMetadata, ServerProfile,
    SidedDataEntry,
};
use crate::{InstallError, Side};

/// Resolved launch metadata, serialized in the installed version-cache format.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedVersion {
    #[serde(flatten)]
    pub minecraft: VersionManifest,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<IndexMap<String, SidedDataEntry>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub processors: Option<Vec<Processor>>,
    /// How a Forge or NeoForge server starts, from its [`ServerProfile`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server_arguments: Option<Vec<String>>,
}

impl From<VersionManifest> for ResolvedVersion {
    fn from(minecraft: VersionManifest) -> Self {
        Self {
            minecraft,
            data: None,
            processors: None,
            server_arguments: None,
        }
    }
}

impl std::ops::Deref for ResolvedVersion {
    type Target = VersionManifest;
    fn deref(&self) -> &Self::Target {
        &self.minecraft
    }
}

impl std::ops::DerefMut for ResolvedVersion {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.minecraft
    }
}

impl ResolvedVersion {
    /// The Java it runs on.
    pub fn java_major(&self) -> u32 {
        self.java_version
            .as_ref()
            .map_or(8, |java| java.major_version)
    }

    /// One of the files Mojang publishes for it.
    pub(crate) fn file(
        &self,
        kind: DownloadType,
    ) -> Result<&Download, InstallError> {
        self.downloads
            .get(&kind)
            .ok_or_else(|| InstallError::NotPublished {
                version: self.id.to_string(),
                what: match kind {
                    DownloadType::Client => "client",
                    DownloadType::ClientMappings
                    | DownloadType::ServerMappings => "mappings",
                    DownloadType::Server | DownloadType::WindowsServer => {
                        "server"
                    }
                },
            })
    }

    /// Whether its loader installs itself with steps of its own. See [`Steps`](crate::processor::Steps).
    pub fn has_steps(&self) -> bool {
        self.processors
            .as_ref()
            .is_some_and(|steps| !steps.is_empty())
    }
}

/// Version info to load: Minecraft's, with its loader's on top.
pub struct VersionInfo<'a> {
    pub folders: &'a Folders,
    pub game: &'a Version,
    pub loader: Option<&'a PickedLoader>,
    pub side: Side,
    /// Where the [`ServerProfile`]s of Forge and NeoForge are: a link or a folder that ends in a
    /// slash, with the paths of launcher-meta below it.
    pub server_profiles: &'a str,
}

/// The name of `game` with `loader` on this computer, which its files have too.
pub fn installed_id(game: &Version, loader: Option<&PickedLoader>) -> String {
    match loader {
        Some(loader) => format!("{}-{}", game.id, loader.id),
        None => game.id.to_string(),
    }
}

impl VersionInfo<'_> {
    pub fn id(&self) -> String {
        installed_id(self.game, self.loader)
    }

    pub fn path(&self) -> PathBuf {
        self.folders
            .version_info(&self.id(), self.loader.is_some(), self.side)
    }

    /// Reads it, and downloads it first when it is not there. [`Existing::Replace`] downloads it
    /// again, unless its loader is no longer listed.
    pub async fn load(
        &self,
        downloads: &impl Downloads,
        existing: Existing,
    ) -> Result<ResolvedVersion, InstallError> {
        let path = self.path();
        let there = path.exists();
        let loader = match self.loader {
            Some(PickedLoader { id, url: None }) if !there => {
                return Err(InstallError::NoLongerListed {
                    loader: id.clone(),
                    game_version: self.game.id.to_string(),
                });
            }
            Some(PickedLoader { id, url }) => Some((id, url.as_ref())),
            None => None,
        };
        let gone = matches!(loader, Some((_, None)));
        if there && (existing == Existing::Keep || gone) {
            let read = tokio::fs::read(&path).await;
            let bytes =
                read.map_err(|error| DownloadError::disk(&path, error))?;
            return serde_json::from_slice(&bytes)
                .map_err(|source| InstallError::Json { path, source });
        }

        let id = self.id();
        tracing::info!("Downloading the version info of Minecraft {id}");
        let folder = self.folders.root();
        let mut info: ResolvedVersion =
            json(downloads, self.game.url.to_string(), folder).await?;
        if let Some((loader, Some(url))) = loader {
            let partial = json(downloads, url.to_string(), folder).await?;
            info = merge_partial_version(partial, info);
            if let Some(profile) = self.server_profile(url) {
                let server = self.read_server_profile(downloads, &profile);
                let server = server.await.map_err(|error| {
                    InstallError::ServerProfile {
                        loader: loader.clone(),
                        source: Box::new(error),
                    }
                })?;
                info = merge_server_profile(server, info);
            }
        }
        info.minecraft.id.0 = id;
        let bytes =
            serde_json::to_vec(&info).map_err(|source| InstallError::Json {
                path: path.clone(),
                source,
            })?;
        save(bytes, &path).await?;
        Ok(info)
    }

    /// Where the server profile of the loader version at `url` is, for a loader that has them.
    fn server_profile(&self, url: &Url) -> Option<String> {
        let path = url.path().trim_start_matches('/');
        (self.side == Side::Server
            && (path.starts_with("forge/") || path.starts_with("neo/")))
        .then(|| format!("{}{path}", self.server_profiles))
    }

    async fn read_server_profile(
        &self,
        downloads: &impl Downloads,
        place: &str,
    ) -> Result<ServerProfile, InstallError> {
        if place.starts_with("https://") || place.starts_with("http://") {
            return json(downloads, place.to_owned(), self.folders.root())
                .await;
        }
        let path = PathBuf::from(place);
        let read = tokio::fs::read(&path).await;
        let bytes = read.map_err(|error| DownloadError::disk(&path, error))?;
        serde_json::from_slice(&bytes)
            .map_err(|source| InstallError::Json { path, source })
    }
}

/// `version`, if it is plainly one: letters, digits, dots and dashes, starting with a letter or
/// digit, with no `..`. Versions go into links and paths.
pub(crate) fn checked(version: &str) -> Result<&str, InstallError> {
    let plain = version.len() <= 64
        && version.starts_with(|c: char| c.is_ascii_alphanumeric())
        && !version.contains("..")
        && version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'));
    if plain {
        Ok(version)
    } else {
        Err(InstallError::NotAVersion(version.to_owned()))
    }
}

fn merge_partial_version(
    partial: ProfileMetadata,
    mut resolved: ResolvedVersion,
) -> ResolvedVersion {
    let version = &mut resolved.minecraft;
    let game_version = version.id.0.clone();
    let replacement = DUMMY_REPLACE_STRING;
    version.libraries.retain(|library| {
        let artifact = library.name.rsplit_once(':').map(|item| item.0);
        !partial.libraries.iter().any(|target| {
            target.include_in_classpath
                && artifact.is_some()
                && target.name.rsplit_once(':').map(|item| item.0) == artifact
        })
    });
    version.libraries.extend(partial.libraries);
    for library in &mut version.libraries {
        library.name = library.name.replace(replacement, &game_version);
    }
    if let Some(arguments) = partial.arguments {
        let merged = version.arguments.get_or_insert_default();
        for (kind, arguments) in arguments {
            merged.entry(kind).or_default().extend(arguments);
        }
    }
    version.id.0 = partial.id.replace(replacement, &game_version);
    if let Some(main_class) = partial.main_class {
        version.main_class = main_class;
    }
    version.minecraft_arguments = partial.minecraft_arguments;
    version.release_time = partial.release_time;
    version.time = partial.time;
    version.ty = partial.ty;
    resolved.data = partial.data;
    resolved.processors = partial.processors;
    resolved
}

/// Layers a server profile over a resolved Forge or NeoForge version.
fn merge_server_profile(
    server: ServerProfile,
    mut resolved: ResolvedVersion,
) -> ResolvedVersion {
    for library in server.libraries {
        if !resolved
            .minecraft
            .libraries
            .iter()
            .any(|known| known.name == library.name)
        {
            resolved.minecraft.libraries.push(library);
        }
    }
    resolved.processors = Some(server.processors);
    resolved.server_arguments = Some(server.arguments);
    resolved
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_plain_version_goes_into_a_link_or_path() {
        for good in [
            "47.2.0",
            "1.20.1-47.2.0",
            "21.1.77",
            "20.2.3-beta",
            "24w14a",
        ] {
            assert!(checked(good).is_ok(), "{good}");
        }
        for bad in [
            "47.2.0?x=/../../../../pwn",
            "..",
            "../47.2.0",
            "47.2.0/../x",
            r"47.2.0\x",
            ".hidden",
            "",
            "47 2",
        ] {
            assert!(checked(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_server_profile_replaces_what_the_installer_did() {
        let resolved: ResolvedVersion = serde_json::from_value(serde_json::json!({
            "assetIndex": {"id": "17", "sha1": "0000000000000000000000000000000000000000", "size": 1, "totalSize": 1, "url": "https://piston-meta.mojang.com/17.json"},
            "assets": "17",
            "downloads": {},
            "id": "1.20.1-47.1.106",
            "libraries": [{"name": "org.ow2.asm:asm:9.5"}],
            "mainClass": "cpw.mods.bootstraplauncher.BootstrapLauncher",
            "minimumLauncherVersion": 21,
            "releaseTime": "2023-06-12T00:00:00Z",
            "time": "2023-06-12T00:00:00Z",
            "type": "release",
            "processors": [
                {"jar": "a:extract:1", "classpath": [], "args": ["--archive", "{INSTALLER}"], "sides": ["server"]},
                {"jar": "a:patch:1", "classpath": [], "args": ["--output", "{PATCHED}"]}
            ]
        }))
        .unwrap();
        let server: ServerProfile = serde_json::from_value(serde_json::json!({
            "arguments": ["-p", "${library_directory}/a.jar"],
            "libraries": [
                {"name": "org.ow2.asm:asm:9.5", "url": "https://libraries.minecraft.net/"},
                {"name": "net.minecraft:server:1.20.1", "url": "https://libraries.minecraft.net/"}
            ],
            "processors": [
                {"jar": "a:patch:1", "classpath": [], "args": ["--output", "{PATCHED}"]}
            ]
        }))
        .unwrap();
        let merged = merge_server_profile(server, resolved);
        assert_eq!(
            merged
                .processors
                .unwrap()
                .iter()
                .map(|processor| processor.jar.as_str())
                .collect::<Vec<_>>(),
            ["a:patch:1"]
        );
        assert_eq!(
            merged
                .minecraft
                .libraries
                .iter()
                .map(|library| library.name.as_str())
                .collect::<Vec<_>>(),
            ["org.ow2.asm:asm:9.5", "net.minecraft:server:1.20.1"]
        );
        assert_eq!(
            merged.server_arguments.unwrap(),
            ["-p", "${library_directory}/a.jar"]
        );
    }
}
