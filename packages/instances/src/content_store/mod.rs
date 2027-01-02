mod adapters;
mod commands;
mod domain;
mod error;
mod model;
mod store;

pub use crate::content_hash::{FileHashes, hash_changed_file, hash_file};
pub use adapters::filesystem::sync_directory;
pub use adapters::filesystem::{
    remove_instance_file, validate_parent_directories, writable_copy,
};
pub use adapters::sqlite::retained_owners;
pub use adapters::sqlite::{
    instance_storage, set_file_storage, set_setting, setting,
};
pub use commands::PendingFileChange;
pub use domain::{
    PathError, content_file_path, file_path_on_disk, validate_instance_path,
    validate_relative,
};
pub use domain::{
    is_content_path, is_managed_content_path, normalize, relative_link,
    validate_digest,
};
pub use error::StoreError;
pub use model::{FileChangeRequest, InstanceFileStatus};
pub use model::{FileStorageKind, InstanceFileStorage};
pub use store::ContentStore;
pub use store::{
    FileContent, GetFileResult, ReadableContent, StoredFileHandle,
};

#[cfg(windows)]
pub use adapters::filesystem::link_unavailable;
