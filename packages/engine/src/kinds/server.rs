//! A Minecraft server, on a Core.

use futures::future::BoxFuture;

use super::{BadPath, FileGuard, Kind, Refusal};
use ::instances::server_files;
use copal_files::Folder;
use rsfx::sql_sqlite::SqliteClient;

pub(super) struct Server;

impl Kind for Server {
    fn is_played(&self) -> bool {
        false
    }

    /// A path names the same file on every OS ([`copal_files::clean`]).
    fn file_path(&self, path: &str) -> Result<Option<String>, BadPath> {
        copal_files::from_api(path).map_err(|_| BadPath)
    }

    fn file_guard<'a>(
        &'a self,
        _pool: &'a SqliteClient,
        _instance_id: &'a str,
        folder: &'a Folder,
    ) -> BoxFuture<'a, crate::Result<Box<dyn FileGuard>>> {
        let level = server_files::level_name(folder);
        Box::pin(
            async move { Ok(Box::new(Owned { level }) as Box<dyn FileGuard>) },
        )
    }

    fn holds_store_files(&self) -> bool {
        false
    }
}

/// A server's own files ([`server_files::is_server_owned`]) are never replaced by an upload, unpacking
/// or a zip; an explicit edit may change them.
struct Owned {
    level: String,
}

impl FileGuard for Owned {
    fn edit(&self, _folder: &Folder, _path: &str) -> Result<(), Refusal> {
        Ok(())
    }

    fn keeps(&self, folder: &Folder, path: &str) -> bool {
        server_files::is_server_owned(path, &self.level) && folder.exists(path)
    }
}
