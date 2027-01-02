//! The version info a game or a server starts from: Mojang's, with its loader's on top.

use std::path::{Path, PathBuf};

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use url::Url;

use crate::download::{DownloadError, Downloads, Existing, json, save};
use crate::folders::Folders;
use crate::installer::installers;
use crate::loaders::{Loader, PickedLoader};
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
    pub server_profiles: ServerProfileSource<'a>,
}

/// Where the [`ServerProfile`]s of Forge and NeoForge come from. A link ends in a slash, and has the
/// profiles below it at launcher-meta's paths.
#[derive(Clone, Copy, Debug)]
pub enum ServerProfileSource<'a> {
    /// The profiles that `server-meta` made, at this link.
    MetaUrl(&'a str),
    /// The loader's own installer. It needs no one to publish profiles, and downloads more.
    DirectInstaller,
    /// The link, or the installer when the link does not have the profile or does not answer.
    MetaWithFallback(&'a str),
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
            let partial: ProfileMetadata =
                json(downloads, url.to_string(), folder).await?;
            let server = match forgelike(url) {
                Some((kind, path)) if self.side == Side::Server => {
                    let build = Build {
                        loader: kind,
                        id: loader,
                        path,
                        profile: &partial,
                        vanilla: &info.minecraft,
                    };
                    let server =
                        self.server_profiles.get(downloads, &build, folder);
                    Some(server.await.map_err(|error| {
                        InstallError::ServerProfile {
                            loader: loader.clone(),
                            source: Box::new(error),
                        }
                    })?)
                }
                _ => None,
            };
            info = merge_partial_version(partial, info);
            if let Some(server) = server {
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
}

/// The loader version at the launcher-meta link `url`, when it has server profiles, and its path.
fn forgelike(url: &Url) -> Option<(Loader, &str)> {
    let path = url.path().trim_start_matches('/');
    let loader = match path.split_once('/')?.0 {
        "forge" => Loader::Forge,
        "neo" => Loader::NeoForge,
        _ => return None,
    };
    Some((loader, path))
}

/// A build of Forge or NeoForge to get the server profile of.
struct Build<'a> {
    loader: Loader,
    id: &'a str,
    /// launcher-meta's path of it.
    path: &'a str,
    profile: &'a ProfileMetadata,
    vanilla: &'a VersionManifest,
}

impl ServerProfileSource<'_> {
    async fn get(
        self,
        downloads: &impl Downloads,
        build: &Build<'_>,
        folder: &Path,
    ) -> Result<ServerProfile, InstallError> {
        let (Self::MetaUrl(base) | Self::MetaWithFallback(base)) = self else {
            return read_installer(downloads, build, folder).await;
        };
        let published =
            json(downloads, format!("{base}{}", build.path), folder).await;
        match (self, published) {
            (
                Self::MetaWithFallback(_),
                Err(InstallError::Download(
                    error @ (DownloadError::NoAnswer { .. }
                    | DownloadError::NotFound { .. }),
                )),
            ) => {
                tracing::warn!(
                    "Reading the installer of loader version {}, because its server profile is not available: {error}",
                    build.id
                );
                read_installer(downloads, build, folder).await
            }
            (_, published) => published,
        }
    }
}

async fn read_installer(
    downloads: &impl Downloads,
    build: &Build<'_>,
    folder: &Path,
) -> Result<ServerProfile, InstallError> {
    installers(downloads, build.loader, folder)
        .await?
        .get(build.id)
        .ok_or_else(|| InstallError::NoInstaller(build.id.to_owned()))?
        .server_profile(downloads, build.profile, build.vanilla, folder)
        .await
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
