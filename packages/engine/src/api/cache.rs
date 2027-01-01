use crate::Engine;

/// Forgets what was downloaded about content and game versions, and the hashes of files, so all of
/// it is found out again.
pub async fn clear_cache(state: &Engine) -> crate::Result<()> {
    state.modrinth.clear_files().await?;
    state.modrinth_content.installed.clear().await?;
    state.content_files.hashes.clear().await?;
    state.games.versions.clear().await
}
