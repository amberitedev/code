//! The changes a transaction makes to its folder, each one here so a test can stop the disk after
//! any of them. A rename here never replaces anything.

use std::{
    collections::BTreeMap,
    io::{self, Read},
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use cap_fs_ext::{DirExt, OpenOptionsFollowExt};
use cap_std::fs::{Dir, Metadata, OpenOptions};
use sha2::{Digest, Sha256};

use super::HOME;
#[cfg(unix)]
use crate::folder::sync_dir;
use crate::{Folder, folder::shared, is_held_elsewhere};

type OnConflict = Box<dyn Fn(&str) -> io::Result<()> + Send + Sync>;

pub(super) struct Disk {
    pub folder: Folder,
    /// See [`Builder::on_conflict`](super::Builder::on_conflict).
    pub on_conflict: Option<OnConflict>,
    #[cfg(test)]
    pub power: super::tests::Power,
}

/// What is at a path, no link followed. Two that are equal are the same file, not edited between.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) enum There {
    #[default]
    Nothing,
    File {
        size: u64,
        modified: Option<SystemTime>,
    },
    Directory,
    /// A link, or something no one can read whole.
    Other,
    /// A link or a file is where a folder above it should be.
    Blocked,
}

impl From<&Metadata> for There {
    fn from(found: &Metadata) -> Self {
        if found.is_symlink() {
            Self::Other
        } else if found.is_file() {
            Self::File {
                size: found.len(),
                modified: found.modified().ok().map(|time| time.into_std()),
            }
        } else if found.is_dir() {
            Self::Directory
        } else {
            Self::Other
        }
    }
}

/// Everything in a folder, by its path from there.
pub(super) type Contents = BTreeMap<PathBuf, There>;

/// Do `work`, again for a moment while another program holds what is at `path`.
pub fn patient<T>(
    path: &str,
    mut work: impl FnMut() -> io::Result<T>,
) -> io::Result<T> {
    let mut wait = Duration::from_millis(10);
    loop {
        match work() {
            Err(error)
                if is_briefly_held(&error)
                    && wait < Duration::from_millis(400) =>
            {
                std::thread::sleep(wait);
                wait *= 2;
            }
            result => {
                return result
                    .map_err(|error| crate::held_elsewhere(error, path));
            }
        }
    }
}

impl Disk {
    /// Make one change.
    fn change<T>(
        &self,
        what: &'static str,
        path: &str,
        change: impl FnMut() -> io::Result<T>,
    ) -> io::Result<T> {
        self.change_naming(path, what, path, change)
    }

    /// As [`Self::change`], where an error for a held file names `held`.
    fn change_naming<T>(
        &self,
        held: &str,
        #[cfg_attr(not(test), allow(unused_variables))] what: &'static str,
        #[cfg_attr(not(test), allow(unused_variables))] path: &str,
        change: impl FnMut() -> io::Result<T>,
    ) -> io::Result<T> {
        #[cfg(any(test, feature = "crash-test"))]
        crate::crash_test::step();
        #[cfg(test)]
        self.power.spend(what, path)?;
        let done = patient(held, change)?;
        #[cfg(test)]
        self.power.done()?;
        Ok(done)
    }

    pub fn look(&self, path: &str) -> io::Result<There> {
        match patient(path, || self.folder.metadata(path)) {
            Ok(found) => Ok((&found).into()),
            Err(error) => match error.kind() {
                io::ErrorKind::NotFound => Ok(There::Nothing),
                io::ErrorKind::InvalidInput | io::ErrorKind::NotADirectory => {
                    Ok(There::Blocked)
                }
                _ => Err(error),
            },
        }
    }

    pub fn contents(&self, path: &str) -> io::Result<Contents> {
        fn walk(dir: &Dir, at: &Path, found: &mut Contents) -> io::Result<()> {
            for entry in dir.entries()? {
                let name = entry?.file_name();
                let there = match dir.symlink_metadata(&name) {
                    Ok(there) => There::from(&there),
                    // It went away since the folder was listed.
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {
                        continue;
                    }
                    Err(error) => return Err(error),
                };
                let path = at.join(&name);
                if there == There::Directory {
                    match dir.open_dir_nofollow(&name) {
                        Ok(inner) => walk(&inner, &path, found)?,
                        Err(error)
                            if error.kind() == io::ErrorKind::NotFound =>
                        {
                            continue;
                        }
                        Err(error) => return Err(error),
                    }
                }
                found.insert(path, there);
            }
            Ok(())
        }
        patient(path, || {
            let mut found = Contents::new();
            let dir = self.folder.open_dir(Some(path))?;
            walk(&dir, Path::new(""), &mut found)?;
            Ok(found)
        })
    }

    /// What is in the folder at `path`, as one hash: which files and folders, and the size and time
    /// of each file. It does not read them.
    pub fn listing(&self, path: &str) -> io::Result<String> {
        let mut hash = Sha256::new();
        for (path, there) in self.contents(path)? {
            hash.update(path.as_os_str().as_encoded_bytes());
            hash.update(match there {
                There::File { size, modified } => {
                    let modified = modified
                        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                        .unwrap_or_default();
                    format!("\0{size} {}\0", modified.as_nanos())
                }
                There::Directory => "\0folder\0".to_owned(),
                There::Nothing | There::Other | There::Blocked => {
                    "\0other\0".to_owned()
                }
            });
        }
        Ok(hex::encode(hash.finalize()))
    }

    /// Whether the folder at `path` is one with this [`Self::listing`].
    pub fn is_listed(&self, path: &str, listing: &str) -> io::Result<bool> {
        Ok(self.look(path)? == There::Directory
            && self.listing(path)? == listing)
    }

    /// Whether the plain file with this SHA-256 is at `path`.
    pub fn is_file(&self, path: &str, sha256: &str) -> io::Result<bool> {
        let found = patient(path, || {
            self.folder
                .open_file(path)?
                .map(|mut file| copy_hashed(&mut file, &mut io::sink()))
                .transpose()
        });
        match found {
            Ok(found) => Ok(found.is_some_and(|found| found == sha256)),
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::InvalidInput | io::ErrorKind::NotADirectory
                ) =>
            {
                Ok(false)
            }
            // This account can read what it wrote.
            Err(error)
                if cfg!(unix)
                    && error.kind() == io::ErrorKind::PermissionDenied =>
            {
                Ok(false)
            }
            Err(error) => Err(error),
        }
    }

    /// Write a new file, with the time and permissions of `like`, wait until it is on disk, and return
    /// its SHA-256.
    pub fn write(
        &self,
        path: &str,
        reader: &mut impl Read,
        like: Option<&std::fs::Metadata>,
    ) -> io::Result<String> {
        let mut file = self.change("write", path, || {
            let (dir, name) = self.folder.parent(path)?;
            let mut options = OpenOptions::new();
            options.write(true).create_new(true);
            let file = dir.open_with(name, &options)?;
            shared(&dir, name.as_ref(), false)?;
            Ok(file)
        })?;
        let sha256 = copy_hashed(reader, &mut file)?;
        let file = file.into_std();
        if let Some(like) = like {
            file.set_modified(like.modified()?)?;
            file.set_permissions(like.permissions())?;
        }
        file.sync_all()?;
        Ok(sha256)
    }

    /// Create one folder.
    pub fn create_dir(&self, path: &str) -> io::Result<()> {
        self.change("create_dir", path, || {
            let (dir, name) = self.folder.parent(path)?;
            dir.create_dir(name)?;
            shared(&dir, name.as_ref(), true)
        })
    }

    /// Create a folder and those above it that are missing, each on disk before the next.
    pub fn create_dir_all(&self, path: &str) -> io::Result<()> {
        self.change("create_dir_all", path, || {
            self.folder.create_dir_all(path).map(drop)
        })
    }

    /// Rename `from` to `to`, which fails with `AlreadyExists` when anything is there.
    pub fn rename(
        &self,
        from: &str,
        to: &str,
        touched: &mut Touched,
    ) -> io::Result<()> {
        // The other one is a slot, which tells no one what to close.
        let held = if to.starts_with(HOME) { from } else { to };
        self.change_naming(held, "rename", to, || {
            let (from_dir, from_name) = self.folder.parent(from)?;
            let (to_dir, to_name) = self.folder.parent(to)?;
            // First, so that an error always means that nothing moved.
            touched.add(&[&from_dir, &to_dir])?;
            rename_new(&from_dir, from_name, &to_dir, to_name)?;
            #[cfg(test)]
            self.power.renamed(from, to, [&from_dir, &to_dir]);
            Ok(())
        })
    }

    /// Wait until the renames in the folders `touched` holds are on disk.
    pub fn sync(&self, touched: Touched) -> io::Result<()> {
        self.change("sync", "", || touched.sync())?;
        #[cfg(test)]
        self.power.synced(&touched);
        Ok(())
    }

    /// Have the next sync also cover `path`, which moved before this process ran.
    #[cfg_attr(windows, allow(clippy::unused_self, unused_variables))]
    pub fn touch(&self, path: &str, touched: &mut Touched) -> io::Result<()> {
        #[cfg(unix)]
        match self.folder.parent(path) {
            Ok((dir, _)) => touched.add(&[&dir])?,
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::NotFound
                        | io::ErrorKind::InvalidInput
                        | io::ErrorKind::NotADirectory
                ) => {}
            Err(error) => return Err(error),
        }
        Ok(())
    }

    /// Wait until what was made in or removed from the folder at `path` is on disk.
    pub fn sync_dir(&self, path: &str) -> io::Result<()> {
        let mut touched = Touched::default();
        touched.add(&[&self.folder.open_dir(Some(path))?])?;
        self.sync(touched)
    }

    pub fn remove(&self, path: &str) -> io::Result<()> {
        self.change("remove", path, || self.folder.remove(path))?;
        #[cfg(test)]
        self.power.removed(path);
        Ok(())
    }

    pub fn remove_empty_dir(
        &self,
        path: &str,
        touched: &mut Touched,
    ) -> io::Result<()> {
        self.change("remove_empty_dir", path, || {
            let (dir, name) = self.folder.parent(path)?;
            touched.add(&[&dir])?;
            dir.remove_dir(name)?;
            #[cfg(test)]
            self.power.removed(path);
            Ok(())
        })
    }

    /// Fail if another program would keep the file at `path` from moving. Only Windows has this.
    #[cfg_attr(not(windows), allow(clippy::unused_self, unused_variables))]
    pub fn check_movable(&self, path: &str) -> io::Result<()> {
        #[cfg(windows)]
        {
            use cap_std::fs::OpenOptionsExt;
            use windows::Win32::Storage::FileSystem::{
                DELETE, FILE_FLAG_BACKUP_SEMANTICS,
            };
            self.change("check_movable", path, || {
                let (dir, name) = self.folder.parent(path)?;
                // A link cannot be opened itself here, and moves all the same.
                if dir.symlink_metadata(name)?.is_symlink() {
                    return Ok(());
                }
                let mut options = OpenOptions::new();
                options.follow(cap_fs_ext::FollowSymlinks::No);
                options.access_mode(DELETE.0);
                // Without it, a folder cannot be opened at all.
                options.custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0);
                dir.open_with(name, &options).map(drop)
            })?;
        }
        Ok(())
    }

    /// Take the folder's lock, which ends with this process however it ends.
    pub fn lock(self: std::sync::Arc<Self>) -> io::Result<Lock> {
        let mut tries = 0;
        loop {
            match patient(HOME, || self.try_lock()) {
                Ok(Some(file)) => {
                    return Ok(Lock {
                        disk: self,
                        file: Some(file),
                    });
                }
                Ok(None) => {}
                // The last holder removed `HOME` between two steps. An error that stays is another
                // one, such as "not found" when the folder itself is gone.
                Err(error) if may_be_going(&error) && tries < 1000 => {
                    tries += 1;
                }
                Err(error) => return Err(error),
            }
        }
    }

    fn try_lock(&self) -> io::Result<Option<std::fs::File>> {
        use cap_fs_ext::MetadataExt;
        self.create_dir_all(HOME)?;
        let home = self.folder.open_dir(Some(HOME))?;
        let mut options = OpenOptions::new();
        options.read(true).write(true).create(true);
        options.follow(cap_fs_ext::FollowSymlinks::No);
        let file = home.open_with(LOCK, &options)?;
        // Only its owner can do this, and did.
        let _ = shared(&home, LOCK.as_ref(), false);
        let ours = file.metadata()?;
        let file = file.into_std();
        file.lock()?;
        // The last holder removed the file it held, so this may be one that nobody else can find.
        // Windows may say "access denied" for it while others still wait for it.
        let there = match home.symlink_metadata(LOCK) {
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied
                ) =>
            {
                return Ok(None);
            }
            there => there?,
        };
        Ok(((ours.dev(), ours.ino()) == (there.dev(), there.ino()))
            .then_some(file))
    }

    /// Whether `a` and `A` are one file here. Only while the lock is held.
    pub fn case_insensitive(&self) -> bool {
        self.folder
            .exists(&format!("{HOME}/{}", LOCK.to_uppercase()))
    }
}

pub(super) const LOCK: &str = "lock";

/// The folder, held for one transaction.
pub(super) struct Lock {
    disk: std::sync::Arc<Disk>,
    file: Option<std::fs::File>,
}

impl Drop for Lock {
    fn drop(&mut self) {
        // Removed while held, so whoever waited for this file sees that it is gone.
        let _ = self.disk.remove(&format!("{HOME}/{LOCK}"));
        drop(self.file.take());
        let _ = self.disk.remove_empty_dir(HOME, &mut Touched::default());
    }
}

/// The folders that renames changed, to sync once each. By handle, because a folder may have moved
/// since. Windows cannot sync a folder: `rename_new` waits for the disk itself there.
#[derive(Default)]
pub(super) struct Touched {
    #[cfg(unix)]
    pub dirs: std::collections::HashMap<(u64, u64), Dir>,
}

impl Touched {
    #[cfg_attr(
        windows,
        allow(
            clippy::unused_self,
            clippy::unnecessary_wraps,
            unused_variables
        )
    )]
    fn add(&mut self, dirs: &[&Dir]) -> io::Result<()> {
        #[cfg(unix)]
        {
            use cap_fs_ext::MetadataExt;
            // Each one is an open file, and a process may hold only so many.
            if self.dirs.len() + dirs.len() > 64 {
                self.sync()?;
                self.dirs.clear();
            }
            for dir in dirs {
                let found = dir.dir_metadata()?;
                self.dirs
                    .insert((found.dev(), found.ino()), dir.try_clone()?);
            }
        }
        Ok(())
    }

    #[cfg_attr(windows, allow(clippy::unused_self, clippy::unnecessary_wraps))]
    fn sync(&self) -> io::Result<()> {
        #[cfg(unix)]
        self.dirs.values().try_for_each(sync_dir)?;
        Ok(())
    }
}

/// Whether `error` may come from a folder that is removed meanwhile. Opening or making something in
/// it says "not found", but macOS says "invalid argument" while the removal still runs, also for
/// making the folder itself again.
fn may_be_going(error: &io::Error) -> bool {
    #[cfg(target_os = "macos")]
    if error.raw_os_error() == Some(rustix::io::Errno::INVAL.raw_os_error()) {
        return true;
    }
    error.kind() == io::ErrorKind::NotFound
}

/// Whether trying again soon may work. A virus scanner or an indexer opens a new file for a moment,
/// and Windows then also says "access denied" when a folder around it moves.
fn is_briefly_held(error: &io::Error) -> bool {
    is_held_elsewhere(error)
        || (cfg!(windows) && error.kind() == io::ErrorKind::PermissionDenied)
}

fn copy_hashed(
    reader: &mut impl Read,
    writer: &mut impl io::Write,
) -> io::Result<String> {
    struct Hashing<'a, W>(&'a mut W, Sha256);
    impl<W: io::Write> io::Write for Hashing<'_, W> {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            let written = self.0.write(bytes)?;
            self.1.update(&bytes[..written]);
            Ok(written)
        }
        fn flush(&mut self) -> io::Result<()> {
            self.0.flush()
        }
    }
    let mut writer = Hashing(writer, Sha256::new());
    io::copy(reader, &mut writer)?;
    Ok(hex::encode(writer.1.finalize()))
}

/// Rename without ever replacing what is at `to`, not even what appeared there a moment ago.
#[cfg(unix)]
fn rename_new(
    from_dir: &Dir,
    from: &str,
    to_dir: &Dir,
    to: &str,
) -> io::Result<()> {
    use rustix::{
        fs::{RenameFlags, renameat_with},
        io::Errno,
    };
    match renameat_with(from_dir, from, to_dir, to, RenameFlags::NOREPLACE) {
        Ok(()) => Ok(()),
        // Some file systems, such as NFS, only have the plain rename.
        Err(Errno::INVAL | Errno::NOSYS | Errno::NOTSUP) => {
            match to_dir.symlink_metadata(to) {
                Ok(_) => Err(io::ErrorKind::AlreadyExists.into()),
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    from_dir.rename(from, to_dir, to)
                }
                Err(error) => Err(error),
            }
        }
        Err(error) => Err(error.into()),
    }
}

/// Rename without ever replacing what is at `to`, not even what appeared there a moment ago, and
/// wait until it is on disk. `cap-std` renames by path here too, and the open handles keep the
/// folders of both paths from being swapped for a link meanwhile.
#[cfg(windows)]
fn rename_new(
    from_dir: &Dir,
    from: &str,
    to_dir: &Dir,
    to: &str,
) -> io::Result<()> {
    use windows::{
        Win32::Storage::FileSystem::{MOVEFILE_WRITE_THROUGH, MoveFileExW},
        core::PCWSTR,
    };
    let from = full_path(from_dir, from)?;
    let to = full_path(to_dir, to)?;
    // SAFETY: both are NUL-terminated and outlive the call.
    unsafe {
        MoveFileExW(
            PCWSTR(from.as_ptr()),
            PCWSTR(to.as_ptr()),
            MOVEFILE_WRITE_THROUGH,
        )
    }
    .map_err(|_| io::Error::last_os_error())
}

/// The full path of `name` in `dir`, NUL-terminated.
#[cfg(windows)]
fn full_path(dir: &Dir, name: &str) -> io::Result<Vec<u16>> {
    use std::os::windows::io::AsRawHandle;

    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{
            FILE_NAME_NORMALIZED, GetFinalPathNameByHandleW,
        },
    };
    let mut path = vec![0u16; 1024];
    loop {
        // SAFETY: the handle is open for as long as `dir` is borrowed.
        let length = unsafe {
            GetFinalPathNameByHandleW(
                HANDLE(dir.as_raw_handle()),
                &mut path,
                FILE_NAME_NORMALIZED,
            )
        } as usize;
        if length == 0 {
            return Err(io::Error::last_os_error());
        }
        if length < path.len() {
            path.truncate(length);
            break;
        }
        path.resize(length + 1, 0);
    }
    path.push(u16::from(b'\\'));
    path.extend(name.encode_utf16());
    path.push(0);
    Ok(path)
}
