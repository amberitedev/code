//! Where the versions of each mod loader are listed.

use url::Url;

use crate::Side;
use crate::folders::Folders;
use crate::meta::fabriclike::{LoaderVersion, Manifest};
use crate::meta::profile::{
    CURRENT_FABRIC_FORMAT_VERSION, CURRENT_FORGE_FORMAT_VERSION,
    CURRENT_NEOFORGE_FORMAT_VERSION, CURRENT_QUILT_FORMAT_VERSION,
    DUMMY_REPLACE_STRING,
};

/// A mod loader that is listed on launcher-meta. Paper is not one: see [`crate::paper`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Loader {
    Fabric,
    Quilt,
    Forge,
    NeoForge,
}

/// A version of a loader that can be installed, or is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PickedLoader {
    pub id: String,
    /// Where its version info is. `None` when it is no longer listed: it still starts from what is
    /// installed.
    pub url: Option<Url>,
}

impl From<&LoaderVersion> for PickedLoader {
    fn from(version: &LoaderVersion) -> Self {
        Self {
            id: version.id.clone(),
            url: Some(version.url.clone()),
        }
    }
}

/// Picks the version of a loader that `wanted` means for `game_version`: `latest`, `stable`, or one
/// version. One that `manifest` no longer lists counts while it is installed for `side`.
pub fn pick(
    manifest: &Manifest,
    folders: &Folders,
    game_version: &str,
    wanted: &str,
    side: Side,
) -> Option<PickedLoader> {
    let listed = listed_for(manifest, game_version).unwrap_or_default();
    let found = match wanted {
        "latest" => listed.first(),
        "stable" => listed
            .iter()
            .find(|version| version.stable)
            .or(listed.first()),
        id => listed.iter().find(|version| version.id == id),
    };
    if let Some(found) = found {
        return Some(found.into());
    }
    let installed = !matches!(wanted, "" | "latest" | "stable")
        && folders
            .version_info(&format!("{game_version}-{wanted}"), true, side)
            .is_file();
    installed.then(|| {
        tracing::info!(
            game_version,
            loader = wanted,
            "Using an installed loader version that is no longer listed"
        );
        PickedLoader {
            id: wanted.to_owned(),
            url: None,
        }
    })
}

fn listed_for<'a>(
    manifest: &'a Manifest,
    game_version: &str,
) -> Option<&'a [LoaderVersion]> {
    let version = manifest.game_versions.iter().find(|version| {
        version.id.replace(DUMMY_REPLACE_STRING, game_version) == game_version
    })?;
    let Some(group) = &version.version_group else {
        return Some(&version.loaders);
    };
    let group = manifest.version_groups.iter().find(|it| it.id == *group)?;
    Some(&group.loaders)
}

/// Metadata for locating and caching a loader manifest.
#[derive(Debug, Clone)]
pub struct LoaderManifestMetadata {
    /// The canonical loader name used in launcher-meta paths.
    pub loader: String,
    /// The latest manifest format version for this loader.
    pub format_version: usize,
    /// The cache key that includes the loader format version.
    pub cache_key: String,
    /// The launcher-meta path to the manifest.
    pub path: String,
}

/// Returns metadata for the latest manifest format for the provided loader.
pub fn loader_manifest_metadata(loader: &str) -> LoaderManifestMetadata {
    let format_version = current_loader_manifest_format_version(loader);
    let cache_key = format!("{loader}-v{format_version}");
    let path = format!("{loader}/v{format_version}/manifest.json");

    LoaderManifestMetadata {
        loader: loader.to_string(),
        format_version,
        cache_key,
        path,
    }
}

/// Returns loader manifest metadata from a versioned cache key.
pub fn loader_manifest_metadata_from_cache_key(
    cache_key: &str,
) -> LoaderManifestMetadata {
    if let Some((loader, format_version)) =
        cache_key.rsplit_once("-v").and_then(|(loader, version)| {
            version
                .parse::<usize>()
                .ok()
                .map(|version| (loader, version))
        })
    {
        let cache_key = format!("{loader}-v{format_version}");
        let path = format!("{loader}/v{format_version}/manifest.json");

        LoaderManifestMetadata {
            loader: loader.to_string(),
            format_version,
            cache_key,
            path,
        }
    } else {
        loader_manifest_metadata(cache_key)
    }
}

fn current_loader_manifest_format_version(loader: &str) -> usize {
    match loader {
        "fabric" => CURRENT_FABRIC_FORMAT_VERSION,
        "forge" => CURRENT_FORGE_FORMAT_VERSION,
        "quilt" => CURRENT_QUILT_FORMAT_VERSION,
        "neo" => CURRENT_NEOFORGE_FORMAT_VERSION,
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_loader_version_is_picked_from_the_list_or_from_what_is_installed() {
        let folder = tempfile::tempdir().unwrap();
        let folders = Folders::new(folder.path());
        let loader = |id: &str, stable| json!({"id": id, "url": format!("https://meta.test/{id}.json"), "stable": stable});
        let manifest: Manifest = serde_json::from_value(json!({
            "gameVersions": [
                {"id": "1.20", "stable": true, "loaders": [loader("3", false), loader("2", true), loader("1", true)]},
                {"id": "1.21", "stable": true, "loaders": [loader("5", false), loader("4", false)]},
                {"id": "1.22", "stable": true, "versionGroup": "new", "loaders": []},
            ],
            "versionGroups": [{"id": "new", "loaders": [loader("6", true)]}],
        }))
        .unwrap();
        let installed = folders.version_info("1.20-0", true, Side::Server);
        std::fs::create_dir_all(installed.parent().unwrap()).unwrap();
        std::fs::write(installed, "").unwrap();

        for (game_version, wanted, side, expected) in [
            ("1.20", "latest", Side::Client, Some("3")),
            ("1.20", "stable", Side::Client, Some("2")),
            ("1.20", "1", Side::Client, Some("1")),
            ("1.21", "stable", Side::Client, Some("5")),
            ("1.22", "latest", Side::Client, Some("6")),
            ("1.20", "0", Side::Server, Some("0")),
            ("1.20", "0", Side::Client, None),
            ("1.20", "", Side::Client, None),
            ("1.23", "latest", Side::Client, None),
        ] {
            let picked = pick(&manifest, &folders, game_version, wanted, side);
            assert_eq!(
                picked.as_ref().map(|picked| picked.id.as_str()),
                expected,
                "{game_version} {wanted}"
            );
            assert_eq!(
                picked.is_some_and(|picked| picked.url.is_none()),
                wanted == "0" && side == Side::Server
            );
        }
    }

    /// Fabric and Quilt list one dummy version that stands for all of Minecraft's.
    #[test]
    fn a_loader_for_every_version_is_picked_for_any() {
        let folders = Folders::new("");
        let manifest: Manifest = serde_json::from_value(json!({
            "gameVersions": [{"id": DUMMY_REPLACE_STRING, "stable": true, "loaders": [
                {"id": "0.16.14", "url": "https://meta.test/0.16.14.json", "stable": true},
            ]}],
        }))
        .unwrap();
        let picked =
            pick(&manifest, &folders, "1.21.1", "0.16.14", Side::Client);
        assert_eq!(picked.unwrap().id, "0.16.14");
    }
}
