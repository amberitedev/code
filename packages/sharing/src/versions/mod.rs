//! A share version as the App and Core read it.

mod removed_file;

use std::collections::HashSet;

use rsfx::import;
use serde::de::DeserializeOwned;
use shared::Hash;
use shared::share_paths::is_safe_relative;

use crate::crypto;

import!({
    ExternalFile, InstanceVersion, VersionContent, VersionDownload, VersionManifest, VersionReports
} from "@amberite/contracts/backend");
pub use removed_file::{InvalidRemovedFile, RemovedFileRules, removed_path};

/// A version of a share: what the backend knows of it, and the manifest its owner wrote.
#[derive(Debug, Clone)]
pub struct SharedVersion {
    pub manifest: VersionManifest,
    pub version: i32,
    /// Its files are on the stores, so members can install it.
    pub ready: bool,
    pub download: Option<VersionDownload>,
    /// For its owner.
    pub reports: Option<VersionReports>,
}

/// A manifest no Amberite writes: the share's owner sent something else.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("the shared version is broken: {0}")]
pub struct InvalidManifest(String);

impl SharedVersion {
    /// `version` with its `manifest`, checked: the backend stores a manifest without reading it.
    pub fn read(
        version: InstanceVersion,
        manifest: &[u8],
    ) -> Result<Self, InvalidManifest> {
        let invalid = |problem: String| InvalidManifest(problem);
        let manifest = serde_json::from_slice(manifest)
            .map_err(|error| invalid(error.to_string()))?;
        let manifest = rsfx::schema::decode::<VersionManifest>(manifest)
            .map_err(|error| invalid(error.to_string()))?;
        check(&manifest)?;
        Ok(Self {
            manifest,
            version: version.version,
            ready: version.ready,
            download: version.download,
            reports: version.reports,
        })
    }

    /// Takes what the backend says of this version now.
    pub fn refresh(&mut self, version: InstanceVersion) {
        self.ready = version.ready;
        self.download = version.download;
        self.reports = version.reports;
    }
}

/// Checks what the manifest's schema cannot: every path stays inside the instance, a file that
/// needs a key has one, and the objects are the version's. A push checks its own too, so it never
/// makes a version nobody can read.
pub fn check(manifest: &VersionManifest) -> Result<(), InvalidManifest> {
    check_removed_files(&manifest.content)
        .map_err(|error| InvalidManifest(error.to_string()))?;
    let mut names = HashSet::new();
    for file in &manifest.external_files {
        let invalid =
            |problem| InvalidManifest(format!("{} {problem}", file.file_name));
        if !is_safe_relative(&file.file_name)
            || file.file_name.contains(char::is_control)
        {
            return Err(invalid("is not a path in an instance"));
        }
        if file.object_size != crypto::object_size(file.file_size)
            || u32::try_from(file.object_size).is_err()
        {
            return Err(invalid("has the wrong size"));
        }
        if file.key.is_some() == crypto::is_content_type(&file.file_type) {
            return Err(invalid("has the wrong key"));
        }
        if !names.insert((&file.file_type, &file.file_name)) {
            return Err(invalid("is listed twice"));
        }
    }
    let root = Hash::version_root(objects_of(&manifest.external_files));
    if root.to_string() != manifest.version_hash.0 {
        return Err(InvalidManifest("its files are not the ones named".into()));
    }
    Ok(())
}

/// The distinct objects of `files`, sorted by hash, each with its size.
pub fn objects_of(files: &[ExternalFile]) -> Vec<(Hash, u32)> {
    let mut objects = files
        .iter()
        .filter_map(|file| {
            let object = Hash::try_from(&file.object).ok()?;
            Some((object, u32::try_from(file.object_size).ok()?))
        })
        .collect::<Vec<_>>();
    objects.sort_unstable();
    objects.dedup();
    objects
}

/// The manifest's config files: single files the owner picked, by their path.
pub fn configs(version: &SharedVersion) -> impl Iterator<Item = &ExternalFile> {
    version
        .manifest
        .external_files
        .iter()
        .filter(|file| file.file_type == crate::rules::CONFIG_FILE_TYPE)
}

/// The modpack a version with `content` is based on, when it has one.
pub fn modpack_id(content: &VersionContent) -> Option<&str> {
    content.modpack_id.as_deref().filter(|id| !id.is_empty())
}

/// Checks the removed files, which only a version based on a modpack may list.
pub fn check_removed_files(
    content: &VersionContent,
) -> Result<(), InvalidRemovedFile> {
    let removed = &content.removed_files;
    if modpack_id(content).is_none() && !removed.is_empty() {
        return Err(InvalidRemovedFile);
    }
    removed.iter().try_for_each(RemovedFileRules::validate)
}

/// The version's loader by its name, such as `fabric`. The contract spells the loader as an inline
/// union of names, which `import!` cannot name, so it is read and written through its name.
pub fn loader_name(content: &VersionContent) -> String {
    serde_json::to_value(&content.loader)
        .ok()
        .and_then(|name| name.as_str().map(str::to_owned))
        .unwrap_or_default()
}

/// [`VersionContent::loader`] for the loader `name`, or `None` for one a share cannot run on.
pub fn loader<L: DeserializeOwned>(name: &str) -> Option<L> {
    serde_json::from_value(name.into()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn read(manifest: &Value) -> Result<SharedVersion, InvalidManifest> {
        let version = InstanceVersion {
            version: 1,
            ready: true,
            download: None,
            reports: None,
        };
        SharedVersion::read(version, manifest.to_string().as_bytes())
    }

    fn manifest(file: &Value) -> Value {
        let mut whole = json!({
            "fileName": "config/a.toml",
            "fileType": "config",
            "fileSize": 5,
            "sha1": "a".repeat(40),
            "sha256": "b".repeat(64),
            "object": "c".repeat(64),
            "objectSize": 21,
            "key": "d".repeat(64),
        });
        for (field, value) in file.as_object().unwrap() {
            whole[field] = value.clone();
        }
        json!({
            "content": {
                "modrinthIds": [],
                "modpackId": null,
                "removedFiles": [],
                "gameVersion": "1.21.1",
                "loader": "fabric",
                "loaderVersion": "",
            },
            "versionHash": Hash::version_root([(Hash([0xcc; 32]), 21)]).to_string(),
            "externalFiles": [whole],
        })
    }

    /// The backend passes a manifest on unread, so this is all that stands between an owner with
    /// a changed App and a member's disk.
    #[test]
    fn a_manifest_that_breaks_the_rules_is_refused() {
        assert!(read(&manifest(&json!({}))).is_ok());
        for broken in [
            json!({ "fileName": "../../startup/a.bat" }),
            json!({ "fileName": "config\\..\\..\\a.bat" }),
            json!({ "fileName": "/etc/passwd" }),
            json!({ "fileName": "C:/a.toml" }),
            json!({ "objectSize": 5 }),
            json!({ "fileType": "mod" }),
            json!({ "object": "e".repeat(64) }),
            json!({ "sha1": "short" }),
        ] {
            assert!(read(&manifest(&broken)).is_err(), "{broken}");
        }
        let mut twice = manifest(&json!({}));
        let file = twice["externalFiles"][0].clone();
        twice["externalFiles"].as_array_mut().unwrap().push(file);
        assert!(read(&twice).is_err());
    }
}
