mod adapters;
mod commands;
mod domain;
mod error;
mod model;
mod store;

pub use crate::util::content_hash::{FileHashes, hash_file};
pub use adapters::filesystem::sync_directory;
pub(crate) use adapters::filesystem::{
    remove_instance_file, validate_parent_directories, writable_copy,
};
pub use adapters::sqlite::retained_owners;
pub(crate) use adapters::sqlite::{
    instance_storage, remove_file_storage, set_file_storage, set_setting,
    setting,
};
pub(crate) use commands::PendingFileChange;
pub use domain::{
    PathError, content_file_path, file_path_on_disk, validate_instance_path,
    validate_relative,
};
pub(crate) use domain::{
    is_content_path, is_managed_content_path, normalize, relative_link,
    validate_digest,
};
pub use error::StoreError;
pub use model::StoreUsage;
pub(crate) use model::{FileChangeRequest, InstanceFileStatus};
pub use model::{FileStorageKind, InstanceFileStorage};
pub use store::ContentStore;
pub use store::{
    FileContent, GetFileResult, ReadableContent, StoredFileHandle,
};

#[cfg(windows)]
pub(crate) use adapters::filesystem::link_unavailable;
