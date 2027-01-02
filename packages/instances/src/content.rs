//! An instance's content files and their rows: its mods, plugins and packs. The engine decides
//! which of them to install or update.

mod add;
mod change;
mod embedded;
mod entries;
mod error;
mod hashes;
mod sync;

use std::sync::Arc;

use rsfx::PubSub;
use rsfx::persistence::PersistenceStore;
use rsfx::sql_sqlite::SqliteClient;

pub use self::change::{ContentOrigin, InstallContent};
pub use self::embedded::{
    Embedded, infer_project_type_path, names_client_only,
};
pub use self::entries::resolve_content_scope;
pub use self::error::{ContentError, ProjectTypeError};
pub use self::hashes::{FileHashes, FileStamp};
pub use self::sync::project_type_for_file;
use crate::changes::ChangedPaths;
use crate::content_store::ContentStore;
use crate::icons::Icons;
use crate::instances::RunningInstances;
use crate::{InstanceFolders, InstanceLocks};

pub struct ContentFiles {
    pub pool: SqliteClient,
    pub folders: InstanceFolders,
    pub content_store: Arc<ContentStore>,
    pub instance_locks: Arc<InstanceLocks>,
    pub running: Arc<dyn RunningInstances>,
    /// Hears of each file that changed, once its row did.
    pub changed_paths: PubSub<ChangedPaths>,
    pub icons: Icons,
    pub hashes: FileHashes,
    pub embedded: PersistenceStore<Embedded>,
}
