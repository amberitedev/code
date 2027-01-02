//! Where the versions of each mod loader are listed.

use derive_more::Display;
use url::Url;

use crate::Side;
use crate::folders::Folders;
use crate::meta::fabriclike::{LoaderVersion, Manifest};
use crate::meta::profile::{
    CURRENT_FABRIC_FORMAT_VERSION, CURRENT_FORGE_FORMAT_VERSION,
    CURRENT_NEOFORGE_FORMAT_VERSION, CURRENT_QUILT_FORMAT_VERSION,
    DUMMY_REPLACE_STRING,
};
use crate::version::installed_id;

/// A mod loader that is listed on launcher-meta. Paper is not one: see [`crate::paper`].
#[derive(Clone, Copy, Debug, Display, PartialEq, Eq)]
pub enum Loader {
    #[display("fabric")]
    Fabric,
    #[display("quilt")]
    Quilt,
    #[display("forge")]
    Forge,
    #[display("neoforge")]
    NeoForge,
}

/// A version of a loader that can be installed, or is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PickedLoader {
    pub loader: Loader,
    pub id: String,
    /// Where its version info is. `None` when it is no longer listed: it still starts from what is
    /// installed.
    pub url: Option<Url>,
}

/// Picks the version of `loader` that `wanted` means for `game_version`: `latest`, `stable`, or one
/// version. One that its `manifest` no longer lists counts while it is installed for `side`.
pub fn pick(
    manifest: &Manifest,
    folders: &Folders,
    game_version: &str,
    loader: Loader,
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
        return Some(PickedLoader {
            loader,
            id: found.id.clone(),
            url: Some(found.url.clone()),
        });
    }
    let installed = !matches!(wanted, "" | "latest" | "stable")
        && folders
            .version_info(
                &installed_id(game_version, Some((loader, wanted))),
                true,
                side,
            )
            .is_file();
    installed.then(|| {
        tracing::info!(
            game_version,
            %loader,
            version = wanted,
            "Using an installed loader version that is no longer listed"
        );
        PickedLoader {
            loader,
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
        let version = |id: &str, stable| json!({"id": id, "url": format!("https://meta.test/{id}.json"), "stable": stable});
        let manifest: Manifest = serde_json::from_value(json!({
            "gameVersions": [
                {"id": "1.20", "stable": true, "loaders": [version("3", false), version("2", true), version("1", true)]},
                {"id": "1.21", "stable": true, "loaders": [version("5", false), version("4", false)]},
                {"id": "1.22", "stable": true, "versionGroup": "new", "loaders": []},
            ],
            "versionGroups": [{"id": "new", "loaders": [version("6", true)]}],
        }))
        .unwrap();
        let installed =
            folders.version_info("1.20-forge-0", true, Side::Server);
        std::fs::create_dir_all(installed.parent().unwrap()).unwrap();
        std::fs::write(installed, "").unwrap();

        let (forge, neo) = (Loader::Forge, Loader::NeoForge);
        for (game_version, loader, wanted, side, expected) in [
            ("1.20", forge, "latest", Side::Client, Some("3")),
            ("1.20", forge, "stable", Side::Client, Some("2")),
            ("1.20", forge, "1", Side::Client, Some("1")),
            ("1.21", forge, "stable", Side::Client, Some("5")),
            ("1.22", forge, "latest", Side::Client, Some("6")),
            ("1.20", forge, "0", Side::Server, Some("0")),
            ("1.20", neo, "0", Side::Server, None),
            ("1.20", forge, "0", Side::Client, None),
            ("1.20", forge, "", Side::Client, None),
            ("1.23", forge, "latest", Side::Client, None),
        ] {
            let picked =
                pick(&manifest, &folders, game_version, loader, wanted, side);
            assert_eq!(
                picked.as_ref().map(|picked| picked.id.as_str()),
                expected,
                "{game_version} {loader} {wanted}"
            );
            assert_eq!(
                picked.is_some_and(|picked| picked.url.is_none()),
                wanted == "0" && expected.is_some()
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
        let picked = pick(
            &manifest,
            &folders,
            "1.21.1",
            Loader::Fabric,
            "0.16.14",
            Side::Client,
        );
        assert_eq!(picked.unwrap().id, "0.16.14");
    }
}
