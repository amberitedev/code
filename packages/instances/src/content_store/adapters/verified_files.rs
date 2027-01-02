use parking_lot::Mutex;
use sha2::{Digest, Sha512};
use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Read};
use std::sync::Arc;
use std::time::{Instant, SystemTime};

const MAX_VERIFIED_FILES: usize = 4096;

#[derive(Clone, Default)]
pub(in crate::content_store) struct VerifiedFiles {
    files: Arc<Mutex<HashMap<String, VerifiedFile>>>,
}

struct VerifiedFile {
    stamp: FileStamp,
    sha512: String,
    last_used: Instant,
}

#[derive(PartialEq, Eq)]
struct FileStamp {
    identity: (u64, u64),
    size: u64,
    modified: SystemTime,
    changed: (i64, i64),
}

impl FileStamp {
    fn read(file: &File) -> Option<Self> {
        let metadata = file.metadata().ok()?;
        #[cfg(unix)]
        let (identity, changed) = {
            use std::os::unix::fs::MetadataExt;
            (
                (metadata.dev(), metadata.ino()),
                (metadata.ctime(), metadata.ctime_nsec()),
            )
        };
        #[cfg(windows)]
        let (identity, changed) = {
            use std::os::windows::io::AsRawHandle;
            use windows::Win32::Foundation::HANDLE;
            use windows::Win32::Storage::FileSystem::{
                BY_HANDLE_FILE_INFORMATION, FILE_BASIC_INFO, FileBasicInfo,
                GetFileInformationByHandle, GetFileInformationByHandleEx,
            };
            let handle = HANDLE(file.as_raw_handle());
            let mut information = BY_HANDLE_FILE_INFORMATION::default();
            let mut basic = FILE_BASIC_INFO::default();
            unsafe {
                GetFileInformationByHandle(handle, &raw mut information)
                    .ok()?;
                GetFileInformationByHandleEx(
                    handle,
                    FileBasicInfo,
                    (&raw mut basic).cast(),
                    size_of::<FILE_BASIC_INFO>() as u32,
                )
                .ok()?;
            }
            if basic.ChangeTime == 0 {
                return None;
            }
            (
                (
                    u64::from(information.dwVolumeSerialNumber),
                    (u64::from(information.nFileIndexHigh) << 32)
                        | u64::from(information.nFileIndexLow),
                ),
                (basic.ChangeTime, 0),
            )
        };
        Some(Self {
            identity,
            size: metadata.len(),
            modified: metadata.modified().ok()?,
            changed,
        })
    }
}

/// The SHA-512 of the first `most` bytes of `file`, and how many there were. `most` is its size when
/// it was checked: a program could make it grow for hours.
pub(super) fn hash_open(
    file: &mut File,
    most: u64,
    on_read: &dyn Fn(u64),
) -> io::Result<(String, u64)> {
    let mut file = file.take(most);
    let mut hasher = Sha512::new();
    let mut buffer = vec![0; 256 * 1024];
    let mut size = 0;
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        size += read as u64;
        on_read(read as u64);
    }
    let sha512 = crate::content_hash::encode_hex(hasher.finalize().as_slice());
    Ok((sha512, size))
}

impl VerifiedFiles {
    /// The SHA-512 of `file`, just opened at `path`. See [`hash_open`] for `most`.
    pub(super) fn hash(
        &self,
        path: &str,
        file: &mut File,
        most: u64,
        on_read: &dyn Fn(u64),
    ) -> io::Result<String> {
        let before = FileStamp::read(file);
        if let Some(stamp) = &before {
            let mut files = self.files.lock();
            if let Some(verified) = files.get_mut(path)
                && &verified.stamp == stamp
            {
                verified.last_used = Instant::now();
                return Ok(verified.sha512.clone());
            }
        }
        let (sha512, size) = hash_open(file, most, on_read)?;
        if let Some(stamp) = before
            && FileStamp::read(file).as_ref() == Some(&stamp)
            && size == stamp.size
        {
            let mut files = self.files.lock();
            if files.len() >= MAX_VERIFIED_FILES
                && !files.contains_key(path)
                && let Some(oldest) = files
                    .iter()
                    .min_by_key(|(_, verified)| verified.last_used)
                    .map(|(path, _)| path.clone())
            {
                files.remove(&oldest);
            }
            files.insert(
                path.to_owned(),
                VerifiedFile {
                    stamp,
                    sha512: sha512.clone(),
                    last_used: Instant::now(),
                },
            );
        }
        Ok(sha512)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::fs;
    use std::io::Write;
    use std::path::Path;
    use std::time::Duration;

    fn hash(
        cache: &VerifiedFiles,
        path: &Path,
        on_read: &dyn Fn(u64),
    ) -> String {
        let mut file = File::open(path).unwrap();
        let size = file.metadata().unwrap().len();
        cache.hash("mod.jar", &mut file, size, on_read).unwrap()
    }

    #[test]
    fn unchanged_files_are_not_read_again() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("mod.jar");
        fs::write(&path, b"cached content").unwrap();
        let cache = VerifiedFiles::default();
        let bytes = Cell::new(0);
        let on_read = |read| bytes.set(bytes.get() + read);
        let expected = hash(&cache, &path, &on_read);
        assert_eq!(bytes.get(), 14);
        assert_eq!(hash(&cache, &path, &on_read), expected);
        assert_eq!(bytes.get(), 14);
    }

    #[test]
    fn a_stamp_carries_the_files_change_time() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("mod.jar");
        fs::write(&path, b"content").unwrap();
        // A write time of zero, so only a real change time can be above it.
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(SystemTime::UNIX_EPOCH)
            .unwrap();
        let stamp = FileStamp::read(&File::open(&path).unwrap()).unwrap();
        assert_eq!(stamp.modified, SystemTime::UNIX_EPOCH);
        assert!(stamp.changed.0 > 0);
    }

    #[test]
    fn an_edit_only_the_change_time_shows_is_rehashed() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("mod.jar");
        fs::write(&path, b"original").unwrap();
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        let cache = VerifiedFiles::default();
        let original = hash(&cache, &path, &|_| {});
        // Restored size and write time leave the change time, which a fast disk can keep within
        // one clock tick of the hash: dated earlier, the cached stamp differs only there.
        cache
            .files
            .lock()
            .get_mut("mod.jar")
            .unwrap()
            .stamp
            .changed
            .0 -= 1;
        let mut file = File::options().write(true).open(&path).unwrap();
        file.write_all(b"modified").unwrap();
        file.set_modified(modified).unwrap();
        drop(file);
        assert_ne!(hash(&cache, &path, &|_| {}), original);
    }

    #[test]
    fn replacement_with_matching_size_and_write_time_is_rehashed() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("mod.jar");
        fs::write(&path, b"original").unwrap();
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        let cache = VerifiedFiles::default();
        let original = hash(&cache, &path, &|_| {});
        fs::rename(&path, directory.path().join("old.jar")).unwrap();
        fs::write(&path, b"replaced").unwrap();
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        assert_ne!(hash(&cache, &path, &|_| {}), original);
    }

    #[test]
    fn files_changed_during_verification_are_not_cached() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("mod.jar");
        let original = vec![0; 512 * 1024];
        let changed = vec![1; original.len()];
        fs::write(&path, &original).unwrap();
        let cache = VerifiedFiles::default();
        let edited = Cell::new(false);
        hash(&cache, &path, &|_| {
            if !edited.replace(true) {
                fs::write(&path, &changed).unwrap();
                // A fast disk finishes both writes in one clock tick, which leaves
                // the stamp as it was.
                File::options()
                    .write(true)
                    .open(&path)
                    .unwrap()
                    .set_modified(SystemTime::now() + Duration::from_secs(1))
                    .unwrap();
            }
        });
        let bytes = Cell::new(0);
        let actual = hash(&cache, &path, &|read| bytes.set(bytes.get() + read));
        assert_eq!(bytes.get(), changed.len() as u64);
        assert_eq!(
            actual,
            crate::content_hash::encode_hex(
                Sha512::digest(&changed).as_slice(),
            )
        );
    }
}
