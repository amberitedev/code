//! The engine's tables, in the host's database. A host opens one database, runs [`migrate`] on
//! it beside its own migrations, and hands the client to the engine in `EngineConfig`.

use rsfx::sql_sqlite::SqliteClient;
use rsfx::sql_sqlite::sqlite_migrator::{self, MigratorError, MigratorOptions};

/// Where the engine records its migrations, apart from the host's.
pub const MIGRATIONS_TABLE: &str = "engine_migrations";

/// Every table the engine adds to the host's database.
pub const TABLES: &[&str] = &[
    "attached_world_data",
    "engine_metadata",
    "engine_migrations",
    "file_transactions",
    "instance_content_entries",
    "instance_content_group_memberships",
    "instance_content_groups",
    "instance_content_locks",
    "instance_content_set_remote_refs",
    "instance_content_set_sync_state",
    "instance_content_sets",
    "instance_content_update_checks",
    "instance_files",
    "instance_icon_configs",
    "instance_launch_overrides",
    "instance_links",
    "instance_quarantines",
    "instance_servers",
    "instances",
    "java_versions",
    "modpack_files",
    "placed_files",
    "running_games",
    "share_history",
    "shared_instance_applied_files",
    "store_instance_files",
    "store_operations",
    "store_retained_refs",
];

/// Adds the engine's tables to `sql`'s database, or catches them up.
pub async fn migrate(sql: &SqliteClient) -> Result<(), MigratorError> {
    let migrations = sqlite_migrator::from_record([
        ("1_init", include_str!("../../migrations/1_init.sql")),
        // The share history table is the same as Core's.
        ("2_share_history", sharing::history::SCHEMA),
    ]);
    sqlite_migrator::run(
        sql,
        MigratorOptions {
            table: MIGRATIONS_TABLE.to_owned(),
            ..MigratorOptions::new(migrations)
        },
    )
    .await
    .map(drop)
}

/// A database in `dir` with the engine's tables, for tests.
#[cfg(test)]
pub(crate) async fn open_in(dir: &std::path::Path) -> SqliteClient {
    std::fs::create_dir_all(dir).unwrap();
    let sql = rsfx::sql_sqlite::sqlite_client::make(
        rsfx::sql_sqlite::SqliteClientConfig {
            filename: dir.join("test.db"),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    migrate(&sql).await.unwrap();
    sql
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn the_engine_adds_only_its_tables() {
        let dir = tempfile::tempdir().unwrap();
        let sql = super::open_in(dir.path()).await;
        let tables: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
        )
        .fetch_all(&sql)
        .await
        .unwrap();
        assert_eq!(tables, super::TABLES);
    }
}
