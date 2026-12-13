use anyhow::Context;
use contracts::Side;
use engine::{AccountEndpoints, Engine, EngineConfig, EventSink};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::broadcast;

use crate::local_api::events::AppEvent;
use crate::state::{Desktop, DesktopState};

const LOGS_FOLDER: &str = "launcher_logs";

/// The folder holding app.db and the launcher logs: `AMBERITE_CONFIG_DIR`, else the OS data folder.
/// Instances and engine.db live here too unless settings name another data directory.
pub fn resolve(identifier: &str) -> anyhow::Result<PathBuf> {
    std::env::var_os("AMBERITE_CONFIG_DIR")
        .map(PathBuf::from)
        .or_else(|| Some(dirs::data_dir()?.join(identifier)))
        .context("could not find the application directory")
}

pub fn logs_dir(identifier: &str) -> anyhow::Result<PathBuf> {
    Ok(resolve(identifier)?.join(LOGS_FOLDER))
}

/// Opens app.db, finishes a pending data-directory move and reads the limits, then opens the
/// engine on the data where it now is. A failed move keeps its `directory_move_*` code.
pub async fn open(
    settings_dir: PathBuf,
    events: EventSink,
    app_events: broadcast::Sender<AppEvent>,
    accounts: Option<AccountEndpoints>,
    persistence: rsfx::persistence::BackingPersistence,
) -> anyhow::Result<Desktop> {
    let sql = crate::db::open(&settings_dir).await?;
    let db = sql.pool().clone();
    let settings = crate::settings::client(&sql).await?;
    let data_dir = engine::settings::prepare_data_dir(
        &settings_dir,
        settings.custom_dir.as_deref().map(Path::new),
        previous_dir(&sql).await?.as_deref().map(Path::new),
        &sql,
        &events,
        async |dir: &Path| {
            let dir = dir.to_string_lossy();
            let commit = sqlx::query(
                "UPDATE settings SET custom_dir = ?1, prev_custom_dir = ?1",
            )
            .bind(dir.as_ref())
            .execute(&sql);
            sql.reactivity()
                .mutation([crate::settings::CLIENT], commit)
                .await?;
            Ok(())
        },
    )
    .await?;
    let state = Arc::new(DesktopState::new(db, app_events));
    let config = EngineConfig {
        db: sql,
        instances_dir: data_dir.join(engine::INSTANCES_FOLDER_NAME),
        data_dir,
        logs_dir: Some(settings_dir.join(LOGS_FOLDER)),
        metadata_dir: None,
        side: Side::Client,
        max_concurrent_downloads: settings.max_concurrent_downloads as usize,
        max_concurrent_writes: settings.max_concurrent_writes as usize,
        events,
        accounts,
        hooks: Some(Arc::new(crate::hooks::DesktopHooks::new(Arc::clone(
            &state,
        )))),
        user_agent: crate::user_agent(),
        persistence,
    };
    Ok(Desktop::new(Engine::new(config).await?, state))
}

/// Drops a pending data-directory move, so the next start opens the previous directory.
pub async fn cancel_directory_change(identifier: &str) -> anyhow::Result<()> {
    let settings_dir = resolve(identifier)?;
    let sql = crate::db::open(&settings_dir).await?;
    let db = sql.pool();
    let previous = previous_dir(&sql).await?;
    engine::settings::cancel_directory_change(
        &sql,
        previous.as_deref().map(Path::new),
    )
    .await?;
    if previous.is_some() {
        sqlx::query("UPDATE settings SET custom_dir = prev_custom_dir")
            .execute(db)
            .await?;
    }
    db.close().await;
    Ok(())
}

/// The data directory a pending move started from, which only a move reads.
async fn previous_dir(
    sql: &rsfx::sql_sqlite::SqliteClient,
) -> engine::Result<Option<String>> {
    Ok(sqlx::query_scalar("SELECT prev_custom_dir FROM settings")
        .fetch_one(sql)
        .await?)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// An App on `dir` whose events nobody reads.
    pub(crate) async fn open(
        dir: &Path,
        accounts: Option<AccountEndpoints>,
    ) -> anyhow::Result<Desktop> {
        engine::install_crypto_provider();
        super::open(
            dir.to_path_buf(),
            EventSink::new(),
            broadcast::Sender::new(16),
            accounts,
            rsfx::persistence::BackingPersistence::memory(),
        )
        .await
    }
}
