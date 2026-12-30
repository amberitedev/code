//! For tests: ends this process right before one of its changes to the disk, as a crash does.

use std::{
    process,
    sync::{
        LazyLock,
        atomic::{AtomicUsize, Ordering::Relaxed},
    },
};

/// The variable that says how many changes the process makes before it ends.
pub const DIE_AT: &str = "COPAL_FILES_DIE_AT";
/// How the process exits then.
pub const DIED: i32 = 86;

static LEFT: LazyLock<Option<AtomicUsize>> = LazyLock::new(|| {
    let left = std::env::var(DIE_AT).ok()?;
    Some(AtomicUsize::new(left.parse().expect("a number of changes")))
});

/// Called before each change.
pub(crate) fn step() {
    if let Some(left) = &*LEFT
        && left
            .try_update(Relaxed, Relaxed, |left| left.checked_sub(1))
            .is_err()
    {
        process::exit(DIED);
    }
}
