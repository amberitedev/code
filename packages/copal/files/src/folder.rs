//! A folder that other programs write in too and can plant links in. Every path is walked one part
//! at a time from a handle on the folder, and a link or reparse point is refused at any part, the
//! folder itself included: a link can neither lead out of the folder nor from one place in it to
//! another (`mods` to the world, past a deny-list). Files are opened without following a link and
//! without blocking, and read only once the handle is a plain file, so a planted FIFO cannot hang
//! the reader. Paths from outside are also checked by [`clean`] first, so they fail with a clear
//! reason and mean the same thing on every OS.
//!
//! Files and folders created here stay writable by the folder's group.

use std::{
    collections::HashMap,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::Mutex,
    time::SystemTime,
};

use cap_fs_ext::DirExt;
use cap_std::{ambient_authority, fs::Dir};

use crate::archive::Hashing;

/// Why a path is refused.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum PathError {
    #[error("{0} leaves the folder")]
    Escapes(String),
    #[error("{0} is not a usable file name")]
    Invalid(String),
}

/// Check a relative path and return it with forward slashes. Refused: `..`, a root, a drive or
/// stream (`:`), backslashes, empty and `.` parts, names Windows changes or reserves (a trailing
/// dot or space, `CON`, `NUL`, ...), and control characters. The same path means the same file on
/// every OS, so a deny-list match cannot be dodged by spelling.
pub fn clean(path: &str) -> Result<String, PathError> {
    let escapes = || PathError::Escapes(path.to_owned());
    let invalid = || PathError::Invalid(path.to_owned());
    if path.starts_with('/') || path.contains(':') {
        return Err(escapes());
    }
    let mut parts = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => return Err(invalid()),
            ".." => return Err(escapes()),
            _ => {}
        }
        let reserved = {
            let stem = part.split('.').next().unwrap_or_default();
            ["CON", "PRN", "AUX", "NUL"]
                .iter()
                .any(|name| stem.eq_ignore_ascii_case(name))
                || matches!(
                    stem.as_bytes(),
                    [a, b, c, digit]
                        if digit.is_ascii_digit()
                            && ([*a, *b, *c].eq_ignore_ascii_case(b"COM")
                                || [*a, *b, *c].eq_ignore_ascii_case(b"LPT"))
                )
        };
        if reserved
            || part.ends_with(['.', ' '])
            || part.chars().any(|c| {
                c.is_control()
                    || matches!(c, '\\' | '<' | '>' | '"' | '|' | '?' | '*')
            })
        {
            return Err(invalid());
        }
        parts.push(part);
    }
    Ok(parts.join("/"))
}

/// A path a person sends: relative to the folder, a leading `/` allowed. `None` for the
/// folder itself.
pub fn from_api(path: &str) -> Result<Option<String>, PathError> {
    let trimmed = path.trim_start_matches('/').trim_end_matches('/');
    if trimmed.is_empty() {
        return Ok(None);
    }
    clean(trimmed).map(Some)
}

/// A path as a case-insensitive file system compares it: each character by its simple
/// uppercase mapping, the way NTFS and APFS fold names (`ß` stays `ß`; `İ` and `i̇` differ).
pub fn fold_case(path: &str) -> String {
    path.chars()
        .map(|c| {
            let mut upper = c.to_uppercase();
            match (upper.next(), upper.next()) {
                (Some(single), None) => single,
                _ => c,
            }
        })
        .collect()
}

/// How deep [`Folder::list`] goes. No program nests real files this deep, but one can nest folders
/// without end, for whoever walks them to run out of stack or time.
const MAX_DEPTH: usize = 256;

/// The largest file to hash. A program can make one of any size that takes no room on disk, and
/// whoever reads it then waits for hours.
pub const LARGEST_HASHED: u64 = 16 * 1024 * 1024 * 1024;

/// Refuses a file over [`LARGEST_HASHED`]. `path` names it in the error.
pub fn can_be_hashed(size: u64, path: &str) -> io::Result<()> {
    if size > LARGEST_HASHED {
        return Err(io::Error::new(
            io::ErrorKind::FileTooLarge,
            format!("{path} is larger than 16 GiB"),
        ));
    }
    Ok(())
}

/// A folder, opened so no path can leave it or pass through a link.
pub struct Folder {
    dir: Dir,
    root: PathBuf,
}

/// A whole file beside its place, on disk. Dropped before [`place`](Self::place), it is deleted.
#[must_use]
pub struct StagedFile {
    dir: Dir,
    staged: String,
    name: String,
}

impl StagedFile {
    /// Rename it over what is in its place. [`Folder::sync_beside`] makes that durable.
    pub fn place(self) -> io::Result<()> {
        #[cfg(any(test, feature = "crash-test"))]
        crate::crash_test::step();
        self.dir.rename(&self.staged, &self.dir, &self.name)
    }
}

impl Drop for StagedFile {
    fn drop(&mut self) {
        let _ = self.dir.remove_file(&self.staged);
    }
}

/// A link where none is followed.
fn link(path: &str) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidInput,
        format!("{path} goes through a link, which is not followed"),
    )
}

/// Open the folder `name` inside `dir`, refusing a link. `path` names it in errors.
pub fn open_child(dir: &Dir, name: &str, path: &str) -> io::Result<Dir> {
    if dir.symlink_metadata(name)?.file_type().is_symlink() {
        return Err(link(path));
    }
    dir.open_dir_nofollow(name).map_err(|error| {
        // Swapped for a link or a file since. A folder that is still one is only busy or closed to us.
        match dir.symlink_metadata(name) {
            Ok(found) if !found.is_dir() => link(path),
            _ => error,
        }
    })
}

/// Whether `error` says another program holds the file. Rust reports Windows' sharing and lock
/// violations (os errors 32 and 33) as `Uncategorized`, not as `ResourceBusy`.
pub fn is_held_elsewhere(error: &io::Error) -> bool {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{
            ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION,
        };
        let held = [ERROR_SHARING_VIOLATION.0, ERROR_LOCK_VIOLATION.0]
            .map(|code| Some(code as i32));
        if held.contains(&error.raw_os_error()) {
            return true;
        }
    }
    error.kind() == io::ErrorKind::ResourceBusy
}

/// `error` reading `path`, said plainly when another program holds the file: on Windows, a
/// program can open a file without letting others read it, or lock it as Java does `session.lock`.
pub fn held_elsewhere(error: io::Error, path: &str) -> io::Error {
    if is_held_elsewhere(&error) {
        return io::Error::new(
            io::ErrorKind::ResourceBusy,
            format!(
                "{path} is open in another program. Close it and try again."
            ),
        );
    }
    error
}

/// Open the plain file `name` inside `dir` without following a link or blocking, and check the
/// handle is a plain file before anything reads it. `path` names it in errors.
pub fn open_plain(
    dir: &Dir,
    name: &str,
    path: &str,
) -> io::Result<cap_std::fs::File> {
    let not_plain = || {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("{path} is not a plain file"),
        )
    };
    let mut options = cap_std::fs::OpenOptions::new();
    options.read(true);
    cap_fs_ext::OpenOptionsFollowExt::follow(
        &mut options,
        cap_fs_ext::FollowSymlinks::No,
    );
    cap_fs_ext::OpenOptionsSyncExt::nonblock(&mut options, true);
    let file = match dir
        .open_with(name, &options)
        .map_err(|error| held_elsewhere(error, path))
    {
        Ok(file) => file,
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::ResourceBusy
            ) =>
        {
            return Err(error);
        }
        // Before the next one: Windows says "access denied" for opening a folder.
        Err(_)
            if dir
                .symlink_metadata(name)
                .is_ok_and(|found| !found.is_file()) =>
        {
            return Err(not_plain());
        }
        // Another account may have written a file only it can read. Say so, instead of calling it
        // something other than a plain file.
        Err(error) if error.kind() == io::ErrorKind::PermissionDenied => {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!("this account may not read {path}"),
            ));
        }
        Err(error) => return Err(error),
    };
    if !file.metadata()?.is_file() {
        return Err(not_plain());
    }
    Ok(file)
}

/// The SHA-1s [`Folder::sha1_cached`] took, by file, with the size and modification time each
/// file had then, so a check that runs often hashes only what changed.
#[derive(Default)]
pub struct Sha1Cache(Mutex<HashMap<PathBuf, ((u64, SystemTime), String)>>);

impl Folder {
    /// Open a folder. The folder itself must not be a link.
    pub fn open(root: &Path) -> io::Result<Self> {
        if std::fs::symlink_metadata(root)?.file_type().is_symlink() {
            return Err(link(&root.display().to_string()));
        }
        Ok(Self {
            dir: Dir::open_ambient_dir(root, ambient_authority())?,
            root: root.to_owned(),
        })
    }

    /// Whether this folder's file system treats names that differ only in case as one, found by
    /// making a file and looking for it under another case.
    pub fn case_insensitive(&self) -> io::Result<bool> {
        let probe = format!(".case-{}", uuid::Uuid::new_v4().simple());
        self.dir.create(&probe)?;
        let found = self.dir.symlink_metadata(probe.to_uppercase()).is_ok();
        self.dir.remove_file(&probe)?;
        Ok(found)
    }

    /// The folder at `path`, or the folder itself for `None`.
    pub fn open_dir(&self, path: Option<&str>) -> io::Result<Dir> {
        let mut dir = self.dir.try_clone()?;
        for part in path.into_iter().flat_map(|path| path.split('/')) {
            dir = open_child(&dir, part, path.unwrap_or_default())?;
        }
        Ok(dir)
    }

    /// What is in the folder at `path`, or in the folder itself for `None`: each name with what it
    /// is, a link as a link. Names that are not Unicode are left out. A
    /// folder deeper than `MAX_DEPTH` is refused.
    pub fn list(
        &self,
        path: Option<&str>,
    ) -> io::Result<Vec<(String, cap_std::fs::Metadata)>> {
        if path.is_some_and(|path| path.split('/').count() > MAX_DEPTH) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "there are too many folders inside each other",
            ));
        }
        let mut found = Vec::new();
        let dir = self.open_dir(path)?;
        for entry in dir.entries()? {
            let entry = entry?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            match dir.symlink_metadata(&name) {
                Ok(metadata) => found.push((name, metadata)),
                // Deleted since.
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                // Windows has an old size here while a program writes the file, so it comes second.
                Err(_) => found.push((name, entry.metadata()?)),
            }
        }
        Ok(found)
    }

    /// The folder at `path`, as one of its own.
    pub(crate) fn folder(&self, path: &str) -> io::Result<Self> {
        Ok(Self {
            dir: self.open_dir(Some(path))?,
            root: self.root.join(path),
        })
    }

    /// The folder holding `path`, and the last part of `path`.
    pub(crate) fn parent<'a>(
        &self,
        path: &'a str,
    ) -> io::Result<(Dir, &'a str)> {
        match path.rsplit_once('/') {
            Some((parent, name)) => Ok((self.open_dir(Some(parent))?, name)),
            None => Ok((self.dir.try_clone()?, path)),
        }
    }

    /// As [`Folder::parent`], creating the folders above `path` that are missing.
    fn parent_creating<'a>(&self, path: &'a str) -> io::Result<(Dir, &'a str)> {
        match path.rsplit_once('/') {
            Some((parent, name)) => Ok((self.create_dir_all(parent)?, name)),
            None => Ok((self.dir.try_clone()?, path)),
        }
    }

    /// Create `path` and the folders above it, writable by the group, and open it.
    pub fn create_dir_all(&self, path: &str) -> io::Result<Dir> {
        let mut dir = self.dir.try_clone()?;
        for part in path.split('/') {
            #[cfg(any(test, feature = "crash-test"))]
            crate::crash_test::step();
            match dir.create_dir(part) {
                Ok(()) => {
                    shared(&dir, Path::new(part), true)?;
                    sync_dir(&dir)?;
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
            dir = open_child(&dir, part, path)?;
        }
        Ok(dir)
    }

    /// Write `path` whole: into a file beside it, renamed over it once its bytes are on disk, so
    /// a power cut leaves the old file or the new one. A program that has the old file open keeps
    /// reading the old one.
    pub fn write(&self, path: &str, reader: &mut impl Read) -> io::Result<u64> {
        let (file, written) = self.stage(path, reader)?;
        file.place()?;
        self.sync_beside(path)?;
        Ok(written)
    }

    /// The first half of [`write`](Self::write): everything but the rename, so that whoever can be
    /// cancelled reads and writes on another thread and still decides itself what appears.
    pub fn stage(
        &self,
        path: &str,
        reader: &mut impl Read,
    ) -> io::Result<(StagedFile, u64)> {
        let (dir, name) = self.parent_creating(path)?;
        let staged = StagedFile {
            dir,
            staged: staging(),
            name: name.to_owned(),
        };
        #[cfg(any(test, feature = "crash-test"))]
        crate::crash_test::step();
        let mut file = staged.dir.create(&staged.staged)?;
        let written = io::copy(reader, &mut file)?;
        shared(&staged.dir, Path::new(&staged.staged), false)?;
        file.sync_all()?;
        Ok((staged, written))
    }

    /// The plain file at `path`, opened without following a link or blocking. `None` when
    /// nothing is there; an error for a link, a folder, a FIFO, or anything else.
    pub fn open_file(
        &self,
        path: &str,
    ) -> io::Result<Option<cap_std::fs::File>> {
        let (dir, name) = match self.parent(path) {
            Ok(parent) => parent,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(None);
            }
            Err(error) => return Err(error),
        };
        match open_plain(&dir, name, path) {
            Ok(file) => Ok(Some(file)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// The SHA-1 of the file at `path`, or `None` when there is no plain file there. One over
    /// [`LARGEST_HASHED`] is an error, and what is added while it is read is left out.
    pub fn sha1(&self, path: &str) -> io::Result<Option<String>> {
        match self.open_file(path) {
            Ok(Some(file)) => {
                let size = file.metadata()?.len();
                can_be_hashed(size, path)?;
                let mut reader = Hashing::new(file.take(size));
                io::copy(&mut reader, &mut io::sink())?;
                Ok(Some(reader.finish()))
            }
            Ok(None) => Ok(None),
            Err(error) if error.kind() == io::ErrorKind::InvalidInput => {
                Ok(None)
            }
            Err(error) => Err(error),
        }
    }

    /// [`Folder::sha1`], taken from `cache` while the file keeps the size and modification time
    /// it had when it was last hashed.
    pub fn sha1_cached(
        &self,
        path: &str,
        cache: &Sha1Cache,
    ) -> io::Result<Option<String>> {
        let stamp = self.metadata(path).ok().and_then(|metadata| {
            let modified = metadata.modified().ok()?.into_std();
            metadata.is_file().then_some((metadata.len(), modified))
        });
        let Some(stamp) = stamp else {
            return self.sha1(path);
        };
        let key = self.root.join(path);
        if let Some((known, sha1)) =
            cache.0.lock().expect("not poisoned").get(&key)
            && *known == stamp
        {
            return Ok(Some(sha1.clone()));
        }
        let sha1 = self.sha1(path)?;
        if let Some(sha1) = &sha1 {
            cache
                .0
                .lock()
                .expect("not poisoned")
                .insert(key, (stamp, sha1.clone()));
        }
        Ok(sha1)
    }

    /// What is at `path`, without following a link there.
    pub fn metadata(&self, path: &str) -> io::Result<cap_std::fs::Metadata> {
        let (dir, name) = self.parent(path)?;
        dir.symlink_metadata(name)
    }

    /// Whether anything is at `path`, without following a link there.
    pub fn exists(&self, path: &str) -> bool {
        self.metadata(path).is_ok()
    }

    /// Remove the file, link, or folder at `path`. Nothing there is not an error.
    pub fn remove(&self, path: &str) -> io::Result<()> {
        let result = self.parent(path).and_then(|(dir, name)| {
            match dir.symlink_metadata(name) {
                Ok(meta) if meta.is_dir() => dir.remove_dir_all(name),
                Ok(_) => dir.remove_file(name),
                Err(error) => Err(error),
            }
        });
        match result {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            result => result,
        }
    }

    /// Remove the folder at `path` only if it is empty.
    pub fn remove_empty_dir(&self, path: &str) -> io::Result<()> {
        let (dir, name) = self.parent(path)?;
        dir.remove_dir(name)
    }

    /// Wait until `path` having been made, moved or removed is on disk, by syncing the folder it is
    /// in. One that is gone has nothing to wait for.
    pub fn sync_beside(&self, path: &str) -> io::Result<()> {
        match self.parent(path) {
            Ok((dir, _)) => sync_dir(&dir),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
        }
    }

    /// Move `from` to `to`, creating the folders above `to`.
    pub fn rename(&self, from: &str, to: &str) -> io::Result<()> {
        self.move_to(from, self, to)
    }

    /// Move `from` in this folder to `to` in `other`, creating the folders above `to`. Both must
    /// be on one disk: it is a rename.
    pub fn move_to(
        &self,
        from: &str,
        other: &Folder,
        to: &str,
    ) -> io::Result<()> {
        let (from_dir, from_name) = self.parent(from)?;
        let (to_dir, to_name) = other.parent_creating(to)?;
        from_dir.rename(from_name, &to_dir, to_name)
    }
}

/// A unique name beside a file for writing it whole. Short whatever the file is called, so a name
/// near the 255-byte limit can still be written.
fn staging() -> String {
    format!(".{}.part", uuid::Uuid::new_v4().simple())
}

/// Make what was created and renamed in `dir` durable. Windows cannot sync a folder; NTFS journals
/// the change itself.
#[cfg_attr(windows, allow(unused_variables))]
pub(crate) fn sync_dir(dir: &Dir) -> io::Result<()> {
    #[cfg(unix)]
    {
        use rustix::fs::{Mode, OFlags, openat};
        // `Dir` holds an `O_PATH` handle on Linux, which cannot be synced.
        let readable = openat(
            dir,
            ".",
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
            Mode::empty(),
        )?;
        std::fs::File::from(readable).sync_all()?;
    }
    Ok(())
}

/// Unix: the umask keeps what a program creates from its group, but whoever shares the folder must
/// be able to change what is placed here, as they would their own files. Windows inherits the folder's permissions.
#[cfg_attr(windows, allow(unused_variables))]
pub(crate) fn shared(dir: &Dir, path: &Path, folder: bool) -> io::Result<()> {
    #[cfg(unix)]
    {
        use cap_std::fs::{Permissions, PermissionsExt};
        dir.set_permissions(
            path,
            Permissions::from_mode(if folder { 0o2770 } else { 0o660 }),
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // Another program holding a file cannot be arranged on every OS, so this checks the errors
    // that mean it.
    #[test]
    fn a_file_held_elsewhere_is_recognised_by_its_error() {
        assert!(is_held_elsewhere(&io::ErrorKind::ResourceBusy.into()));
        assert!(!is_held_elsewhere(&io::ErrorKind::NotFound.into()));
        #[cfg(windows)]
        for code in [32, 33] {
            assert!(is_held_elsewhere(&io::Error::from_raw_os_error(code)));
        }
    }

    #[test]
    fn a_list_has_the_size_of_an_open_file_and_refuses_endless_folders() {
        let dir = tempfile::tempdir().unwrap();
        let folder = Folder::open(dir.path()).unwrap();
        let mut log = std::fs::File::create(dir.path().join("log")).unwrap();
        io::Write::write_all(&mut log, b"line").unwrap();
        let found = folder.list(None).unwrap();
        assert_eq!((found[0].0.as_str(), found[0].1.len()), ("log", 4));

        let deep = vec!["a"; MAX_DEPTH + 1].join("/");
        folder.create_dir_all(&deep).unwrap();
        assert!(folder.list(deep.rsplit_once('/').map(|(at, _)| at)).is_ok());
        assert!(folder.list(Some(&deep)).is_err());
    }

    #[test]
    fn paths_that_leave_or_change_meaning_are_refused() {
        assert_eq!(clean("mods/a.jar").unwrap(), "mods/a.jar");
        // Four bytes, but not four letters: never sliced inside a character.
        for name in [
            "aa\u{e9}.jar",
            "a\u{20ac}",
            "a\u{6a21}",
            "\u{6a21}\u{7ec4}.jar",
        ] {
            assert_eq!(clean(name).unwrap(), name);
        }
        assert_eq!(
            clean("config/sub dir/b.toml").unwrap(),
            "config/sub dir/b.toml"
        );
        for escapes in [
            "../db/secret.db",
            "mods/../../x",
            "/etc/passwd",
            "C:/x",
            "a:stream",
        ] {
            assert!(
                matches!(clean(escapes), Err(PathError::Escapes(_))),
                "{escapes}"
            );
        }
        for invalid in [
            "",
            "mods//a.jar",
            "./a",
            "mods\\..\\a",
            "server.properties.",
            "eula.txt ",
            "NUL",
            "con.txt",
            "lpt1",
            "a\u{0}b",
        ] {
            assert!(
                matches!(clean(invalid), Err(PathError::Invalid(_))),
                "{invalid:?}"
            );
        }
        assert_eq!(from_api("/").unwrap(), None);
        assert_eq!(from_api("/mods/").unwrap().as_deref(), Some("mods"));
    }

    #[test]
    fn case_is_folded_as_ntfs_and_apfs_fold_it() {
        assert_ne!(
            fold_case("config/\u{130}.toml"),
            fold_case("config/i\u{307}.toml")
        );
        assert_eq!(fold_case("stra\u{df}e"), "STRA\u{df}E");
    }

    #[test]
    fn files_are_written_whole_inside_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let folder = Folder::open(dir.path()).unwrap();
        folder.write("config/a/b.toml", &mut &b"x = 1"[..]).unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.path().join("config/a/b.toml"))
                .unwrap(),
            "x = 1"
        );
        assert_eq!(
            folder.sha1("config/a/b.toml").unwrap().unwrap(),
            "34bce5f775de97f557a34088509c8bfe1ea17e52"
        );
        assert_eq!(folder.sha1("missing.jar").unwrap(), None);
        assert_eq!(
            std::fs::read_dir(dir.path().join("config/a"))
                .unwrap()
                .count(),
            1
        );
        folder.remove("config").unwrap();
        assert!(!folder.exists("config"));
    }

    #[cfg(unix)]
    #[test]
    fn a_file_this_account_may_not_read_says_so() {
        use std::os::unix::fs::PermissionsExt;
        // Root reads everything, so there is nothing to check.
        if nix::unistd::geteuid().is_root() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("world")).unwrap();
        let level = dir.path().join("world/level.dat");
        std::fs::write(&level, "").unwrap();
        std::fs::set_permissions(
            &level,
            std::fs::Permissions::from_mode(0o000),
        )
        .unwrap();
        let folder = Folder::open(dir.path()).unwrap();
        let error = folder.open_file("world/level.dat").unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::PermissionDenied);
        assert!(error.to_string().contains("may not read"));
    }

    #[test]
    fn a_folder_is_no_plain_file() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("mods")).unwrap();
        let folder = Folder::open(dir.path()).unwrap();
        let error = folder.open_file("mods").unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
        assert_eq!(folder.sha1("mods").unwrap(), None);
    }

    #[test]
    fn a_cached_sha1_is_taken_again_once_the_file_changes() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.toml"), "x = 1").unwrap();
        let folder = Folder::open(dir.path()).unwrap();
        let cache = Sha1Cache::default();
        let first = folder.sha1_cached("a.toml", &cache).unwrap();
        assert_eq!(first, folder.sha1("a.toml").unwrap());
        assert_eq!(folder.sha1_cached("a.toml", &cache).unwrap(), first);
        std::fs::write(dir.path().join("a.toml"), "x = 22").unwrap();
        let second = folder.sha1_cached("a.toml", &cache).unwrap();
        assert_ne!(second, first);
        assert_eq!(second, folder.sha1("a.toml").unwrap());
        std::fs::remove_file(dir.path().join("a.toml")).unwrap();
        assert_eq!(folder.sha1_cached("a.toml", &cache).unwrap(), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_a_mod_planted_cannot_reach_outside() {
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret.db"), "secret").unwrap();
        let dir = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), dir.path().join("mods"))
            .unwrap();
        let folder = Folder::open(dir.path()).unwrap();
        // Read as no file at all: the link is never followed.
        assert_eq!(folder.sha1("mods/secret.db").unwrap(), None);
        assert!(folder.open_file("mods/secret.db").is_err());
        assert!(
            folder
                .write("mods/secret.db", &mut &b"overwritten"[..])
                .is_err()
        );
        assert_eq!(
            std::fs::read_to_string(outside.path().join("secret.db")).unwrap(),
            "secret"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_link_from_one_place_in_the_folder_to_another_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("world")).unwrap();
        std::fs::write(dir.path().join("world/level.dat"), "world").unwrap();
        // A mod points `mods` at the world, so `mods/level.dat` is `world/level.dat`.
        std::os::unix::fs::symlink("world", dir.path().join("mods")).unwrap();
        let folder = Folder::open(dir.path()).unwrap();
        assert!(
            folder
                .write("mods/level.dat", &mut &b"replaced"[..])
                .is_err()
        );
        assert!(folder.open_dir(Some("mods")).is_err());
        assert_eq!(
            std::fs::read_to_string(dir.path().join("world/level.dat"))
                .unwrap(),
            "world"
        );
        // The folder itself may not be a link either.
        let outer = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(dir.path(), outer.path().join("server"))
            .unwrap();
        assert!(Folder::open(&outer.path().join("server")).is_err());
    }

    #[test]
    fn a_name_near_the_length_limit_is_written_whole() {
        let dir = tempfile::tempdir().unwrap();
        let folder = Folder::open(dir.path()).unwrap();
        let name = format!("world/{}.dat", "r".repeat(236));
        folder.write(&name, &mut &b"region"[..]).unwrap();
        assert_eq!(std::fs::read(dir.path().join(&name)).unwrap(), b"region");
    }

    #[test]
    fn case_insensitivity_is_found_on_the_disk_itself() {
        let dir = tempfile::tempdir().unwrap();
        let folder = Folder::open(dir.path()).unwrap();
        let insensitive = folder.case_insensitive().unwrap();
        if cfg!(windows) || cfg!(target_os = "linux") {
            assert_eq!(insensitive, cfg!(windows));
        }
        // The probe leaves nothing behind.
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[cfg(unix)]
    #[test]
    fn a_fifo_a_mod_planted_is_refused_without_waiting() {
        let dir = tempfile::tempdir().unwrap();
        nix::unistd::mkfifo(
            &dir.path().join("config.toml"),
            nix::sys::stat::Mode::from_bits_truncate(0o600),
        )
        .unwrap();
        let folder = Folder::open(dir.path()).unwrap();
        assert_eq!(folder.sha1("config.toml").unwrap(), None);
        assert!(folder.open_file("config.toml").is_err());
    }

    #[cfg(windows)]
    #[test]
    fn a_file_another_program_holds_says_so() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bad.zip");
        std::fs::write(&path, "zip").unwrap();
        let folder = Folder::open(dir.path()).unwrap();
        let busy = |error: io::Error| {
            assert_eq!(error.kind(), io::ErrorKind::ResourceBusy, "{error}");
            assert!(error.to_string().contains("open in another program"));
        };

        // Opened without letting others read it.
        let held = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap();
        busy(folder.open_file("bad.zip").unwrap_err());
        drop(held);

        // Locked, as Java locks `session.lock`: it opens, but reading it fails.
        let held = std::fs::File::options()
            .read(true)
            .write(true)
            .open(&path)
            .unwrap();
        held.lock().unwrap();
        let mut file = folder.open_file("bad.zip").unwrap().unwrap();
        let error =
            io::Read::read_to_end(&mut file, &mut Vec::new()).unwrap_err();
        busy(held_elsewhere(error, "bad.zip"));
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_from_one_place_in_the_folder_to_another_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("world")).unwrap();
        std::fs::write(dir.path().join("world").join("level.dat"), "world")
            .unwrap();
        let status = std::process::Command::new("cmd")
            .arg("/C")
            .arg("mklink")
            .arg("/J")
            .arg(dir.path().join("mods"))
            .arg(dir.path().join("world"))
            .output()
            .unwrap();
        assert!(status.status.success(), "{status:?}");
        let folder = Folder::open(dir.path()).unwrap();
        assert!(
            folder
                .write("mods/level.dat", &mut &b"replaced"[..])
                .is_err()
        );
        assert!(folder.open_dir(Some("mods")).is_err());
        assert_eq!(
            std::fs::read_to_string(dir.path().join("world").join("level.dat"))
                .unwrap(),
            "world"
        );
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_a_mod_planted_cannot_reach_outside() {
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret.db"), "secret").unwrap();
        let dir = tempfile::tempdir().unwrap();
        // Any account can make a junction where it may write; no privilege needed.
        let status = std::process::Command::new("cmd")
            .arg("/C")
            .arg("mklink")
            .arg("/J")
            .arg(dir.path().join("mods"))
            .arg(outside.path())
            .output()
            .unwrap();
        assert!(status.status.success(), "{status:?}");
        let folder = Folder::open(dir.path()).unwrap();
        // Read as no file at all: the link is never followed.
        assert_eq!(folder.sha1("mods/secret.db").unwrap(), None);
        assert!(folder.open_file("mods/secret.db").is_err());
        assert!(
            folder
                .write("mods/secret.db", &mut &b"overwritten"[..])
                .is_err()
        );
        assert_eq!(
            std::fs::read_to_string(outside.path().join("secret.db")).unwrap(),
            "secret"
        );
    }
}
