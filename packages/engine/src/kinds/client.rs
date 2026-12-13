//! A player's instance, in the App.

use futures::future::BoxFuture;
use tokio::sync::MutexGuard;

use super::{BadPath, FileGuard, Kind, Refusal};
use crate::{
    Engine, api::instance::ManagedPaths, sandbox::Folder,
    state::content_store::validate_relative,
};

pub(super) struct Client;

impl Kind for Client {
    fn is_played(&self) -> bool {
        true
    }

    /// Any name the player's own OS takes.
    fn file_path(&self, path: &str) -> Result<Option<String>, BadPath> {
        let trimmed = path.trim_start_matches('/').trim_end_matches('/');
        if trimmed.is_empty() {
            return Ok(None);
        }
        validate_relative(trimmed)
            .map(|()| Some(trimmed.to_owned()))
            .map_err(|_| BadPath)
    }

    fn file_guard<'a>(
        &'a self,
        engine: &'a Engine,
        instance_id: &'a str,
        _folder: &'a Folder,
    ) -> BoxFuture<'a, crate::Result<Box<dyn FileGuard>>> {
        Box::pin(async move {
            let managed = ManagedPaths::load(engine, instance_id).await?;
            Ok(Box::new(Content(managed)) as Box<dyn FileGuard>)
        })
    }

    /// The content store's, which launches and content changes hold.
    fn file_lock<'a>(
        &'a self,
        engine: &'a Engine,
    ) -> BoxFuture<'a, Option<MutexGuard<'a, ()>>> {
        Box::pin(
            async move { Some(engine.content_store.files_lock.lock().await) },
        )
    }
}

/// `mods/` and managed content belong to the Content tab, since its files are links into the
/// content store, and a link in the instance is refused, not replaced.
struct Content(ManagedPaths);

impl FileGuard for Content {
    fn edit(&self, folder: &Folder, path: &str) -> Result<(), Refusal> {
        if self.0.ensure_writable(path).is_err() {
            return Err(Refusal::ManagedByContent);
        }
        if folder
            .metadata(path)
            .is_ok_and(|meta| meta.file_type().is_symlink())
        {
            return Err(Refusal::Link);
        }
        Ok(())
    }

    fn keeps(&self, _folder: &Folder, _path: &str) -> bool {
        false
    }
}
