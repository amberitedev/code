//! The activity log: everything that happened on this Core, who or what caused it, and how much
//! it matters. A person's action is written in the same transaction as the change it records
//! wherever there is one. Events a server's console reports go through a [`Recorder`], so the
//! console reader never waits on the database. `ListActivity` lists what people did, as
//! Modrinth Hosting's action log does; `ListEventLog` lists everything.

use std::{collections::BTreeMap, time::Duration};

use rsfx::schema::JsonCodec;
use sqlx::{QueryBuilder, Sqlite, SqliteConnection, SqlitePool};
use tokio::sync::mpsc;

use super::{Caller, at, now};
pub use crate::core_rpcs::{
    ListActivity as ActivityQuery, ListEventLog as EventLogQuery,
};

rsfx::import!({
    Action, ActionEntry, ActionUser, ActivityPage, ActivityUser, EventLevel, EventLogPage,
    SortOrder
} from "@amberite/contracts/core");

/// How long entries are kept.
pub const KEEP: Duration = Duration::from_secs(90 * 24 * 60 * 60);

/// Who an entry names: a caller, or what acted when no one asked.
pub trait Actor {
    fn actor(self) -> ActionUser;
}

impl Actor for &Caller {
    fn actor(self) -> ActionUser {
        match self.user_id() {
            Some(user_id) => ActionUser::User {
                user_id: user_id.into(),
            },
            None => ActionUser::Cli {},
        }
    }
}

impl Actor for ActionUser {
    fn actor(self) -> ActionUser {
        self
    }
}

pub fn level(action: &Action) -> EventLevel {
    match action {
        Action::ServerCrashed { .. }
        | Action::ServerFrozen {}
        | Action::BackupFailed { .. } => EventLevel::Problem,
        Action::ConnectionLost { .. } => EventLevel::Warning,
        _ => EventLevel::Info,
    }
}

/// Record `action` by `actor` on `server` (`None` for the Core).
pub async fn record(
    conn: &mut SqliteConnection,
    actor: impl Actor,
    server: Option<&str>,
    action: &Action,
) -> sqlx::Result<()> {
    insert(conn, now(), &actor.actor(), server, action).await
}

async fn insert(
    conn: &mut SqliteConnection,
    at: i64,
    actor: &ActionUser,
    server: Option<&str>,
    action: &Action,
) -> sqlx::Result<()> {
    let serde_json::Value::Object(mut fields) = action.to_json() else {
        unreachable!("actions are tagged")
    };
    let name = fields
        .remove("_tag")
        .and_then(|name| name.as_str().map(str::to_owned))
        .expect("actions are tagged");
    let metadata = serde_json::Value::Object(fields);
    let (kind, user_id) = match actor {
        ActionUser::User { user_id } => ("user", Some(user_id.as_str())),
        ActionUser::Cli {} => ("cli", None),
        ActionUser::Schedule {} => ("schedule", None),
        ActionUser::CrashRestart {} => ("crash_restart", None),
        ActionUser::Core {} => ("core", None),
    };
    let level = match level(action) {
        EventLevel::Info => "info",
        EventLevel::Warning => "warning",
        EventLevel::Problem => "problem",
    };
    sqlx::query(
        "INSERT INTO activity (at, actor, user_id, server_id, action, level, detail) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(at)
    .bind(kind)
    .bind(user_id)
    .bind(server)
    .bind(name)
    .bind(level)
    .bind(metadata.to_string())
    .execute(conn)
    .await?;
    Ok(())
}

/// Record what `actor` did, outside any other write. A failure is logged, never shown: the
/// action already happened.
pub async fn log(
    db: &SqlitePool,
    actor: impl Actor,
    server: Option<&str>,
    action: Action,
) {
    let recorded = async {
        let mut conn = db.acquire().await?;
        record(&mut conn, actor, server, &action).await
    };
    if let Err(error) = recorded.await {
        tracing::warn!(%error, "could not record activity");
    }
}

/// Records events without waiting, in the order noted. One task writes them, a batch per
/// transaction, so a busy server's joins cost one insert each and block nothing.
#[derive(Clone)]
pub struct Recorder {
    sender: mpsc::Sender<Message>,
}

enum Message {
    Note {
        at: i64,
        actor: ActionUser,
        server: Option<String>,
        action: Action,
    },
    #[cfg(test)]
    Flush(tokio::sync::oneshot::Sender<()>),
}

impl Recorder {
    pub fn new(db: SqlitePool) -> Self {
        let (sender, receiver) = mpsc::channel(1024);
        tokio::spawn(write(db, receiver));
        Self { sender }
    }

    /// Record `action` by `actor` on `server`, now. Dropped, with a warning, when the writer is
    /// over a thousand behind.
    pub fn note(
        &self,
        actor: ActionUser,
        server: Option<&str>,
        action: Action,
    ) {
        self.note_at(now(), actor, server, action);
    }

    /// [`note`](Self::note) what happened at unix seconds `at`.
    pub fn note_at(
        &self,
        at: i64,
        actor: ActionUser,
        server: Option<&str>,
        action: Action,
    ) {
        let note = Message::Note {
            at,
            actor,
            server: server.map(str::to_owned),
            action,
        };
        if self.sender.try_send(note).is_err() {
            tracing::warn!("too many events at once; one was not recorded");
        }
    }

    /// Wait until everything noted so far is written.
    #[cfg(test)]
    pub async fn flush(&self) {
        let (done, written) = tokio::sync::oneshot::channel();
        self.sender.send(Message::Flush(done)).await.unwrap();
        written.await.unwrap();
    }
}

async fn write(db: SqlitePool, mut receiver: mpsc::Receiver<Message>) {
    let mut batch = Vec::new();
    // Small batches: the database has one connection, and a batch holds it.
    while receiver.recv_many(&mut batch, 32).await > 0 {
        let written = async {
            let mut tx = crate::db::write(&db).await?;
            for message in &batch {
                match message {
                    Message::Note {
                        at,
                        actor,
                        server,
                        action,
                    } => {
                        insert(&mut tx, *at, actor, server.as_deref(), action)
                            .await?;
                    }
                    #[cfg(test)]
                    Message::Flush(_) => {}
                }
            }
            tx.commit().await
        };
        if let Err(error) = written.await {
            tracing::warn!(%error, count = batch.len(), "could not record events");
        }
        #[cfg(test)]
        for message in batch.drain(..) {
            if let Message::Flush(done) = message {
                let _ = done.send(());
            }
        }
        batch.clear();
    }
}

/// Delete the entries older than [`KEEP`], now and once a day for as long as Core runs.
pub async fn prune_daily(db: SqlitePool) {
    let mut day = tokio::time::interval(Duration::from_secs(24 * 60 * 60));
    loop {
        day.tick().await;
        if let Err(error) = prune(&db, now() - KEEP.as_secs() as i64).await {
            tracing::warn!(%error, "could not prune the activity log");
        }
    }
}

/// Delete the entries from before unix seconds `before`.
async fn prune(db: &SqlitePool, before: i64) -> sqlx::Result<()> {
    sqlx::query("DELETE FROM activity WHERE at < ?")
        .bind(before)
        .execute(db)
        .await?;
    Ok(())
}

const SELECT: &str = "SELECT a.id, a.at, a.actor, a.user_id, u.name, u.avatar_url, \
                      a.server_id, a.action, a.level, a.detail \
                      FROM activity a LEFT JOIN users u ON u.id = a.user_id WHERE 1";

type Row = (
    i64,
    i64,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    String,
    String,
    String,
);

/// The page of what people did that `query` asks for, filtered here rather than by the caller.
pub async fn page(
    db: &SqlitePool,
    query: &ActivityQuery,
) -> sqlx::Result<ActivityPage> {
    let limit = query.limit.unwrap_or(50).clamp(1, 100);
    let offset = query.offset.unwrap_or(0);
    let mut sql: QueryBuilder<Sqlite> = QueryBuilder::new(SELECT);
    sql.push(" AND a.actor IN ('user', 'cli')");
    if let Some(server) = &query.server_id {
        sql.push(" AND a.server_id = ").push_bind(server.clone());
    }
    if let Some(min) = &query.from {
        sql.push(" AND a.at >= ").push_bind(min.timestamp());
    }
    if let Some(max) = &query.to {
        sql.push(" AND a.at <= ").push_bind(max.timestamp());
    }
    for (column, values) in
        [("a.user_id", &query.users), ("a.action", &query.actions)]
    {
        let Some(values) = values else { continue };
        sql.push(format!(" AND {column} IN ("));
        // NULL matches nothing, and keeps an empty list valid SQL.
        let mut list = sql.separated(", ");
        list.push("NULL");
        for value in values {
            list.push_bind(value);
        }
        sql.push(")");
    }
    sql.push(match query.order {
        Some(SortOrder::Asc) => " ORDER BY a.id ASC",
        Some(SortOrder::Desc) | None => " ORDER BY a.id DESC",
    });
    sql.push(" LIMIT ")
        .push_bind(i64::from(limit) + 1)
        .push(" OFFSET ")
        .push_bind(i64::from(offset));
    let rows: Vec<Row> = sql.build_query_as().fetch_all(db).await?;
    let next_offset = (rows.len() > limit as usize).then_some(offset + limit);
    let (entries, users) = entries(rows, limit);
    Ok(ActivityPage {
        entries,
        next_offset,
        users,
    })
}

/// The page of every event that `query` asks for, by time.
pub async fn events(
    db: &SqlitePool,
    query: &EventLogQuery,
) -> sqlx::Result<EventLogPage> {
    let limit = query.limit.unwrap_or(100).clamp(1, 1000);
    let newest_first = query.order != Some(SortOrder::Asc);
    let mut sql: QueryBuilder<Sqlite> = QueryBuilder::new(SELECT);
    if let Some(from) = &query.from {
        sql.push(" AND a.at >= ").push_bind(from.timestamp());
    }
    if let Some(to) = &query.to {
        sql.push(" AND a.at < ").push_bind(to.timestamp());
    }
    if let Some(server) = &query.server_id {
        sql.push(" AND a.server_id = ").push_bind(server.clone());
    }
    if query.problems_only == Some(true) {
        sql.push(" AND a.level = 'problem'");
    }
    if let Some(after) = query.after {
        sql.push(" AND a.id > ").push_bind(after);
    } else if let Some(cursor) = query.cursor {
        sql.push(if newest_first {
            " AND (a.at, a.id) < "
        } else {
            " AND (a.at, a.id) > "
        })
        .push("(SELECT at, id FROM activity WHERE id = ")
        .push_bind(cursor)
        .push(")");
    }
    sql.push(if query.after.is_some() {
        " ORDER BY a.id ASC"
    } else if newest_first {
        " ORDER BY a.at DESC, a.id DESC"
    } else {
        " ORDER BY a.at ASC, a.id ASC"
    });
    sql.push(" LIMIT ").push_bind(i64::from(limit) + 1);
    let rows: Vec<Row> = sql.build_query_as().fetch_all(db).await?;
    let more = rows.len() > limit as usize;
    let next = more.then(|| rows[limit as usize - 1].0);
    let (entries, users) = entries(rows, limit);
    Ok(EventLogPage {
        entries,
        next,
        users,
    })
}

/// The first `limit` rows as entries, and the users they name. An entry a newer Core wrote that
/// this one cannot read is left out.
fn entries(
    rows: Vec<Row>,
    limit: u32,
) -> (Vec<ActionEntry>, BTreeMap<String, ActivityUser>) {
    let mut users = BTreeMap::new();
    let data = rows
        .into_iter()
        .take(limit as usize)
        .filter_map(
            |(
                id,
                seconds,
                actor,
                user_id,
                name,
                avatar_url,
                server_id,
                name_of,
                level,
                detail,
            )| {
                let mut action = match serde_json::from_str(&detail) {
                    Ok(serde_json::Value::Object(fields)) => fields,
                    _ => serde_json::Map::new(),
                };
                action.insert("_tag".into(), name_of.into());
                let actor = match (actor.as_str(), user_id) {
                    ("user", Some(user_id)) => {
                        users.entry(user_id.clone()).or_insert_with(|| {
                            ActivityUser {
                                username: name
                                    .unwrap_or_else(|| user_id.clone()),
                                avatar_url,
                            }
                        });
                        ActionUser::User { user_id }
                    }
                    ("cli", _) => ActionUser::Cli {},
                    ("schedule", _) => ActionUser::Schedule {},
                    ("crash_restart", _) => ActionUser::CrashRestart {},
                    ("core", _) => ActionUser::Core {},
                    _ => return None,
                };
                Some(ActionEntry {
                    id,
                    actor,
                    action: Action::from_json(action.into()).ok()?,
                    level: EventLevel::from_json(level.into()).ok()?,
                    server_id,
                    at: at(seconds).into(),
                })
            },
        )
        .collect();
    (data, users)
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::db;

    fn activity() -> ActivityQuery {
        ActivityQuery {
            server_id: None,
            users: None,
            actions: None,
            limit: None,
            offset: None,
            order: None,
            from: None,
            to: None,
        }
    }

    fn event_log() -> EventLogQuery {
        EventLogQuery {
            from: None,
            to: None,
            server_id: None,
            problems_only: None,
            limit: None,
            order: None,
            cursor: None,
            after: None,
        }
    }

    async fn console_commands(
        db: &SqlitePool,
        server: &str,
        actor: ActionUser,
    ) {
        let mut conn = db.acquire().await.unwrap();
        for command in ["a", "b", "c"] {
            record(
                &mut conn,
                actor.clone(),
                Some(server),
                &Action::ConsoleCommandExecuted {
                    command: command.into(),
                },
            )
            .await
            .unwrap();
        }
    }

    /// Write `action` on `server` by Core itself at unix seconds `at`.
    async fn at_time(
        db: &SqlitePool,
        seconds: i64,
        server: Option<&str>,
        action: Action,
    ) {
        let mut conn = db.acquire().await.unwrap();
        insert(&mut conn, seconds, &ActionUser::Core {}, server, &action)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn entries_page_newest_first_with_their_details() {
        let db = db::memory().await;
        let server = crate::util::new_id();
        console_commands(&db, &server, ActionUser::Cli {}).await;
        let mut conn = db.acquire().await.unwrap();
        record(
            &mut conn,
            ActionUser::User {
                user_id: "owner".into(),
            },
            None,
            &Action::EulaAccepted {},
        )
        .await
        .unwrap();
        drop(conn);

        let query = |offset| ActivityQuery {
            server_id: Some(server.clone()),
            limit: Some(2),
            offset,
            ..activity()
        };
        let first = page(&db, &query(None)).await.unwrap();
        assert_eq!(first.entries.len(), 2);
        assert!(matches!(
            &first.entries[0],
            ActionEntry {
                actor: ActionUser::Cli {},
                action: Action::ConsoleCommandExecuted { command },
                level: EventLevel::Info,
                ..
            } if command == "c"
        ));
        let rest = page(&db, &query(first.next_offset)).await.unwrap();
        assert_eq!(rest.entries.len(), 1);
        assert_eq!(rest.next_offset, None);

        let all = page(&db, &activity()).await.unwrap();
        assert_eq!(all.entries.len(), 4);
        assert_eq!(
            all.entries[0].actor,
            ActionUser::User {
                user_id: "owner".into()
            }
        );
        assert_eq!(all.users["owner"].username, "owner");
    }

    #[tokio::test]
    async fn the_core_filters_by_action_user_time_and_order() {
        let db = db::memory().await;
        let server = crate::util::new_id();
        console_commands(
            &db,
            &server,
            ActionUser::User {
                user_id: "owner".into(),
            },
        )
        .await;
        let mut conn = db.acquire().await.unwrap();
        record(
            &mut conn,
            ActionUser::Cli {},
            Some(&server),
            &Action::ServerStarted {},
        )
        .await
        .unwrap();
        // Written by a newer Core.
        sqlx::query(
            "INSERT INTO activity (at, actor, action, level, detail) \
             VALUES (1, 'cli', 'FromTheFuture', 'info', '{}')",
        )
        .execute(&mut *conn)
        .await
        .unwrap();
        drop(conn);

        let listed = |users: Option<Vec<String>>,
                      actions: Option<Vec<String>>,
                      order| {
            let db = db.clone();
            async move {
                page(
                    &db,
                    &ActivityQuery {
                        users,
                        actions,
                        order,
                        ..activity()
                    },
                )
                .await
                .unwrap()
                .entries
            }
        };
        let started =
            listed(None, Some(vec!["ServerStarted".into()]), None).await;
        assert!(matches!(
            started[..],
            [ActionEntry {
                action: Action::ServerStarted {},
                ..
            }]
        ));

        let by_owner =
            listed(Some(vec!["owner".into()]), None, Some(SortOrder::Asc))
                .await;
        assert_eq!(by_owner.len(), 3);
        assert!(matches!(
            &by_owner[0].action,
            Action::ConsoleCommandExecuted { command } if command == "a"
        ));

        let since = page(
            &db,
            &ActivityQuery {
                from: Some(at(2).into()),
                ..activity()
            },
        )
        .await
        .unwrap();
        assert_eq!(since.entries.len(), 4, "everything but the entry at 1");
    }

    #[tokio::test]
    async fn the_activity_log_lists_only_what_people_did() {
        let db = db::memory().await;
        let server = crate::util::new_id();
        let mut conn = db.acquire().await.unwrap();
        record(
            &mut conn,
            ActionUser::Cli {},
            Some(&server),
            &Action::ServerStarted {},
        )
        .await
        .unwrap();
        record(
            &mut conn,
            ActionUser::CrashRestart {},
            Some(&server),
            &Action::ServerStarted {},
        )
        .await
        .unwrap();
        drop(conn);

        let people = page(&db, &activity()).await.unwrap().entries;
        assert!(matches!(
            people[..],
            [ActionEntry {
                actor: ActionUser::Cli {},
                ..
            }]
        ));
        let everything = events(&db, &event_log()).await.unwrap();
        assert_eq!(everything.entries.len(), 2);
        assert_eq!(everything.entries[0].actor, ActionUser::CrashRestart {});
    }

    #[tokio::test]
    async fn noted_events_are_written_in_order_without_waiting() {
        let db = db::memory().await;
        let recorder = Recorder::new(db.clone());
        let server = crate::util::new_id();
        for n in 0..500 {
            recorder.note(
                ActionUser::Core {},
                Some(&server),
                Action::PlayerJoined {
                    name: format!("Player{n}"),
                },
            );
        }
        recorder.note(
            ActionUser::Core {},
            Some(&server),
            Action::ServerFrozen {},
        );
        recorder.flush().await;

        let page = events(
            &db,
            &EventLogQuery {
                order: Some(SortOrder::Asc),
                limit: Some(1000),
                ..event_log()
            },
        )
        .await
        .unwrap();
        assert_eq!(page.entries.len(), 501);
        assert!(matches!(
            &page.entries[0].action,
            Action::PlayerJoined { name } if name == "Player0"
        ));
        assert!(matches!(
            page.entries[500],
            ActionEntry {
                action: Action::ServerFrozen {},
                level: EventLevel::Problem,
                actor: ActionUser::Core {},
                ..
            }
        ));
    }

    #[tokio::test]
    async fn the_event_log_reads_a_range_by_time_in_pages() {
        let db = db::memory().await;
        let server = crate::util::new_id();
        let id = server.clone();
        // Written out of time order, as a crash found when Core starts is.
        for (seconds, name) in [(300, "c"), (100, "a"), (200, "b"), (200, "b2")]
        {
            at_time(
                &db,
                seconds,
                Some(&id),
                Action::PlayerJoined { name: name.into() },
            )
            .await;
        }
        at_time(&db, 400, None, Action::ConnectionRestored {}).await;
        at_time(&db, 50, Some(&id), Action::ServerFrozen {}).await;

        let names = |page: &EventLogPage| -> Vec<String> {
            page.entries
                .iter()
                .map(|entry| match &entry.action {
                    Action::PlayerJoined { name } => name.clone(),
                    other => format!("{other:?}"),
                })
                .collect()
        };
        let query = |order, cursor| EventLogQuery {
            from: Some(at(100).into()),
            to: Some(at(400).into()),
            server_id: Some(server.clone()),
            limit: Some(2),
            order,
            cursor,
            ..event_log()
        };
        let first = events(&db, &query(None, None)).await.unwrap();
        assert_eq!(names(&first), ["c", "b2"]);
        let second = events(&db, &query(None, first.next)).await.unwrap();
        assert_eq!(names(&second), ["b", "a"]);
        assert_eq!(second.next, None, "the range ends at 100");

        let first = events(&db, &query(Some(SortOrder::Asc), None))
            .await
            .unwrap();
        assert_eq!(names(&first), ["a", "b"]);
        let second = events(&db, &query(Some(SortOrder::Asc), first.next))
            .await
            .unwrap();
        assert_eq!(names(&second), ["b2", "c"]);
        assert_eq!(second.next, None, "400 is past the range");

        // Followed: what was written after "a", in that order, with the freeze last though it
        // happened first.
        let a = first.entries[0].id;
        let written = events(
            &db,
            &EventLogQuery {
                after: Some(a),
                server_id: Some(server.clone()),
                ..event_log()
            },
        )
        .await
        .unwrap();
        assert_eq!(names(&written), ["b", "b2", "ServerFrozen"]);

        let problems = events(
            &db,
            &EventLogQuery {
                problems_only: Some(true),
                ..event_log()
            },
        )
        .await
        .unwrap();
        assert!(matches!(
            problems.entries[..],
            [ActionEntry {
                action: Action::ServerFrozen {},
                ..
            }]
        ));
    }

    #[tokio::test]
    async fn entries_older_than_ninety_days_are_pruned() {
        let db = db::memory().await;
        let cutoff = now() - KEEP.as_secs() as i64;
        at_time(&db, cutoff - 1, None, Action::ConnectionRestored {}).await;
        at_time(&db, cutoff, None, Action::ServerFrozen {}).await;
        prune(&db, cutoff).await.unwrap();
        let left = events(&db, &event_log()).await.unwrap().entries;
        assert!(matches!(
            left[..],
            [ActionEntry {
                action: Action::ServerFrozen {},
                ..
            }]
        ));
    }
}
