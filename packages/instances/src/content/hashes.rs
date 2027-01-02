//! The SHA-1 of each content file, saved so a file that did not change is read only once.

use std::collections::HashMap;
use std::io::ErrorKind;
use std::path::PathBuf;
use std::time::Duration;

use copal_files::can_be_hashed;
use futures::StreamExt;
use rsfx::persistence::{
    Persistable, PersistableExit, Persistence, PersistenceError,
    PersistenceStore, PrimaryKey,
};
use rsfx::{Exit, Never};

use crate::content_hash::sha1_open_file;
use crate::io::{IOError, open_plain_file};

const KEEP_FOR: Duration = Duration::from_secs(37 * 24 * 60 * 60);
const HASHED_AT_ONCE: usize = 64;

/// A file as it was at one moment: another size or time means it may hold something else.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct FileStamp {
    /// From the folder of all instances.
    path: String,
    size: u64,
    modified_at_ns: u64,
}

impl FileStamp {
    pub fn new(
        path: String,
        metadata: &std::fs::Metadata,
    ) -> std::io::Result<Self> {
        Ok(Self {
            path,
            size: metadata.len(),
            modified_at_ns: file_modified_at_ns(metadata)?,
        })
    }
}

/// Returns the file's modification time as signed nanoseconds since the Unix
/// epoch, reinterpreted as `u64` so pre-1970 timestamps stay distinct from one
/// another and cast back to the correct negative `i64`.
fn file_modified_at_ns(metadata: &std::fs::Metadata) -> std::io::Result<u64> {
    let signed_ns = match metadata
        .modified()?
        .duration_since(std::time::UNIX_EPOCH)
    {
        Ok(since_epoch) => {
            i64::try_from(since_epoch.as_nanos()).unwrap_or(i64::MAX)
        }
        Err(before_epoch) => i64::try_from(before_epoch.duration().as_nanos())
            .map(|ns| -ns)
            .unwrap_or(i64::MIN),
    };

    Ok(signed_ns as u64)
}

impl PrimaryKey for FileStamp {
    fn primary_key(&self) -> String {
        // Turning a file off renames it and changes nothing in it.
        let path = self.path.trim_end_matches(".disabled");
        format!("{}-{}-{path}", self.size, self.modified_at_ns)
    }
}

impl Persistable for FileStamp {
    type Success = String;
    type Error = Never;
}

#[derive(Clone)]
pub struct FileHashes {
    instances_dir: PathBuf,
    store: PersistenceStore<FileStamp>,
}

impl FileHashes {
    pub fn new(persistence: &Persistence, instances_dir: PathBuf) -> Self {
        let keep_for =
            |_: &PersistableExit<FileStamp>, _: &FileStamp| Some(KEEP_FOR);
        Self {
            instances_dir,
            store: persistence.make("file_hashes", keep_for),
        }
    }

    /// The SHA-1 of each of `files`, without those that cannot be read or are no longer as stamped.
    pub async fn get(
        &self,
        files: Vec<FileStamp>,
    ) -> Result<HashMap<FileStamp, String>, PersistenceError> {
        let saved = self.store.get_many(&files).await?;
        let mut hashes = HashMap::new();
        let mut unknown = Vec::new();
        for (file, saved) in files.into_iter().zip(saved) {
            match saved {
                Some(Exit::Success { value }) => {
                    hashes.insert(file, value);
                }
                _ => unknown.push(file),
            }
        }
        let new: Vec<_> = futures::stream::iter(unknown)
            .map(|file| async move {
                let hash = self.hash(&file).await?;
                Some((file, Exit::succeed(hash)))
            })
            .buffer_unordered(HASHED_AT_ONCE)
            .filter_map(std::future::ready)
            .collect()
            .await;
        if !new.is_empty() {
            self.store.set_many(&new).await?;
        }
        hashes.extend(
            new.into_iter().filter_map(|(file, hash)| {
                Some((file, hash.into_result().ok()?))
            }),
        );
        Ok(hashes)
    }

    async fn hash(&self, file: &FileStamp) -> Option<String> {
        let path = self.instances_dir.join(&file.path);
        let mut open = open_plain_file(&path).await.ok()?;
        can_be_hashed(file.size, &file.path).ok()?;
        // It no longer fits its stamp, and could grow for hours.
        let progress = |read, _| {
            if read > file.size {
                return Err(IOError::from(ErrorKind::FileTooLarge.into()));
            }
            Ok(())
        };
        let (_, hash) =
            sha1_open_file(&mut open, &path, progress).await.ok()?;
        let metadata = open.metadata().await.ok()?;
        let now = FileStamp::new(file.path.clone(), &metadata).ok()?;
        (now == *file).then_some(hash)
    }

    /// Saves a hash that was worked out while the file was written.
    pub async fn set(
        &self,
        file: &FileStamp,
        sha1: String,
    ) -> Result<(), PersistenceError> {
        self.store.set(file, &Exit::succeed(sha1)).await
    }

    /// Forgets every hash.
    pub async fn clear(&self) -> Result<(), PersistenceError> {
        self.store.clear().await
    }
}

#[cfg(test)]
mod tests {
    use rsfx::persistence::BackingPersistence;

    use super::*;

    #[tokio::test]
    async fn a_file_is_read_again_only_once_it_changed() {
        let dir = tempfile::tempdir().unwrap();
        let on_disk = dir.path().join("a.jar");
        let stamp = |name: &str| {
            let metadata = std::fs::metadata(dir.path().join(name)).unwrap();
            FileStamp::new(name.to_owned(), &metadata).unwrap()
        };
        let hashes = FileHashes::new(
            &Persistence::new(BackingPersistence::memory()),
            dir.path().to_path_buf(),
        );
        let get = async |file: &FileStamp| {
            hashes.get(vec![file.clone()]).await.unwrap().remove(file)
        };

        std::fs::write(&on_disk, "one").unwrap();
        let file = stamp("a.jar");
        hashes.set(&file, "saved".to_owned()).await.unwrap();
        assert_eq!(get(&file).await.as_deref(), Some("saved"));

        let turned_off = "a.jar.disabled";
        std::fs::rename(&on_disk, dir.path().join(turned_off)).unwrap();
        assert_eq!(get(&stamp(turned_off)).await.as_deref(), Some("saved"));

        std::fs::write(&on_disk, "three").unwrap();
        let changed = stamp("a.jar");
        let sha1 = sha1_smol::Sha1::from("three").hexdigest();
        assert_eq!(get(&changed).await, Some(sha1));
    }

    #[tokio::test]
    async fn a_file_that_is_gone_or_changed_since_is_left_out() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["gone", "changed", "there"] {
            std::fs::write(dir.path().join(name), "one").unwrap();
        }
        let files = ["gone", "changed", "there"].map(|name| {
            let metadata = std::fs::metadata(dir.path().join(name)).unwrap();
            FileStamp::new(name.to_owned(), &metadata).unwrap()
        });
        std::fs::remove_file(dir.path().join("gone")).unwrap();
        std::fs::write(dir.path().join("changed"), "three").unwrap();

        let hashes = FileHashes::new(
            &Persistence::new(BackingPersistence::memory()),
            dir.path().to_path_buf(),
        );
        let found = hashes.get(files.to_vec()).await.unwrap();
        assert_eq!(found.keys().collect::<Vec<_>>(), [&files[2]]);
    }
}
