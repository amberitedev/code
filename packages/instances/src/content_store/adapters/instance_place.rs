use super::verified_files::{VerifiedFiles, hash_open};
use crate::content_store::StoreError;
use crate::content_store::model::InstancePathContent;
use crate::io;
use cap_std::fs::Metadata;
use copal_files::Folder;
use std::fs::File;
use std::io::ErrorKind;
use std::sync::Arc;

/// Where one file of an instance goes. The game or server can put a link, a pipe or a folder there,
/// or in place of a folder above it, at any moment: each step starts again from a handle on the
/// folder of all instances, and follows none of them.
pub(crate) struct InstancePlace {
    pub(in crate::content_store) folder: Arc<Folder>,
    /// From the folder of all instances.
    pub(in crate::content_store) path: String,
}

impl InstancePlace {
    async fn blocking<T: Send + 'static>(
        &self,
        work: impl FnOnce(&Folder, &str) -> std::io::Result<T> + Send + 'static,
    ) -> std::io::Result<T> {
        let (folder, path) = (Arc::clone(&self.folder), self.path.clone());
        tokio::task::spawn_blocking(move || work(&folder, &path)).await?
    }

    /// What is here, a link as a link.
    pub(crate) async fn metadata(&self) -> std::io::Result<Option<Metadata>> {
        self.blocking(|folder, path| match folder.metadata(path) {
            Ok(metadata) => Ok(Some(metadata)),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        })
        .await
    }

    /// Opens the plain file here. Anything else is an error.
    pub(crate) async fn open(&self) -> std::io::Result<File> {
        self.blocking(|folder, path| {
            let file = folder.open_file(path)?.ok_or(ErrorKind::NotFound)?;
            Ok(file.into_std())
        })
        .await
    }

    /// What is here. A file over `most` bytes is a conflict, and is not read.
    pub(crate) async fn content(
        &self,
        most: u64,
    ) -> std::io::Result<InstancePathContent> {
        self.hashed(most, |_, file, size| Ok(hash_open(file, size, &|_| {})?.0))
            .await
    }

    /// Like [`content`](Self::content), but reads a file only when it changed.
    pub(in crate::content_store) async fn content_cached(
        &self,
        most: u64,
        verified: &VerifiedFiles,
    ) -> std::io::Result<InstancePathContent> {
        let verified = verified.clone();
        self.hashed(most, move |path, file, size| {
            verified.hash(path, file, size, &|_| {})
        })
        .await
    }

    async fn hashed(
        &self,
        most: u64,
        hash: impl FnOnce(&str, &mut File, u64) -> std::io::Result<String>
        + Send
        + 'static,
    ) -> std::io::Result<InstancePathContent> {
        self.blocking(move |folder, path| match folder.open_file(path) {
            Ok(Some(file)) => {
                let size = file.metadata()?.len();
                if size > most {
                    return Ok(InstancePathContent::Conflict);
                }
                hash(path, &mut file.into_std(), size)
                    .map(InstancePathContent::File)
            }
            Ok(None) => Ok(InstancePathContent::Missing),
            Err(error) if error.kind() == ErrorKind::InvalidInput => {
                Ok(InstancePathContent::Conflict)
            }
            Err(error) => Err(error),
        })
        .await
    }

    /// Moves the file to `target`, unless something is there.
    pub(in crate::content_store) async fn move_to(
        &self,
        target: &Self,
    ) -> Result<(), StoreError> {
        let metadata = self.metadata().await?.ok_or_else(not_found)?;
        if metadata.is_dir() {
            return Err(StoreError::NotAFile(
                "refusing to move a directory as content",
            ));
        }
        if target.metadata().await?.is_some() {
            return Err(StoreError::DestinationExists);
        }
        self.replace(target).await
    }

    /// Moves what is here to `target`, over what is there. On this task: after a cancel another
    /// thread would still do it, while the undo runs.
    pub(crate) async fn replace(
        &self,
        target: &Self,
    ) -> Result<(), StoreError> {
        io::before_change();
        self.folder.rename(&self.path, &target.path)?;
        self.sync().await?;
        target.sync().await
    }

    /// Removes the file or link. On this task, like [`replace`](Self::replace).
    pub(in crate::content_store) async fn remove(
        &self,
    ) -> Result<(), StoreError> {
        let metadata = self.metadata().await?.ok_or_else(not_found)?;
        if metadata.is_dir() {
            return Err(StoreError::NotAFile(
                "refusing to remove a directory as content",
            ));
        }
        io::before_change();
        let (folder, name) = self
            .path
            .rsplit_once('/')
            .ok_or(StoreError::Broken("content is in no folder"))?;
        // Not `Folder::remove`, which would empty a folder put here since.
        self.folder.open_dir(Some(folder))?.remove_file(name)?;
        self.sync().await
    }

    async fn sync(&self) -> Result<(), StoreError> {
        Ok(self.blocking(Folder::sync_beside).await?)
    }
}

fn not_found() -> std::io::Error {
    ErrorKind::NotFound.into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn place(root: &Path, path: &str) -> InstancePlace {
        InstancePlace {
            folder: Arc::new(Folder::open(root).unwrap()),
            path: path.to_owned(),
        }
    }

    #[tokio::test]
    async fn a_file_is_moved_and_removed_but_nothing_else_is() {
        let dir = tempfile::tempdir().unwrap();
        let mods = dir.path().join("mine/mods");
        std::fs::create_dir_all(mods.join("folder.jar")).unwrap();
        std::fs::write(mods.join("a.jar"), "a").unwrap();
        std::fs::write(mods.join("b.jar"), "b").unwrap();
        let at = |name| place(dir.path(), &format!("mine/mods/{name}"));

        let error = at("a.jar").move_to(&at("b.jar")).await.unwrap_err();
        assert!(matches!(error, StoreError::DestinationExists));
        let error = at("folder.jar").remove().await.unwrap_err();
        assert!(matches!(error, StoreError::NotAFile(_)));

        at("a.jar").move_to(&at("a.jar.disabled")).await.unwrap();
        assert!(at("a.jar").metadata().await.unwrap().is_none());
        at("a.jar.disabled").remove().await.unwrap();
        at("b.jar").remove().await.unwrap();
        let left = std::fs::read_dir(mods).unwrap().count();
        assert_eq!(left, 1, "only the folder");
    }

    // Windows gives the file its room at once.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_file_larger_than_the_mod_is_not_read() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("mine")).unwrap();
        // It takes no room on disk. Read, it takes minutes.
        let file = File::create(dir.path().join("mine/a.jar")).unwrap();
        file.set_len(1 << 40).unwrap();
        let place = place(dir.path(), "mine/a.jar");

        let content = place.content(1 << 20).await.unwrap();
        assert!(matches!(content, InstancePathContent::Conflict));
        let error = place.folder.sha1("mine/a.jar").unwrap_err();
        assert_eq!(error.kind(), ErrorKind::FileTooLarge);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_link_or_a_pipe_the_game_put_there_is_not_followed() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let mine = dir.path().join("mine");
        std::fs::create_dir_all(mine.join("mods")).unwrap();
        std::fs::write(mine.join("mods/a.jar"), "a").unwrap();
        std::fs::write(outside.path().join("a.jar"), "a").unwrap();
        let inside = place(dir.path(), "mine/mods/a.jar");
        let linked = place(dir.path(), "mine/plugins/a.jar");
        // After both places were made, as the game would.
        std::os::unix::fs::symlink(outside.path(), mine.join("plugins"))
            .unwrap();

        let content = linked.content(1).await.unwrap();
        assert!(matches!(content, InstancePathContent::Conflict));
        linked.remove().await.unwrap_err();
        linked.move_to(&inside).await.unwrap_err();
        inside.move_to(&linked).await.unwrap_err();
        inside.replace(&linked).await.unwrap_err();
        assert!(mine.join("mods/a.jar").is_file());
        assert!(outside.path().join("a.jar").is_file());

        let pipe = mine.join("mods/pipe.jar");
        let made = std::process::Command::new("mkfifo").arg(&pipe).status();
        assert!(made.unwrap().success());
        let place = place(dir.path(), "mine/mods/pipe.jar");
        let content = place.content(0).await.unwrap();
        assert!(matches!(content, InstancePathContent::Conflict));
        io::open_plain_file(&pipe).await.unwrap_err();
    }
}
