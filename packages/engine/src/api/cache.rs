use crate::Engine;
use crate::state::CachedEntry;

/// Forgets what was downloaded about content and game versions, and the hashes of files, so all of
/// it is found out again.
pub async fn clear_cache(state: &Engine) -> crate::Result<()> {
    CachedEntry::purge_downloaded(&state.pool).await?;
    state.content.hashes.clear().await?;
    state.games.versions.clear().await
}
