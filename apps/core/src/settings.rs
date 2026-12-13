//! The Core's settings, in the `core` row beside its identity. A write invalidates [`KEY`], and
//! what follows a setting, such as the store's caps, watches it.

use color_eyre::eyre::{Result, eyre};
use futures::{Stream, StreamExt};
use rsfx::sql_sqlite::SqliteClient;

rsfx::import!({ ServerSettings, UpdateChannel } from "@amberite/contracts/settings");

/// The key every write of the settings invalidates.
pub const KEY: &str = "settings/server";

const READ: &str = "SELECT json_object(
    'updateChannel', update_channel,
    'autoUpdate', json(CASE WHEN auto_update THEN 'true' ELSE 'false' END),
    'storageEnabled', json(CASE WHEN storage_enabled THEN 'true' ELSE 'false' END),
    'storageCap', storage_cap,
    'storageEgressCap', storage_egress_cap
) FROM core WHERE id = 1";

const WRITE: &str = "UPDATE core SET
    update_channel = ?1 ->> '$.updateChannel',
    auto_update = ?1 ->> '$.autoUpdate',
    storage_enabled = ?1 ->> '$.storageEnabled',
    storage_cap = ?1 ->> '$.storageCap',
    storage_egress_cap = ?1 ->> '$.storageEgressCap'
WHERE id = 1";

pub async fn get(sql: &SqliteClient) -> Result<ServerSettings> {
    let row: String = sqlx::query_scalar(READ).fetch_one(sql).await?;
    rsfx::schema::decode_str(&row)
        .map_err(|error| eyre!("the settings row does not decode: {error}"))
}

pub async fn set(sql: &SqliteClient, settings: &ServerSettings) -> Result<()> {
    let settings = serde_json::to_string(settings)?;
    let write = sqlx::query(WRITE).bind(settings).execute(sql);
    sql.reactivity().mutation([KEY], write).await?;
    Ok(())
}

/// Changes some settings and keeps the rest.
pub async fn change(
    sql: &SqliteClient,
    change: impl FnOnce(&mut ServerSettings),
) -> Result<ServerSettings> {
    let mut settings = get(sql).await?;
    change(&mut settings);
    set(sql, &settings).await?;
    Ok(settings)
}

/// The settings now, then after each write.
pub fn watch(
    sql: &SqliteClient,
) -> impl Stream<Item = Result<ServerSettings>> + Send + use<> {
    let reader = sql.clone();
    sql.reactive([KEY], move || {
        let sql = reader.clone();
        async move { get(&sql).await }
    })
}

/// Each change of what `part` picks from the settings, after the first read. Ends when a read
/// fails.
pub fn changes<T: PartialEq + Clone + Send + 'static>(
    sql: &SqliteClient,
    part: fn(&ServerSettings) -> T,
) -> impl Stream<Item = T> + Send + use<T> {
    watch(sql)
        .scan((), |(), read| std::future::ready(read.ok()))
        .map(move |settings| part(&settings))
        .scan(None, |last: &mut Option<T>, now| {
            let changed =
                last.replace(now.clone()).is_some_and(|last| last != now);
            std::future::ready(Some(changed.then_some(now)))
        })
        .filter_map(std::future::ready)
}
