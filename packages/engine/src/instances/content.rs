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

use rsfx::persistence::PersistenceStore;
use rsfx::sql_sqlite::SqliteClient;

pub use self::change::{ContentOrigin, InstallContent};
pub(crate) use self::embedded::{
    Embedded, infer_project_type_path, names_client_only,
};
pub(crate) use self::entries::resolve_content_scope;
pub use self::error::ContentError;
pub(crate) use self::error::ProjectTypeError;
pub use self::hashes::{FileHashes, FileStamp};
pub(crate) use self::sync::project_type_for_file;
use super::Icons;
use crate::feeds::Feeds;
use crate::state::content_store::ContentStore;
use crate::state::{DirectoryInfo, InstanceLocks, ProcessManager};

pub struct ContentFiles {
    pub(crate) pool: SqliteClient,
    pub(crate) directories: DirectoryInfo,
    pub(crate) content_store: Arc<ContentStore>,
    pub(crate) instance_locks: Arc<InstanceLocks>,
    pub(crate) process_manager: Arc<ProcessManager>,
    pub(crate) feeds: Feeds,
    pub(crate) icons: Icons,
    pub hashes: FileHashes,
    pub(crate) embedded: PersistenceStore<Embedded>,
}
