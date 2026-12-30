use crate::state::content_store::{FileStorageKind, InstanceFileStorage};
use rsfx::sql::Transaction;
use rsfx::sql_sqlite::SqliteClient;
use sqlx::Sqlite;

pub(crate) async fn instance_storage(
    pool: &SqliteClient,
    instance_id: &str,
) -> crate::Result<Vec<InstanceFileStorage>> {
    Ok(sqlx::query_as!(
		InstanceFileStorage,
		r#"SELECT binding.file_id, binding.blob_sha512, binding.materialization_kind AS "storage_kind: _" FROM store_instance_files binding INNER JOIN instance_files file ON file.id = binding.file_id WHERE file.instance_id = ?"#,
		instance_id
	).fetch_all(pool).await?)
}

pub(crate) async fn file_storage(
    pool: &SqliteClient,
    file_id: &str,
) -> crate::Result<Option<InstanceFileStorage>> {
    Ok(sqlx::query_as!(
		InstanceFileStorage,
		r#"SELECT file_id, blob_sha512, materialization_kind AS "storage_kind: _" FROM store_instance_files WHERE file_id = ?"#,
		file_id
	).fetch_optional(pool).await?)
}

pub(crate) async fn set_file_storage(
    tx: &mut Transaction<Sqlite>,
    file_id: &str,
    sha512: &str,
    storage_kind: FileStorageKind,
) -> crate::Result<()> {
    sqlx::query!("INSERT INTO store_instance_files (file_id, blob_sha512, materialization_kind) VALUES (?, ?, ?) ON CONFLICT(file_id) DO UPDATE SET blob_sha512 = excluded.blob_sha512, materialization_kind = excluded.materialization_kind", file_id, sha512, storage_kind as _)
		.execute(&mut *tx).await?;
    Ok(())
}

pub(crate) async fn remove_file_storage(
    tx: &mut Transaction<Sqlite>,
    file_id: &str,
) -> crate::Result<()> {
    sqlx::query!(
        "DELETE FROM store_instance_files WHERE file_id = ?",
        file_id
    )
    .execute(&mut *tx)
    .await?;
    Ok(())
}

/// What the copies in instances take.
pub(in crate::state::content_store) async fn copied_bytes(
    pool: &SqliteClient,
) -> crate::Result<u64> {
    let bytes = sqlx::query_scalar!(r#"SELECT COALESCE(SUM(file.size), 0) AS "bytes!: i64" FROM store_instance_files binding INNER JOIN instance_files file ON file.id = binding.file_id WHERE file.missing = 0"#).fetch_one(pool).await?;
    Ok(bytes.cast_unsigned())
}
