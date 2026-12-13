mod operations;
mod reconciliation;
mod selection;
mod selection_compatibility;
mod storage;
mod worker;

pub(crate) use worker::PackSyncWorker;
pub use worker::queue_reconciliation;

pub(crate) use storage::reconcile_retention;

pub(super) use operations::seed_from_instance;
pub(crate) use operations::sync_new_pack;
pub use operations::{
    desync_pack, get_pack_sync_preview, list_synced_packs, remove_synced_pack,
    set_synced_pack_enabled, sync_pack, upload_synced_pack,
};
pub(crate) use reconciliation::decorate_content;
pub use reconciliation::reconcile_after_content_change;
pub(super) use reconciliation::{
    capture_resource_pack_selection_change, detach, prepare_instance_update,
    reconcile, schedule_reconciliation,
};
pub use worker::flush;

use anyhow::bail;
use engine::state::{ContentItem, InstanceMetadata, ProjectType, SyncedOption};
use engine::{ErrorKind, InvalidPack};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

rsfx::import!({ Version } from "@amberite/contracts/modrinth");

#[derive(Clone, Default, Serialize, Deserialize)]
struct PackLibrary {
    packs: BTreeMap<String, SyncedPack>,
    instances: BTreeMap<String, BTreeMap<String, PackPlacement>>,
    #[serde(default)]
    resource_pack_order: Vec<String>,
    #[serde(default)]
    resource_pack_observations: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    resource_pack_incompatible_observations: BTreeMap<String, Vec<String>>,
}

#[derive(Clone, Serialize, Deserialize)]
struct SyncedPack {
    item: ContentItem,
    sha1: String,
    blob_sha512: String,
    game_versions: Vec<String>,
    #[serde(default)]
    selected: Option<bool>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct PackPlacement {
    /// This instance supplied the pack and accepts its installed version.
    #[serde(default)]
    is_source: bool,
    path: String,
    sha1: String,
    enabled: bool,
    excluded: bool,
    suspended: bool,
    pending: bool,
    content_set_id: String,
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    resource_pack_selection_pending: bool,
    /// The pack path used by the last reconciled resourcePacks selection.
    #[serde(default)]
    resource_pack_selection_path: Option<String>,
}

#[derive(Clone, Serialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct PackSyncTarget {
    pub instance_id: String,
    pub name: String,
    pub game_version: String,
    pub compatible: bool,
    pub participating: bool,
}

#[derive(Clone, Serialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct PackSyncPreview {
    #[cfg_attr(feature = "export-ts", ts(type = "unknown"))]
    pub pack: ContentItem,
    pub instances: Vec<PackSyncTarget>,
}

fn pack_option(project_type: ProjectType) -> engine::Result<SyncedOption> {
    let option = match project_type {
        ProjectType::ResourcePack => SyncedOption::ResourcePacks,
        ProjectType::DataPack => SyncedOption::DataPacks,
        _ => bail!(ErrorKind::InvalidPack(InvalidPack::UnsupportedType)),
    };
    if !option.is_available() {
        bail!(ErrorKind::InvalidPack(InvalidPack::DataPacksDisabled));
    }
    Ok(option)
}

fn version_compatible(
    pack: &SyncedPack,
    version: &Version,
    metadata: &InstanceMetadata,
) -> bool {
    pack.item
        .project
        .as_ref()
        .is_some_and(|project| project.id == version.project_id)
        && version
            .game_versions
            .contains(&metadata.applied_content_set.game_version)
        && version.loaders.iter().any(|loader| {
            pack.item
                .project_type
                .get_loaders()
                .contains(&loader.as_str())
        })
}

fn same_path(left: &str, right: &str) -> bool {
    left.trim_end_matches(".disabled") == right.trim_end_matches(".disabled")
}

fn pack_path(pack: &SyncedPack, file_name: &str) -> String {
    format!("{}/{}", pack.item.project_type.get_folder(), file_name,)
}

/// Whether a changed content path can affect pack syncing.
pub(crate) fn is_pack_path(path: &str) -> bool {
    matches!(
        ProjectType::get_from_parent_folder(path),
        Some(ProjectType::ResourcePack | ProjectType::DataPack)
    )
}
