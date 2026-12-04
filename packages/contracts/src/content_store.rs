//! The engine's content store, which the App and a Core both report: the mods, packs, game files
//! and Java their instances link to. Bytes throughout.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct StoreUsage {
    /// What the store takes on disk, each file once, game files and Java included.
    pub unique_bytes: u64,
    /// Files more than one instance links to.
    pub shared_bytes: u64,
    /// Files no instance uses, which cleanup deletes.
    pub unused_cache_bytes: u64,
    /// What linking saves over a copy in every instance.
    pub estimated_saved_bytes: u64,
    /// Files copied into an instance because they could not be linked.
    pub private_copy_bytes: u64,
    pub object_count: usize,
    pub damaged_objects: usize,
    /// How much unused files may take before cleanup deletes the oldest.
    pub cache_limit_bytes: u64,
}
