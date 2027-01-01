//! What a write tells whoever watches the shares of instances.

use crate::state::Engine;
use ::instances::changes::keys;

rsfx::import!({
    ShareList, SharedInstanceSummary
} from "@amberite/contracts/backend");

/// An instance's share changed on the backend, through this engine or as the backend said.
pub fn share(engine: &Engine, instance_id: &str) {
    engine
        .pool
        .reactivity()
        .invalidate([keys::share(instance_id)]);
}

/// What the backend said changed of a share.
pub enum ShareChange {
    /// Its name or icon, as they are now.
    Details(SharedInstanceSummary),
    /// The version members install, now this one.
    Version(i32),
    /// Who is in it, or whether the account still is.
    Other,
}

impl ShareChange {
    /// A `SharedInstanceChanged` of the backend's.
    pub fn of(
        list: &ShareList,
        summary: Option<SharedInstanceSummary>,
    ) -> Self {
        match (list, summary) {
            (ShareList::Users, Some(summary)) => Self::Details(summary),
            (ShareList::Versions, Some(summary)) => {
                Self::Version(summary.version)
            }
            (_, None) => Self::Other,
        }
    }
}

/// The backend said share `shared_instance_id` changed: each instance here that follows it reads
/// its share again, from the backend unless `change` says all of it.
pub async fn shared(
    engine: &Engine,
    shared_instance_id: &str,
    change: ShareChange,
) -> crate::Result<()> {
    match change {
        ShareChange::Details(summary) => engine.shares.renamed(&summary).await,
        ShareChange::Version(version) => {
            if !engine.shares.changed(shared_instance_id, version) {
                return Ok(());
            }
        }
        ShareChange::Other => engine.shares.forget(shared_instance_id),
    }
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

/// The backend tells of each change to a share from here on. Any may have changed while nobody was
/// told, such as while the App was offline.
pub fn shares(engine: &Engine) {
    engine.shares.told(true);
    engine.pool.reactivity().invalidate([keys::SHARES]);
}

/// The backend no longer tells of changes to shares.
pub fn shares_untold(engine: &Engine) {
    engine.shares.told(false);
}
