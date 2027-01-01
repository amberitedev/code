//! An instance's content files and their rows: its mods, plugins and packs. Which of them to install
//! or update, [`crate::modrinth_content`] decides.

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
pub(crate) use self::embedded::{
    Embedded, infer_project_type_path, names_client_only,
};
pub(crate) use self::entries::resolve_content_scope;
pub use self::error::{ContentError, ProjectTypeError};
pub use self::hashes::{FileHashes, FileStamp};
pub(crate) use self::sync::project_type_for_file;
use super::{Icons, RunningInstances};
use crate::changes::ChangedPaths;
use crate::state::content_store::ContentStore;
use crate::state::{InstanceFolders, InstanceLocks};

pub struct ContentFiles {
    pub(crate) pool: SqliteClient,
    pub(crate) folders: InstanceFolders,
    pub(crate) content_store: Arc<ContentStore>,
    pub(crate) instance_locks: Arc<InstanceLocks>,
    pub(crate) running: Arc<dyn RunningInstances>,
    /// Hears of each file that changed, once its row did.
    pub(crate) changed_paths: PubSub<ChangedPaths>,
    pub(crate) icons: Icons,
    pub hashes: FileHashes,
    pub(crate) embedded: PersistenceStore<Embedded>,
}
