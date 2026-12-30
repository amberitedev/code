use rsfx::sql::SqlError;
use rsfx::sql_sqlite::SqliteClient;

/// `None` when there is no such instance.
pub(super) async fn is_server(
    id: &str,
    pool: &SqliteClient,
) -> Result<Option<bool>, SqlError> {
    Ok(sqlx::query_scalar!(
        r#"SELECT kind = 'server' AS "server!: bool" FROM instances WHERE id = ?"#,
        id,
    )
    .fetch_optional(pool)
    .await?)
}

/// The player's instance the server is linked to.
pub(super) async fn parent(
    server_id: &str,
    pool: &SqliteClient,
) -> Result<Option<String>, SqlError> {
    let parent = sqlx::query_scalar!(
        "SELECT parent_instance_id FROM instance_links WHERE instance_id = ?",
        server_id,
    )
    .fetch_optional(pool)
    .await?;
    Ok(parent.flatten())
}

/// Links the server to a player's instance, or with no `parent_id` unlinks it. Its content stays
/// either way.
pub(crate) async fn set_parent(
    server_id: &str,
    parent_id: Option<&str>,
    pool: &SqliteClient,
) -> Result<(), SqlError> {
    sqlx::query!(
        "UPDATE instance_links SET parent_instance_id = ? WHERE instance_id = ?",
        parent_id,
        server_id,
    )
    .execute(pool)
    .await?;
    Ok(())
}

pub(super) async fn has_servers(
    instance_id: &str,
    pool: &SqliteClient,
) -> Result<bool, SqlError> {
    Ok(sqlx::query_scalar!(
        r#"
		SELECT EXISTS (
			SELECT 1 FROM instance_links WHERE parent_instance_id = ?
		) AS "found!: bool"
		"#,
        instance_id,
    )
    .fetch_one(pool)
    .await?)
}
