mod file_change;
mod instance_file;
mod storage;

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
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
pub(crate) use file_change::FileChangeRequest;
pub(in crate::state::content_store) use file_change::{
    FileChangeJournal, FileState,
};
pub(crate) use instance_file::InstanceFileStatus;
pub(in crate::state::content_store) use instance_file::InstancePathContent;
pub use storage::{FileStorageKind, InstanceFileStorage, StoredFileStatus};
