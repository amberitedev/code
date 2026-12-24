//! Files, without holding up the rest of the program.

use std::{
    fs::File,
    future::{pending, ready},
    io,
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
    let file = tokio::fs::File::create(path).await?.into_std().await;
    let again = Options::from(Schedule::spaced(Duration::from_millis(100)))
        .r#while(|error| matches!(error, std::fs::TryLockError::WouldBlock));
    rsfx::retry(|| ready(file.try_lock()), again).await?;
    Ok(file)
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
            .join(format!("mcrun-lock-{}", std::process::id()));
        let first = lock(&path).await.unwrap();
        let mut second = std::pin::pin!(lock(&path));
        let hour = Duration::from_hours(1);
        clock::timeout(hour, second.as_mut()).await.unwrap_err();
        drop(first);
        second.await.unwrap();
        std::fs::remove_file(&path).unwrap();
    }
}
