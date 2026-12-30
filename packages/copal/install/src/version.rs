//! The version info a game or a server starts from: Mojang's, with its loader's on top.

use crate::InstallError;
use crate::meta::minecraft::VersionManifest;
use crate::meta::profile::{
    DUMMY_REPLACE_STRING, Processor, ProfileMetadata, ServerProfile,
    SidedDataEntry,
};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};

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

pub fn merge_partial_version(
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
pub fn merge_server_profile(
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
