use rsfx::sql::Transaction;
use rsfx::sql_sqlite::SqliteClient;
use sqlx::Sqlite;

pub(in crate::state::content_store) async fn retain(
    tx: &mut Transaction<Sqlite>,
    kind: &str,
    owner: &str,
    sha512: &str,
) -> crate::Result<()> {
    sqlx::query!("INSERT OR IGNORE INTO store_retained_refs (owner_kind, owner_id, blob_sha512) VALUES (?, ?, ?)", kind, owner, sha512).execute(&mut *tx).await?;
    Ok(())
}

/// The owner kind of a content file that did not come from Modrinth. Cleanup keeps it until Modrinth
/// turns out to have it: any other address may be gone by then.
pub(in crate::state::content_store) const LAST_COPY: &str = "last_copy";

/// Keep `sha512` as a [`LAST_COPY`], unless it came from Modrinth.
pub(in crate::state::content_store) async fn retain_last_copy(
    tx: &mut Transaction<Sqlite>,
    sha512: &str,
) -> crate::Result<()> {
    sqlx::query!("INSERT OR IGNORE INTO store_retained_refs (owner_kind, owner_id, blob_sha512) SELECT 'last_copy', sha512, sha512 FROM store_blobs WHERE sha512 = ? AND sources NOT LIKE '%https://cdn.modrinth.com/%'", sha512).execute(&mut *tx).await?;
    Ok(())
}

pub(in crate::state::content_store) async fn release(
    tx: &mut Transaction<Sqlite>,
    kind: &str,
    owner: &str,
) -> crate::Result<()> {
    sqlx::query!(
        "DELETE FROM store_retained_refs WHERE owner_kind = ? AND owner_id = ?",
        kind,
        owner
    )
    .execute(&mut *tx)
    .await?;
    Ok(())
}

pub(in crate::state::content_store) async fn referenced_files(
    pool: &SqliteClient,
) -> crate::Result<Vec<String>> {
    Ok(sqlx::query_scalar!("SELECT blob_sha512 FROM store_instance_files UNION SELECT blob_sha512 FROM store_retained_refs").fetch_all(pool).await?)
}

pub async fn retained_owners(
    pool: &SqliteClient,
    kind: &str,
) -> crate::Result<Vec<String>> {
    Ok(sqlx::query_scalar!("SELECT DISTINCT owner_id FROM store_retained_refs WHERE owner_kind = ?", kind).fetch_all(pool).await?)
}
