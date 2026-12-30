//! An instance's parts, each a service that holds only what it uses.

pub mod content;
pub mod content_groups;
mod create;
pub mod diagnostics;
mod edit;
mod error;
pub mod files;
mod icons;
pub mod links;
mod remove;
pub mod worlds;

use std::sync::Arc;

use rsfx::sql_sqlite::SqliteClient;

pub use self::create::CreateInstance;
pub(crate) use self::create::Lookups;
pub use self::edit::{
    AppliedContentSetPatch, EditInstance, InstanceLaunchOverridesPatch,
    ServerConfigPatch,
};
pub use self::error::InstanceError;
pub(crate) use self::icons::{IconError, Icons};
use crate::state::content_store::ContentStore;
use crate::state::instances::watcher::FileWatcher;
use crate::state::{
    InstanceFolders, InstanceHooks, InstanceLocks, ProcessManager,
};

/// Makes, edits and deletes instances. Reading them needs only the database:
/// [`crate::state::get_instance`] and [`crate::state::list_instances`].
pub struct Instances {
    pub(crate) pool: SqliteClient,
    pub(crate) folders: InstanceFolders,
    pub(crate) store: Arc<ContentStore>,
    pub(crate) locks: Arc<InstanceLocks>,
    pub(crate) watcher: Arc<FileWatcher>,
    pub(crate) processes: Arc<ProcessManager>,
    pub(crate) hooks: Arc<dyn InstanceHooks>,
}
