//! Makes, edits and deletes instances.

mod create;
mod edit;
mod error;
mod remove;

use std::sync::Arc;

use futures::future::BoxFuture;
use rsfx::sql_sqlite::SqliteClient;

pub use self::create::{CreateInstance, Lookups};
pub use self::edit::{
    AppliedContentSetPatch, EditInstance, InstanceLaunchOverridesPatch,
    ServerConfigPatch,
};
pub(crate) use self::edit::{check_edit, write_edit};
pub use self::error::InstanceError;
use crate::content_store::ContentStore;
use crate::instance_locks::InstanceLocks;
use crate::{Instance, InstanceFolders};

/// Which instances run now, in or outside this program.
pub trait RunningInstances: Send + Sync {
    /// Whether the instance runs. Where that cannot be found out, it may, so the answer is yes.
    fn is_running(&self, instance_id: &str) -> bool;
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
/// [`crate::get_instance`] and [`crate::list_instances`].
pub struct Instances {
    pub pool: SqliteClient,
    pub folders: InstanceFolders,
    pub store: Arc<ContentStore>,
    pub locks: Arc<InstanceLocks>,
    pub running: Arc<dyn RunningInstances>,
    pub host: Arc<dyn InstanceHost>,
}
