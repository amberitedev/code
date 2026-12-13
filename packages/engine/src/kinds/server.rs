//! A Minecraft server, on a Core.

use futures::future::BoxFuture;
use tokio::sync::MutexGuard;

use super::{BadPath, FileGuard, Kind, Refusal};
use crate::{
    Engine,
    sandbox::{self, Folder},
};

pub(super) struct Server;

impl Kind for Server {
    fn is_played(&self) -> bool {
        false
    }

    /// A path names the same file on every OS ([`sandbox::clean`]).
    fn file_path(&self, path: &str) -> Result<Option<String>, BadPath> {
        sandbox::from_api(path).map_err(|_| BadPath)
    }

    fn file_guard<'a>(
        &'a self,
        _engine: &'a Engine,
        _instance_id: &'a str,
        folder: &'a Folder,
    ) -> BoxFuture<'a, crate::Result<Box<dyn FileGuard>>> {
        let level = folder.level_name();
        Box::pin(
            async move { Ok(Box::new(Owned { level }) as Box<dyn FileGuard>) },
        )
    }

    fn file_lock<'a>(
        &'a self,
        _engine: &'a Engine,
    ) -> BoxFuture<'a, Option<MutexGuard<'a, ()>>> {
        Box::pin(async { None })
    }
}

/// A server's own files ([`sandbox::is_server_owned`]) are never replaced by an upload, unpacking
/// or a zip; an explicit edit may change them.
struct Owned {
    level: String,
}

impl FileGuard for Owned {
    fn edit(&self, _folder: &Folder, _path: &str) -> Result<(), Refusal> {
        Ok(())
    }

    fn keeps(&self, folder: &Folder, path: &str) -> bool {
        sandbox::is_server_owned(path, &self.level) && folder.exists(path)
    }
}
