//! The tables `placed_files` and `file_transactions`.

use std::collections::BTreeMap;

use copal_files::TxId;
use rsfx::sql::Transaction;
use rsfx::sql_sqlite::SqliteClient;
use sqlx::Sqlite;

use super::Placed;
use crate::{ContentSourceKind, RecordError};

/// What a pack or a share placed in the instance, by the path each file has while it is on.
pub async fn placed_files(
    pool: &SqliteClient,
    instance_id: &str,
) -> Result<BTreeMap<String, Placed>, RecordError> {
    let rows: Vec<(String, String, String, Option<String>, bool)> = sqlx::query_as(
        "SELECT path, sha1, source_kind, project_id, enabled FROM placed_files WHERE instance_id = ?",
    )
    .bind(instance_id)
    .fetch_all(pool)
    .await?;
    rows.into_iter()
        .map(|(path, sha1, by, project_id, on)| {
            let by = ContentSourceKind::parse(&by)?;
            Ok((
                path,
                Placed {
                    sha1,
                    by,
                    project_id,
                    on,
                },
            ))
        })
        .collect()
}

/// Writes down what was placed at `path`, or forgets it.
pub async fn set_placed_file(
    tx: &mut Transaction<Sqlite>,
    instance_id: &str,
    path: &str,
    placed: Option<&Placed>,
) -> Result<(), RecordError> {
    let Some(placed) = placed else {
        sqlx::query(
            "DELETE FROM placed_files WHERE instance_id = ? AND path = ?",
        )
        .bind(instance_id)
        .bind(path)
        .execute(&mut *tx)
        .await?;
        return Ok(());
    };
    sqlx::query(
        "INSERT OR REPLACE INTO placed_files (instance_id, path, sha1, source_kind, project_id, enabled) \
         VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(instance_id)
    .bind(path)
    .bind(&placed.sha1)
    .bind(placed.by.as_str())
    .bind(&placed.project_id)
    .bind(placed.on)
    .execute(&mut *tx)
    .await?;
    Ok(())
}

/// Makes `placed` all that is written down for the instance.
pub async fn set_placed_files(
    tx: &mut Transaction<Sqlite>,
    instance_id: &str,
    placed: &BTreeMap<String, Placed>,
) -> Result<(), RecordError> {
    sqlx::query("DELETE FROM placed_files WHERE instance_id = ?")
        .bind(instance_id)
        .execute(&mut *tx)
        .await?;
    for (path, placed) in placed {
        set_placed_file(&mut *tx, instance_id, path, Some(placed)).await?;
    }
    Ok(())
}

/// Says that the files of the instance start to change, before the first one does.
pub(super) async fn begin(
    pool: &SqliteClient,
    instance_id: &str,
) -> Result<(), RecordError> {
    sqlx::query(
        "INSERT OR REPLACE INTO file_transactions (instance_id) VALUES (?)",
    )
    .bind(instance_id)
    .execute(pool)
    .await?;
    Ok(())
}

/// Says that the rows that go with the files are in, as the last of their SQL transaction.
pub(super) async fn commit(
    tx: &mut Transaction<Sqlite>,
    instance_id: &str,
    id: TxId,
) -> Result<(), RecordError> {
    sqlx::query(
        "UPDATE file_transactions SET committed_id = ? WHERE instance_id = ?",
    )
    .bind(id.to_string())
    .bind(instance_id)
    .execute(&mut *tx)
    .await?;
    Ok(())
}

pub(super) async fn is_committed(
    pool: &SqliteClient,
    instance_id: &str,
    id: TxId,
) -> Result<bool, RecordError> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM file_transactions WHERE instance_id = ? AND committed_id = ?)",
    )
    .bind(instance_id)
    .bind(id.to_string())
    .fetch_one(pool)
    .await?)
}

/// Says that the files of the instance are all old or all new.
pub(super) async fn end(
    pool: &SqliteClient,
    instance_id: &str,
) -> Result<(), RecordError> {
    sqlx::query("DELETE FROM file_transactions WHERE instance_id = ?")
        .bind(instance_id)
        .execute(pool)
        .await?;
    Ok(())
}

/// The instances whose files may be half old and half new.
pub(super) async fn unfinished(
    pool: &SqliteClient,
) -> Result<Vec<String>, RecordError> {
    Ok(
        sqlx::query_scalar("SELECT instance_id FROM file_transactions")
            .fetch_all(pool)
            .await?,
    )
}
