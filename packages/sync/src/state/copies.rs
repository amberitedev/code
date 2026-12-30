use crate::state::SyncedOptions;

/// Gives `copy`, whose files are copies of `source`'s, everything syncing knows about `source`:
/// what it shares, and what it last wrote to those files. Without the second, a copied
/// `servers.dat` adds its servers to everyone's list again. Replaces what an earlier try left.
pub async fn copy_instance_rows(
    state: &SyncedOptions,
    source: &str,
    copy: &str,
) -> engine::Result<()> {
    let _guard = state.lock().await;
    let mut tx = state.db().begin().await?;
    // Its checkpoints go with it.
    sqlx::query!(
        "DELETE FROM instance_sync_preferences WHERE instance_id = ?",
        copy,
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        "DELETE FROM instance_server_pack_state WHERE instance_id = ?",
        copy,
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        "DELETE FROM instance_server_list WHERE instance_id = ?",
        copy,
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        "DELETE FROM instance_server_projection_entries WHERE instance_id = ?",
        copy,
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        "
		INSERT INTO instance_sync_preferences
			(instance_id, feature, enabled)
		SELECT ?, feature, enabled
		FROM instance_sync_preferences
		WHERE instance_id = ?
		",
        copy,
        source,
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        "
		INSERT INTO instance_sync_checkpoints
			(instance_id, feature, variant, expected_sha1,
			 merge_base, source_revision, status, link_mode)
		SELECT ?, feature, variant, expected_sha1,
			merge_base, source_revision, status, link_mode
		FROM instance_sync_checkpoints
		WHERE instance_id = ?
		",
        copy,
        source,
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        "
		INSERT INTO instance_server_pack_state
			(instance_id, version_id)
		SELECT ?, version_id
		FROM instance_server_pack_state
		WHERE instance_id = ?
		",
        copy,
        source,
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        "
		INSERT INTO instance_server_list
			(instance_id, id, source, excluded_synced_server_id, nbt, position)
		SELECT ?, id, source, excluded_synced_server_id, nbt, position
		FROM instance_server_list
		WHERE instance_id = ?
		",
        copy,
        source,
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        "
		INSERT INTO instance_server_projection_entries
			(instance_id, owner, server_id, nbt, position)
		SELECT ?, owner, server_id, nbt, position
		FROM instance_server_projection_entries
		WHERE instance_id = ?
		",
        copy,
        source,
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}
