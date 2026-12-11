//! A share version (the backend's `InstanceVersion`) as the App and Core read it.

mod removed_file;

use rsfx::import;
use serde::de::DeserializeOwned;

import!({ ExternalFile, InstanceVersion, VersionContent } from "@amberite/contracts/backend");
pub use removed_file::{InvalidRemovedFile, RemovedFileRules, removed_path};

/// The manifest's config files: single files the owner picked, by their path.
pub fn configs(
    version: &InstanceVersion,
) -> impl Iterator<Item = &ExternalFile> {
    version
        .manifest
        .external_files
        .iter()
        .filter(|file| file.file_type == crate::rules::CONFIG_FILE_TYPE)
}

/// The modpack the version is based on, when it has one.
pub fn modpack_id(version: &InstanceVersion) -> Option<&str> {
    version
        .manifest
        .content
        .modpack_id
        .as_deref()
        .filter(|id| !id.is_empty())
}

/// Checks the removed files, which only a version based on a modpack may list.
pub fn check_removed_files(
    version: &InstanceVersion,
) -> Result<(), InvalidRemovedFile> {
    let removed = &version.manifest.content.removed_files;
    if modpack_id(version).is_none() && !removed.is_empty() {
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
