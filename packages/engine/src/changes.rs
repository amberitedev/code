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
    /// The worlds and servers played lately, across every instance.
    pub const RECENT_WORLDS: &str = "recent-worlds";

    /// One instance's row.
    pub fn instance(id: &str) -> String {
        format!("instance:{id}")
    }

    /// The files in one instance's folder.
    pub fn files(id: &str) -> String {
        format!("files:{id}")
    }

    /// One instance's content groups.
    pub fn content_groups(id: &str) -> String {
        format!("content-groups:{id}")
    }

    /// One instance's worlds and servers.
    pub fn worlds(id: &str) -> String {
        format!("worlds:{id}")
    }

    /// Every instance's share, as the backend holds it.
    pub const SHARES: &str = "shares";

    /// What one instance's share holds on the backend: its members, invite links and versions.
    /// These reads cost backend calls, so only a change to the share invalidates them.
    pub fn share(id: &str) -> String {
        format!("share:{id}")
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

/// An instance's content groups changed, or went with it. Its content did not, so nobody reads
/// that again.
pub fn content_groups(engine: &Engine, instance_id: &str) {
    engine
        .pool
        .reactivity()
        .invalidate([keys::content_groups(instance_id)]);
}

/// An instance's worlds or servers changed, or a game in it joined a server.
pub fn worlds(engine: &Engine, instance_id: &str) {
    engine.pool.reactivity().invalidate([
        keys::worlds(instance_id),
        keys::RECENT_WORLDS.to_owned(),
    ]);
}

/// An instance's share changed on the backend, through this engine or as the backend said.
pub fn share(engine: &Engine, instance_id: &str) {
    engine
        .pool
        .reactivity()
        .invalidate([keys::share(instance_id)]);
}

/// The backend said share `shared_instance_id` changed: each instance here that follows it reads
/// its share again.
pub async fn shared(
    engine: &Engine,
    shared_instance_id: &str,
) -> crate::Result<()> {
    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT instance_id FROM instance_links WHERE shared_instance_id = ?",
    )
    .bind(shared_instance_id)
    .fetch_all(&engine.pool)
    .await?;
    engine
        .pool
        .reactivity()
        .invalidate(ids.iter().map(|id| keys::share(id)));
    Ok(())
}

/// Any share may have changed while nobody was told, such as while the App was offline.
pub fn shares(engine: &Engine) {
    engine.pool.reactivity().invalidate([keys::SHARES]);
}

/// The App's screenshots changed.
pub fn screenshots(engine: &Engine) {
    engine.pool.reactivity().invalidate([keys::SCREENSHOTS]);
}

/// A game started or exited, or its play time was saved: the instance list and the recent
/// worlds show both.
pub fn play(engine: &Engine) {
    engine
        .pool
        .reactivity()
        .invalidate([keys::INSTANCES, keys::RECENT_WORLDS]);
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
