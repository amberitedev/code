//! The SQLite database in `db/core.db`, which also holds the engine's tables. Code queries it
//! directly with `sqlx`; there is no repository layer. Tests use [`memory`].

use std::{path::Path, time::Duration};

use rsfx::sql_sqlite::SqliteClient;
use sqlx::{
    Sqlite, Transaction,
    sqlite::{
        SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions,
    },
};

/// Open the database at `path`, creating it when missing, and apply Core's migrations and the
/// engine's. Core's own code queries its pool.
pub async fn open(path: &Path) -> color_eyre::Result<SqliteClient> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .foreign_keys(true)
        .journal_mode(SqliteJournalMode::Wal)
        // The engine shares this file and its write lock, and its long installs hold it.
        .busy_timeout(Duration::from_secs(30));
    // One connection, as Effect's SQLite client: on several, a write can starve past the busy
    // timeout.
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await?;
    migrate(&pool).await?;
    let sql = rsfx::sql_sqlite::sqlite_client::from_pool(pool);
    engine::state::db::migrate(&sql).await?;
    Ok(sql)
}

/// A transaction holding the write lock from its start. A deferred one that reads before it writes
/// fails at once, without waiting, when the engine writes in between.
pub async fn write(
    pool: &SqlitePool,
) -> sqlx::Result<Transaction<'static, Sqlite>> {
    pool.begin_with("BEGIN IMMEDIATE").await
}

/// A fresh migrated database in memory, for tests. One connection, because every in-memory
/// connection is its own database.
#[cfg(test)]
pub async fn memory() -> SqlitePool {
    let options = SqliteConnectOptions::new()
        .in_memory(true)
        .foreign_keys(true);
    let pool = sqlx::pool::PoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap();
    migrate(&pool).await.unwrap();
    pool
}

async fn migrate(pool: &SqlitePool) -> sqlx::Result<()> {
    sqlx::migrate!("./migrations").run(pool).await?;
    Ok(())
}

/// This Core's id, made on first start. It is the audience of every ticket the backend signs for
/// this Core.
pub async fn core_id(pool: &SqlitePool) -> sqlx::Result<String> {
    sqlx::query(
        "INSERT INTO core (id, core_id, created_at) VALUES (1, ?, unixepoch()) \
         ON CONFLICT (id) DO NOTHING",
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .execute(pool)
    .await?;
    sqlx::query_scalar("SELECT core_id FROM core WHERE id = 1")
        .fetch_one(pool)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn migrations_apply_from_empty() {
        let pool = memory().await;
        let tables: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM sqlite_master WHERE type = 'table' \
             AND name NOT LIKE 'sqlite_%' AND name != '_sqlx_migrations' ORDER BY name",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            tables,
            [
                "activity",
                "backend_owed",
                "backup_operations",
                "backup_schedules",
                "backups",
                "core",
                "follows",
                "pairing",
                "port_mappings",
                "restarts",
                "runs",
                "servers",
                "servers_to_remove",
                "sessions",
                "shared_players",
                "unconfirmed",
                "used_tickets",
                "users",
            ]
        );
    }

    #[tokio::test]
    async fn core_id_is_made_once() {
        let pool = memory().await;
        let first = core_id(&pool).await.unwrap();
        assert_eq!(core_id(&pool).await.unwrap(), first);
    }
}
