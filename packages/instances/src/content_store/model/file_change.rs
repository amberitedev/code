use crate::content_store::FileStorageKind;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub(in crate::content_store) struct FileState {
    pub(in crate::content_store) relative_path: String,
    pub(in crate::content_store) sha512: String,
    pub(in crate::content_store) present: bool,
    pub(in crate::content_store) storage_kind: Option<FileStorageKind>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(in crate::content_store) struct FileChangeJournal {
    pub(in crate::content_store) id: String,
    pub(in crate::content_store) instance_id: String,
    pub(in crate::content_store) instance_path: String,
    pub(in crate::content_store) before: Option<FileState>,
    pub(in crate::content_store) after: Option<FileState>,
}

use crate::content_store::StoredFileHandle;

pub struct FileChangeRequest<'a> {
    pub relative_path: &'a str,
    pub replacement: Option<&'a StoredFileHandle>,
    pub enabled: bool,
    pub legacy_path: Option<&'a str>,
    pub previous_content: Option<&'a StoredFileHandle>,
}
