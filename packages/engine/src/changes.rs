//! What a write tells whoever watches. The engine's lists are `sql.reactive` queries on these
//! Reactivity [`keys`]: a write invalidates the keys of what it changed, and each list that
//! watches one reads itself again. A write that skips these reaches no watcher.

use crate::feeds::ChangedPaths;
use crate::state::Engine;

/// The Reactivity keys the engine's lists read on.
pub mod keys {
    /// The instance list.
    pub const INSTANCES: &str = "instances";
    /// Every instance's screenshots, as the App lists them.
    pub const SCREENSHOTS: &str = "screenshots";

    /// One instance's row.
    pub fn instance(id: &str) -> String {
        format!("instance:{id}")
    }

    /// The files in one instance's folder.
    pub fn files(id: &str) -> String {
        format!("files:{id}")
    }

    /// One instance's worlds and servers.
    pub fn worlds(id: &str) -> String {
        format!("worlds:{id}")
    }
}

/// An instance was made, edited or removed. Screenshots read again too: they show its name.
pub fn instance(engine: &Engine, instance_id: &str) {
    engine.pool.reactivity().invalidate([
        keys::INSTANCES.to_owned(),
        keys::instance(instance_id),
        keys::SCREENSHOTS.to_owned(),
    ]);
}

/// An instance's content was synced with its folder, or an install of content ended.
pub fn content(engine: &Engine, instance_id: &str) {
    engine
        .pool
        .reactivity()
        .invalidate([keys::INSTANCES.to_owned(), keys::instance(instance_id)]);
}

/// An instance's worlds or servers changed, or a game in it joined a server.
pub fn worlds(engine: &Engine, instance_id: &str) {
    engine
        .pool
        .reactivity()
        .invalidate([keys::worlds(instance_id)]);
}

/// The App's screenshots changed.
pub fn screenshots(engine: &Engine) {
    engine.pool.reactivity().invalidate([keys::SCREENSHOTS]);
}

/// A game started or exited, or its play time was saved: the instance list shows both.
pub fn play(engine: &Engine) {
    engine.pool.reactivity().invalidate([keys::INSTANCES]);
}

/// Something in an instance's folder changed on disk.
pub(crate) fn files(engine: &Engine, instance_id: &str) {
    engine
        .pool
        .reactivity()
        .invalidate([keys::files(instance_id)]);
}

/// Files in an instance changed, as paths relative to its folder. The host hears them on
/// [`crate::feeds::Feeds::paths`].
pub(crate) fn paths(engine: &Engine, instance_id: &str, paths: Vec<String>) {
    files(engine, instance_id);
    engine.feeds.paths().try_publish(ChangedPaths {
        instance_id: instance_id.to_owned(),
        paths,
    });
}
