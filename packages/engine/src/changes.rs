//! What a write tells whoever watches. The engine's lists are `sql.reactive` queries on these
//! Reactivity [`keys`]: a write invalidates the keys of what it changed, and each list that
//! watches one reads itself again. A write that skips these reaches no watcher.

mod shares;

pub use self::shares::{ShareChange, share, shared, shares, shares_untold};
use rsfx::PubSub;
use rsfx::sql_sqlite::SqliteClient;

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

    /// What Modrinth says about installed content, in every instance.
    pub const CONTENT_NAMES: &str = "content-names";

    /// Every instance's share, as the backend holds it.
    pub const SHARES: &str = "shares";

    /// What one instance's share holds on the backend: its members, invite links and versions.
    /// These reads cost backend calls, so only a change to the share invalidates them.
    pub fn share(id: &str) -> String {
        format!("share:{id}")
    }
}

/// An instance was made, edited or removed. Screenshots read again too: they show its name.
pub fn instance(pool: &SqliteClient, instance_id: &str) {
    pool.reactivity().invalidate([
        keys::INSTANCES.to_owned(),
        keys::instance(instance_id),
        keys::SCREENSHOTS.to_owned(),
    ]);
}

/// An instance's content was synced with its folder, or an install of content ended.
pub fn content(pool: &SqliteClient, instance_id: &str) {
    pool.reactivity()
        .invalidate([keys::INSTANCES.to_owned(), keys::instance(instance_id)]);
}

/// An instance's content groups changed, or went with it. Its content did not, so nobody reads
/// that again.
pub fn content_groups(pool: &SqliteClient, instance_id: &str) {
    pool.reactivity()
        .invalidate([keys::content_groups(instance_id)]);
}

/// New names of installed content were saved.
pub(crate) fn content_names(pool: &SqliteClient) {
    pool.reactivity().invalidate([keys::CONTENT_NAMES]);
}

/// An instance's worlds or servers changed, or a game in it joined a server.
pub fn worlds(pool: &SqliteClient, instance_id: &str) {
    pool.reactivity().invalidate([
        keys::worlds(instance_id),
        keys::RECENT_WORLDS.to_owned(),
    ]);
}

/// The App's screenshots changed.
pub fn screenshots(pool: &SqliteClient) {
    pool.reactivity().invalidate([keys::SCREENSHOTS]);
}

/// A game started or exited, or its play time was saved: the instance list and the recent
/// worlds show both.
pub fn play(pool: &SqliteClient) {
    pool.reactivity()
        .invalidate([keys::INSTANCES, keys::RECENT_WORLDS]);
}

/// Something in an instance's folder changed on disk.
pub(crate) fn files(pool: &SqliteClient, instance_id: &str) {
    pool.reactivity().invalidate([keys::files(instance_id)]);
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChangedPaths {
    pub instance_id: String,
    pub paths: Vec<String>,
}

/// Files in an instance changed, as paths relative to its folder. Whoever reads `told` hears them.
pub(crate) fn paths(
    pool: &SqliteClient,
    told: &PubSub<ChangedPaths>,
    instance_id: &str,
    paths: Vec<String>,
) {
    files(pool, instance_id);
    told.try_publish(ChangedPaths {
        instance_id: instance_id.to_owned(),
        paths,
    });
}
