use crate::Engine;
use crate::state::CachedEntry;

/// Forgets what was downloaded about content and game versions, so it is downloaded again.
pub async fn clear_cache(state: &Engine) -> crate::Result<()> {
    CachedEntry::purge_downloaded(&state.pool).await?;
    state.game_versions.clear().await
}
