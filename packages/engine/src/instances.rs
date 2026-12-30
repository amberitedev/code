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
use crate::access::BoxFuture;
use crate::state::content_store::ContentStore;
use crate::state::{Instance, InstanceFolders, InstanceLocks};

/// Which instances run now, in or outside this program.
pub trait RunningInstances: Send + Sync {
    /// Whether the instance runs. Where that cannot be found out, it may, so the answer is yes.
    fn is_running<'a>(&'a self, instance_id: &'a str) -> BoxFuture<'a, bool>;
}

/// What the program does around its instances' changes.
pub trait InstanceHost: Send + Sync {
    /// Follows what changes in the instance's folder, which exists now.
    fn watch<'a>(&'a self, instance: &'a Instance) -> BoxFuture<'a, ()>;

    /// Lets go of the instance's folder, which is about to be deleted.
    fn unwatch<'a>(&'a self, instance: &'a Instance) -> BoxFuture<'a, ()>;

    /// Held while an instance's folder is deleted.
    fn removing<'a>(&'a self) -> BoxFuture<'a, Box<dyn Send + 'a>>;

    /// Whether the task that asks is an install, which may change the instance it installs.
    fn is_install(&self) -> bool;
}

/// Makes, edits and deletes instances. Reading them needs only the database:
/// [`crate::state::get_instance`] and [`crate::state::list_instances`].
pub struct Instances {
    pub(crate) pool: SqliteClient,
    pub(crate) folders: InstanceFolders,
    pub(crate) store: Arc<ContentStore>,
    pub(crate) locks: Arc<InstanceLocks>,
    pub(crate) running: Arc<dyn RunningInstances>,
    pub(crate) host: Arc<dyn InstanceHost>,
}
