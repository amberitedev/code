//! Server rows and their run history in the database.

use std::{
    collections::{HashMap, HashSet},
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
};

use color_eyre::eyre::{Result, eyre};
rsfx::import!({ CrashCause } from "@amberite/contracts/core");
use copal_run::End;
use engine::{
    Engine,
    state::{InstanceKind, InstanceMetadata},
};
use sqlx::{SqliteConnection, SqlitePool};

use crate::network::firewall::SERVER_PORTS;

/// A server: its row of `servers`, with the name, creation time, port and launch settings its
/// engine instance keeps. What it runs is its engine instance's too (see `servers::platform`).
#[derive(Debug, Clone)]
pub struct ServerRow {
    pub id: String,
    pub name: String,
    /// Unix seconds.
    pub created_at: i64,
    pub port: i64,
    pub memory_mb: i64,
    /// The server's own JVM flags, `None` for the tuned ones (`memory::TUNED_FLAGS`).
    pub jvm_flags: Option<Vec<String>>,
    /// Advanced override; `None` means the Java Core manages for this version.
    pub java_path: Option<String>,
    /// The managed Java major the owner chose; `None` means the one the Minecraft version needs.
    pub java_version: Option<i64>,
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    java_version: Option<i64>,
}

impl ServerRow {
    /// `None` if the instance is a player's, which is no server.
    fn new(row: Row, instance: InstanceMetadata) -> Option<Self> {
        let InstanceKind::Server(config) = instance.instance.kind else {
            return None;
        };
        let launch = instance.launch_overrides;
        Some(Self {
            id: row.id,
            name: instance.instance.name,
            created_at: instance.instance.created.timestamp(),
            port: i64::from(config.port),
            memory_mb: launch
                .memory
                .map_or(DEFAULT_MEMORY_MB, |memory| i64::from(memory.maximum)),
            jvm_flags: launch.extra_launch_args,
            java_path: launch.java_path,
            java_version: row.java_version,
        })
    }
}

/// How a run ended, as `runs.outcome` stores it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, sqlx::Type)]
#[sqlx(type_name = "TEXT", rename_all = "lowercase")]
pub enum Outcome {
    Stopped,
    Crashed,
    Killed,
}

/// The end of a run, as recorded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ended {
    pub at: i64,
    pub outcome: Outcome,
    /// The last console lines of a crashed run.
    pub last_lines: Option<String>,
}

/// Memory for a server whose owner has not picked any.
const DEFAULT_MEMORY_MB: i64 = 2048;

const COLUMNS: &str = "id, java_version";

/// Whether no other program on this machine holds `port`. Minecraft listens on the addresses
/// [`probed_ips`] gives, TCP for the game and UDP for query and voice mods, so Core tries to bind
/// the same. A port is taken when a bind fails because it is in use or reserved; a bind the OS
/// cannot do at all, such as IPv6 on a machine without it, says nothing about the port.
pub fn port_free(port: u16, local_only: Option<IpAddr>) -> bool {
    use std::{
        io::ErrorKind,
        net::{SocketAddr, TcpListener, UdpSocket},
    };

    // Windows Firewall prompts the developer for each test binary that listens beyond loopback.
    #[cfg(test)]
    assert!(
        local_only.is_some(),
        "tests open Servers with a loopback address"
    );

    probed_ips(local_only)
        .into_iter()
        .map(|ip| SocketAddr::new(ip, port))
        .flat_map(|address| {
            [
                TcpListener::bind(address).err(),
                UdpSocket::bind(address).err(),
            ]
        })
        .flatten()
        .all(|error| {
            !matches!(
                error.kind(),
                ErrorKind::AddrInUse | ErrorKind::PermissionDenied
            )
        })
}

/// Where a server listens: a local-only Core's own loopback address (see `Config::local_only`),
/// otherwise every interface, IPv4 and, where the machine has it, IPv6.
fn probed_ips(local_only: Option<IpAddr>) -> Vec<IpAddr> {
    match local_only {
        Some(ip) => vec![ip],
        None => vec![
            IpAddr::V4(Ipv4Addr::UNSPECIFIED),
            IpAddr::V6(Ipv6Addr::UNSPECIFIED),
        ],
    }
}

fn engine_error(error: engine::Error) -> color_eyre::Report {
    eyre!("{error:#}")
}

/// Every server, oldest first.
pub async fn list(db: &SqlitePool, engine: &Engine) -> Result<Vec<ServerRow>> {
    let rows: Vec<Row> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM servers"
    )))
    .fetch_all(db)
    .await?;
    let mut instances: HashMap<String, InstanceMetadata> =
        engine::instance::list(engine)
            .await
            .map_err(engine_error)?
            .into_iter()
            .map(|instance| (instance.instance.id.clone(), instance))
            .collect();
    let mut servers: Vec<ServerRow> = rows
        .into_iter()
        .filter_map(|row| {
            let instance = instances.remove(&row.id)?;
            ServerRow::new(row, instance)
        })
        .collect();
    servers.sort_by(|a, b| (a.created_at, &a.id).cmp(&(b.created_at, &b.id)));
    Ok(servers)
}

/// The ids of every row, with or without an engine instance.
pub async fn ids(db: &SqlitePool) -> sqlx::Result<Vec<String>> {
    sqlx::query_scalar("SELECT id FROM servers")
        .fetch_all(db)
        .await
}

pub async fn get(
    db: &SqlitePool,
    engine: &Engine,
    id: &str,
) -> Result<Option<ServerRow>> {
    let row: Option<Row> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM servers WHERE id = ?"
    )))
    .bind(id)
    .fetch_optional(db)
    .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let instance = engine::instance::get(engine, id)
        .await
        .map_err(engine_error)?;
    Ok(instance.and_then(|instance| ServerRow::new(row, instance)))
}

/// The lowest port of the server range that no server has and `free` accepts ([`port_free`] outside
/// tests), or `None` when every port is taken.
pub async fn next_port(
    engine: &Engine,
    free: impl Fn(u16) -> bool,
) -> Result<Option<u16>> {
    let used: HashSet<u16> = engine::instance::list(engine)
        .await
        .map_err(engine_error)?
        .into_iter()
        .filter_map(|instance| match instance.instance.kind {
            InstanceKind::Server(config) => Some(config.port),
            InstanceKind::Client(_) => None,
        })
        .collect();
    Ok(lowest_port(&used, free))
}

fn lowest_port(used: &HashSet<u16>, free: impl Fn(u16) -> bool) -> Option<u16> {
    SERVER_PORTS
        .into_iter()
        .find(|port| !used.contains(port) && free(*port))
}

/// Start making the server `id`. Until [`create`] gives it a row, Core removes it at start, so
/// nothing that is someone's only copy, such as an imported world, may be moved into it before.
pub async fn begin_create(db: &SqlitePool, id: &str) -> sqlx::Result<()> {
    sqlx::query("INSERT INTO servers_to_remove (server_id) VALUES (?)")
        .bind(id)
        .execute(db)
        .await?;
    Ok(())
}

/// Give the server `id`, whose engine instance exists, a row.
pub async fn create(db: &SqlitePool, id: &str) -> sqlx::Result<()> {
    let mut tx = crate::db::write(db).await?;
    sqlx::query("INSERT INTO servers (id) VALUES (?)")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM servers_to_remove WHERE server_id = ?")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}

/// Delete the server's row, and write down that its files must go.
pub async fn delete(
    connection: &mut SqliteConnection,
    id: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT OR IGNORE INTO servers_to_remove (server_id) VALUES (?)",
    )
    .bind(id)
    .execute(&mut *connection)
    .await?;
    sqlx::query("DELETE FROM servers WHERE id = ?")
        .bind(id)
        .execute(connection)
        .await?;
    Ok(())
}

/// The servers whose files must go.
pub async fn to_remove(db: &SqlitePool) -> sqlx::Result<Vec<String>> {
    sqlx::query_scalar(
        "SELECT server_id FROM servers_to_remove \
         WHERE server_id NOT IN (SELECT id FROM servers)",
    )
    .fetch_all(db)
    .await
}

/// The server's files are gone.
pub async fn removed(db: &SqlitePool, id: &str) -> sqlx::Result<()> {
    sqlx::query("DELETE FROM servers_to_remove WHERE server_id = ?")
        .bind(id)
        .execute(db)
        .await?;
    Ok(())
}

/// Choose the managed Java major a server runs, `None` for the one its Minecraft version needs.
pub async fn set_java_version(
    db: &SqlitePool,
    id: &str,
    java_version: Option<i64>,
) -> sqlx::Result<()> {
    sqlx::query("UPDATE servers SET java_version = ? WHERE id = ?")
        .bind(java_version)
        .bind(id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn start_run(
    db: &SqlitePool,
    server_id: &str,
    run_id: &str,
    started_at: i64,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO runs (id, server_id, started_at) VALUES (?, ?, ?)",
    )
    .bind(run_id)
    .bind(server_id)
    .bind(started_at)
    .execute(db)
    .await?;
    Ok(())
}

/// Runs of a server that have no end yet, oldest first.
pub async fn open_runs(
    db: &SqlitePool,
    server_id: &str,
) -> sqlx::Result<Vec<String>> {
    sqlx::query_scalar(
        "SELECT id FROM runs WHERE server_id = ? AND ended_at IS NULL \
         ORDER BY started_at",
    )
    .bind(server_id)
    .fetch_all(db)
    .await
}

/// Record how a run ended. A run is ended once; later calls change nothing and return false.
pub async fn end_run(
    db: &SqlitePool,
    run_id: &str,
    ended: &Ended,
) -> sqlx::Result<bool> {
    let result = sqlx::query(
        "UPDATE runs SET ended_at = MAX(started_at, ?), outcome = ?, last_lines = ? \
         WHERE id = ? AND ended_at IS NULL",
    )
    .bind(ended.at)
    .bind(ended.outcome)
    .bind(&ended.last_lines)
    .bind(run_id)
    .execute(db)
    .await?;
    Ok(result.rows_affected() == 1)
}

/// How the server's last finished run ended.
pub async fn last_outcome(
    db: &SqlitePool,
    server_id: &str,
) -> sqlx::Result<Option<Outcome>> {
    sqlx::query_scalar(
        "SELECT outcome FROM runs WHERE server_id = ? AND ended_at IS NOT NULL \
         ORDER BY ended_at DESC, started_at DESC LIMIT 1",
    )
    .bind(server_id)
    .fetch_optional(db)
    .await
}

/// Record whether the server is still to start again after run `run_id` crashed.
pub async fn set_start_again(
    db: &SqlitePool,
    run_id: &str,
    start_again: bool,
) -> sqlx::Result<()> {
    sqlx::query("UPDATE runs SET start_again = ? WHERE id = ?")
        .bind(start_again)
        .bind(run_id)
        .execute(db)
        .await?;
    Ok(())
}

/// The run the server is still to start again after, when none came after it.
pub async fn to_start_again(
    db: &SqlitePool,
    server_id: &str,
) -> sqlx::Result<Option<String>> {
    let last: Option<(String, bool)> = sqlx::query_as(
        "SELECT id, start_again FROM runs WHERE server_id = ? \
         ORDER BY started_at DESC, rowid DESC LIMIT 1",
    )
    .bind(server_id)
    .fetch_optional(db)
    .await?;
    Ok(last.and_then(|(run, start_again)| start_again.then_some(run)))
}

/// How run `run_id` ended, `None` while it runs or when there is no such run.
pub async fn run_outcome(
    db: &SqlitePool,
    run_id: &str,
) -> sqlx::Result<Option<Outcome>> {
    Ok(sqlx::query_scalar(
        "SELECT outcome FROM runs WHERE id = ? AND ended_at IS NOT NULL",
    )
    .bind(run_id)
    .fetch_optional(db)
    .await?
    .flatten())
}

/// How a run counts, and why it crashed when that is known. `killed` when Core killed it, `stopping`
/// when Core had asked it to stop.
pub fn outcome(
    end: &End,
    killed: bool,
    stopping: bool,
) -> (Outcome, Option<CrashCause>) {
    match end {
        _ if killed => (Outcome::Killed, None),
        End::Stopped => (Outcome::Stopped, None),
        End::NeverReady { .. } => {
            (Outcome::Crashed, Some(CrashCause::DidNotStart))
        }
        End::Crashed { .. } => (Outcome::Crashed, None),
        End::OutOfMemory => (Outcome::Crashed, Some(CrashCause::OutOfMemory)),
        // Its last save hung, and somebody had enough.
        End::Killed if stopping => (Outcome::Stopped, None),
        // By something else, such as Linux when the computer runs out of memory.
        End::Killed => (Outcome::Crashed, Some(CrashCause::Killed)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    #[tokio::test]
    async fn a_run_is_recorded_once_with_its_crash_lines() {
        let db = db::memory().await;
        create(&db, "a").await.unwrap();
        start_run(&db, "a", "run", 1).await.unwrap();
        assert_eq!(open_runs(&db, "a").await.unwrap(), ["run"]);

        let crashed = Ended {
            at: 2,
            outcome: Outcome::Crashed,
            last_lines: Some("Exception in server tick loop".into()),
        };
        end_run(&db, "run", &crashed).await.unwrap();
        let stopped = Ended {
            outcome: Outcome::Stopped,
            ..crashed.clone()
        };
        end_run(&db, "run", &stopped).await.unwrap();

        let row: (i64, Outcome, Option<String>) = sqlx::query_as(
            "SELECT ended_at, outcome, last_lines FROM runs WHERE id = 'run'",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(
            row,
            (
                2,
                Outcome::Crashed,
                Some("Exception in server tick loop".into())
            )
        );
        assert!(open_runs(&db, "a").await.unwrap().is_empty());
        assert_eq!(
            last_outcome(&db, "a").await.unwrap(),
            Some(Outcome::Crashed)
        );
    }

    #[test]
    fn a_new_server_takes_the_lowest_port_nothing_holds() {
        let start = *SERVER_PORTS.start();
        let none = HashSet::new();
        assert_eq!(lowest_port(&none, |_| true), Some(start));
        // One another server has, and one another program holds.
        let used = HashSet::from([start]);
        let port = lowest_port(&used, |port| port != start + 1);
        assert_eq!(port, Some(start + 2));
        assert_eq!(lowest_port(&none, |_| false), None);
    }

    #[test]
    fn a_port_in_use_is_not_free() {
        // Loopback only: tests must not open sockets Windows Firewall asks about.
        let local = Some(IpAddr::V4(Ipv4Addr::LOCALHOST));
        // A TCP listener, as another program's server would hold.
        let tcp = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        assert!(!port_free(tcp.local_addr().unwrap().port(), local));
        // UDP alone counts too: query and voice mods use it.
        let udp = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        assert!(!port_free(udp.local_addr().unwrap().port(), local));
    }

    #[test]
    fn a_local_only_core_probes_only_its_own_address() {
        let local = IpAddr::V4(Ipv4Addr::LOCALHOST);
        assert_eq!(probed_ips(Some(local)), [local]);
        assert_eq!(
            probed_ips(None),
            [
                IpAddr::V4(Ipv4Addr::UNSPECIFIED),
                IpAddr::V6(Ipv6Addr::UNSPECIFIED)
            ]
        );
    }
}
