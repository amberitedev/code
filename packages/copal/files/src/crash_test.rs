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

static LEFT: LazyLock<AtomicUsize> = LazyLock::new(|| {
    let left = std::env::var(DIE_AT);
    AtomicUsize::new(left.map_or(usize::MAX, |left| {
        left.parse().expect("a number of changes")
    }))
});

/// Ends this process after `changes` more, whatever [`DIE_AT`] said.
pub fn die_at(changes: usize) {
    LEFT.store(changes, Relaxed);
}

/// Called before each change. A host calls it before its own, so they count too.
pub fn step() {
    let left = LEFT.try_update(Relaxed, Relaxed, |left| left.checked_sub(1));
    if left.is_err() {
        process::exit(DIED);
    }
}
