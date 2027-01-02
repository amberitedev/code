use crate::accounts::AccountDb;
use crate::state::{Desktop, DesktopState};
use anyhow::Context;
use engine::{AccountEndpoints, Engine, EngineConfig, Feeds};
use futures::Stream;
use rsfx::sql_sqlite::SqliteClient;
use std::path::{Path, PathBuf};
use std::sync::Arc;

rsfx::import!({ AppDirectory } from "@amberite/contracts/host");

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
    feeds: Feeds,
    accounts: Option<AccountEndpoints>,
    persistence: rsfx::persistence::BackingPersistence,
) -> anyhow::Result<Desktop> {
    let sql = crate::db::open(&settings_dir).await?;
    let accounts_db = AccountDb::open(sql.clone(), &settings_dir).await?;
    let settings = crate::settings::client(&sql).await?;
    let data_dir = engine::settings::prepare_data_dir(
        &settings_dir,
        settings.custom_dir.as_deref().map(Path::new),
        previous_dir(&sql).await?.as_deref().map(Path::new),
        &sql,
        &feeds,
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
    let state = Arc::new(DesktopState::new(accounts_db));
    let hooks = Arc::new(crate::hooks::DesktopHooks::new(Arc::clone(&state)));
    let config = EngineConfig {
        db: sql,
        instances_dir: data_dir.join(engine::INSTANCES_FOLDER_NAME),
        data_dir,
        logs_dir: Some(settings_dir.join(LOGS_FOLDER)),
        metadata_dir: None,
        host: engine::Host::App,
        sandbox_env: copal_sandbox::SandboxEnv::new()
            .await
            .map_err(|error| format!("{error:#}")),
        max_concurrent_downloads: settings.max_concurrent_downloads as usize,
        max_concurrent_writes: settings.max_concurrent_writes as usize,
        feeds,
        accounts,
        hooks: Some(hooks.clone()),
        server_lists: Some(hooks.clone()),
        secrets: Some(hooks),
        user_agent: crate::user_agent(),
        persistence,
        modrinth_api: None,
    };
    Ok(Desktop::new(Engine::new(config).await?, state))
}

/// Drops a pending data-directory move after a start failed, so the next start opens the
/// previous directory. A running App calls [`cancel_move`] on its own database instead.
pub async fn cancel_directory_change(identifier: &str) -> anyhow::Result<()> {
    let settings_dir = resolve(identifier)?;
    let sql = crate::db::open(&settings_dir).await?;
    cancel_move(&sql).await?;
    sql.pool().close().await;
    Ok(())
}

/// Keeps the data where it is: the next start moves nothing.
pub async fn cancel_move(sql: &SqliteClient) -> engine::Result<()> {
    let previous = previous_dir(sql).await?;
    engine::settings::cancel_directory_change(
        sql,
        previous.as_deref().map(Path::new),
    )
    .await?;
    let keep = sqlx::query("UPDATE settings SET custom_dir = prev_custom_dir")
        .execute(sql);
    sql.reactivity()
        .mutation([crate::settings::CLIENT], keep)
        .await?;
    Ok(())
}

/// Where the data is now, and where a pending move takes it, then again after each change of
/// the settings. `default` is where it is when the settings name no folder.
pub fn watch_location(
    sql: &SqliteClient,
    default: String,
) -> impl Stream<Item = engine::Result<AppDirectory>> + Send + use<> {
    let reader = sql.clone();
    sql.reactive([crate::settings::CLIENT], move || {
        let sql = reader.clone();
        let default = default.clone();
        async move {
            let (previous, next): (Option<String>, Option<String>) =
                sqlx::query_as(
                    "SELECT prev_custom_dir, custom_dir FROM settings",
                )
                .fetch_one(&sql)
                .await?;
            let current = previous.unwrap_or_else(|| default.clone());
            let next = next.unwrap_or(default);
            Ok(AppDirectory {
                moving_to: (next != current).then_some(next),
                current,
            })
        }
    })
}

/// The data directory a pending move started from, which only a move reads.
async fn previous_dir(sql: &SqliteClient) -> engine::Result<Option<String>> {
    Ok(sqlx::query_scalar("SELECT prev_custom_dir FROM settings")
        .fetch_one(sql)
        .await?)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use futures::StreamExt as _;

    /// An App on `dir`.
    pub(crate) async fn open(
        dir: &Path,
        accounts: Option<AccountEndpoints>,
    ) -> anyhow::Result<Desktop> {
        engine::install_crypto_provider();
        super::open(
            dir.to_path_buf(),
            Feeds::new(),
            accounts,
            rsfx::persistence::BackingPersistence::memory(),
        )
        .await
    }

    #[tokio::test]
    async fn canceling_a_move_keeps_the_data_where_it_is() {
        let dir = tempfile::tempdir().unwrap();
        let desktop = open(dir.path(), None).await.unwrap();
        let sql = desktop.engine().pool();
        let mut location = std::pin::pin!(watch_location(sql, "home".into()));
        let unmoved = AppDirectory {
            current: dir.path().to_string_lossy().into_owned(),
            moving_to: None,
        };
        assert_eq!(location.next().await.unwrap().unwrap(), unmoved);

        let pick = sqlx::query("UPDATE settings SET custom_dir = 'games'")
            .execute(sql);
        sql.reactivity()
            .mutation([crate::settings::CLIENT], pick)
            .await
            .unwrap();
        assert_eq!(
            location.next().await.unwrap().unwrap().moving_to.as_deref(),
            Some("games")
        );

        cancel_move(sql).await.unwrap();
        assert_eq!(location.next().await.unwrap().unwrap(), unmoved);
    }
}
