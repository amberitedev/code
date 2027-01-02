//! Files, without holding up the rest of the program.

use std::{
    fs::{self, File, OpenOptions},
    future::{pending, ready},
    io::{self, Read},
    panic::resume_unwind,
    path::Path,
    time::Duration,
};

use rsfx::schedule::{Options, Schedule};
use tokio::task::JoinError;

/// Runs `work` where it may wait for the disk. Once started it runs to its end, even when nobody
/// waits for it any more.
pub async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> T {
    match tokio::task::spawn_blocking(work)
        .await
        .map_err(JoinError::try_into_panic)
    {
        Ok(value) => value,
        Err(Ok(panic)) => resume_unwind(panic),
        // The runtime is ending, and everything that waits in it with it.
        Err(Err(_)) => pending().await,
    }
}

/// Waits until nobody else, in any program, has the lock at `path`. Dropping the file gives it back.
/// Asks again and again, because a thread that waits for it would keep our program from ending.
pub async fn lock(path: &Path) -> io::Result<File> {
    let path = path.to_owned();
    let mut options = File::options();
    options.write(true).create(true).truncate(false);
    // Whoever may open it, even only to read, can hold it forever.
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let file = blocking(move || open_with(&mut options, &path)).await?;
    let again = Options::from(Schedule::spaced(Duration::from_millis(100)))
        .r#while(|error| matches!(error, std::fs::TryLockError::WouldBlock));
    rsfx::retry(|| ready(file.try_lock()), again).await?;
    Ok(file)
}

/// Opens a file that a mod may have put there, to read it.
pub fn open_plain(path: &Path) -> io::Result<File> {
    open_with(File::options().read(true), path)
}

/// The same, to write at its end.
pub fn append_plain(path: &Path) -> io::Result<File> {
    open_with(File::options().append(true), path)
}

/// Refuses a link, which would lead to another file of ours, and a pipe, which would never end.
fn open_with(options: &mut OpenOptions, path: &Path) -> io::Result<File> {
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::custom_flags(
        options,
        libc::O_NOFOLLOW | libc::O_NONBLOCK,
    );
    #[cfg(windows)]
    std::os::windows::fs::OpenOptionsExt::custom_flags(
        options,
        windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT,
    );
    let file = options.open(path)?;
    if file.metadata()?.is_file() {
        Ok(file)
    } else {
        let error = format!("{} is not a plain file", path.display());
        Err(io::Error::other(error))
    }
}

/// The same, for the few words that a server or we wrote down.
pub fn read_plain(path: &Path) -> io::Result<String> {
    let mut text = String::new();
    let mut file = open_plain(path)?.take(64 * 1024);
    file.read_to_string(&mut text)?;
    if file.limit() == 0 {
        let error = format!("{} is too big", path.display());
        return Err(io::Error::other(error));
    }
    Ok(text)
}

/// A new file in the place of what is there, for appending. Never writes through a link.
pub fn create_new(path: &Path) -> io::Result<File> {
    remove(path)?;
    File::options().append(true).create_new(true).open(path)
}

/// The same, for a file that a program keeps open to write as long as it runs, so that [`has_writer`]
/// sees that it does. On Unix that is a lock, which every copy of this file shares, also the one that
/// another program is started with.
pub fn create_held(path: &Path) -> io::Result<File> {
    #[cfg(windows)]
    {
        create_new(path)
    }
    #[cfg(unix)]
    {
        // Locked before it has its name, as somebody who looks would be in the way.
        let unnamed = path.with_added_extension("new");
        let file = create_new(&unnamed)?;
        file.try_lock()?;
        remove(path)?;
        fs::rename(&unnamed, path)?;
        Ok(file)
    }
}

/// Whether anybody still has this file of [`create_held`] open to write. The system lets go of it with
/// the last program that has, however that one ended.
pub fn has_writer(path: &Path) -> io::Result<bool> {
    // What a mod may have put there instead is not that file, and must not be in the way forever.
    if !found(fs::symlink_metadata(path))?.is_some_and(|it| it.is_file()) {
        return Ok(false);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;

        use windows_sys::Win32::{
            Foundation::ERROR_SHARING_VIOLATION,
            Storage::FileSystem::{FILE_SHARE_DELETE, FILE_SHARE_READ},
        };

        // Windows refuses this while somebody does what it does not share.
        let mut alone = File::options();
        alone
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE);
        match open_with(&mut alone, path) {
            Err(error)
                if error.raw_os_error()
                    == Some(ERROR_SHARING_VIOLATION as i32) =>
            {
                Ok(true)
            }
            opened => found(opened).map(|_| false),
        }
    }
    #[cfg(unix)]
    {
        let Some(file) = found(open_plain(path))? else {
            return Ok(false);
        };
        // Shared, so that two who look at once do not see each other.
        match file.try_lock_shared() {
            Ok(()) => Ok(false),
            Err(fs::TryLockError::WouldBlock) => Ok(true),
            Err(fs::TryLockError::Error(error)) => Err(error),
        }
    }
}

/// A mod can make a folder where our file goes, so that goes too. What a link leads to stays.
pub fn remove(path: &Path) -> io::Result<()> {
    let is_folder = fs::symlink_metadata(path).is_ok_and(|it| it.is_dir());
    let removed = if is_folder {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    };
    found(removed).map(drop)
}

/// `None` for a file that is not there.
pub fn found<T>(result: io::Result<T>) -> io::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use rsfx::clock;

    use super::*;

    #[tokio::test(start_paused = true)]
    async fn waits_for_as_long_as_another_has_the_lock() {
        let path = std::env::temp_dir()
            .join(format!("copal-run-lock-{}", std::process::id()));
        let first = lock(&path).await.unwrap();
        let mut second = std::pin::pin!(lock(&path));
        let hour = Duration::from_hours(1);
        clock::timeout(hour, second.as_mut()).await.unwrap_err();
        drop(first);
        second.await.unwrap();
        std::fs::remove_file(&path).unwrap();
    }
}
