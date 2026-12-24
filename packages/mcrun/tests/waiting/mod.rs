//! Minecraft is another program and announces nothing, so tests of it can only look again.

use std::{
    thread::sleep,
    time::{Duration, Instant},
};

/// Looks until it is `done`, and tells whether that was within `limit`.
pub fn until(limit: Duration, mut done: impl FnMut() -> bool) -> bool {
    let started = Instant::now();
    while !done() {
        if started.elapsed() > limit {
            return false;
        }
        sleep(Duration::from_millis(100));
    }
    true
}
