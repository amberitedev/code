//! Which ports Core asks the router to forward, and how reachable each is.
//!
//! Core wants its own port forwarded, on TCP for the store and on UDP for Connect, and each running
//! server's game port. `connect`'s [`PortForwarder`] keeps that so. A server's mapping goes when the
//! server stops, never when Core exits: servers outlive Core, and a mapping lasts its lease (an
//! hour) by itself. Mappings are kept in the database, so a Core that restarts renews the ones it
//! had instead of asking for new ones.
//!
//! What comes back about each port is kept as a diagnosis in words, which the API reports with its
//! single next step.

use std::{
    collections::{BTreeMap, HashMap},
    mem::discriminant,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::Arc,
    time::Duration,
};

use connect::{
    diagnosis::{Outside, RouterFacts},
    forward::{self, Asked, PortForwarder, Saved, Want},
    router::{self, Mapping, Transport},
};
use sqlx::SqlitePool;
use tokio::sync::{SetOnce, broadcast::error::RecvError};
use tracing::{info, warn};

use super::{
    diagnosis::{Diagnosis, Facts, Firewall, Off, diagnose},
    public_ip,
};
use crate::{
    access::now,
    servers::{Servers, server_rows},
};

/// The key of Core's own TCP mapping and report.
pub const CORE: &str = "core";
/// The key of the UDP mapping of Core's port, which Connect listens on. It has no report: nothing
/// here can test a UDP port, and an introduction offers it next to the addresses that need no
/// router.
const CONNECT: &str = "connect";
/// How Core shows in the router's own list of forwarded ports.
const DESCRIPTION: &str = "Amberite Core";
/// How often the wanted ports are worked out again, for a server event that was missed or a server
/// that could not be read.
const LOOK_AGAIN: Duration = Duration::from_secs(5 * 60);
/// How often, and how far apart, running servers that could not be read are tried again at start.
const READ_AGAIN: u32 = 5;
const READ_WAIT: Duration = Duration::from_secs(2);

/// What Core found about one port.
#[derive(Debug, Clone)]
pub struct Report {
    pub diagnosis: Diagnosis,
    /// Where the port is joined from the internet, while Core can tell it is usable there.
    pub outside: Option<SocketAddr>,
    /// Unix seconds.
    pub at: i64,
}

/// Forwarding and reachability for one Core.
pub struct Network {
    db: SqlitePool,
    api_port: u16,
    /// `core-cli setup` opened the firewall.
    installed: bool,
    /// Why Core does not talk to the router, also in tests, which must not. `None` while on.
    off: Option<Off>,
    /// Set by [`run`](Self::run), once every server that runs is known.
    forwarder: SetOnce<PortForwarder>,
    /// The servers whose ports are wanted, by id.
    running: tokio::sync::Mutex<BTreeMap<String, Running>>,
    reports: std::sync::Mutex<HashMap<String, Report>>,
    /// Tells `WatchServers` that a report changed.
    reactivity: rsfx::reactivity::Reactivity,
    /// Where players join this Core's servers: its public address, or its own network's when it
    /// has none. Backend sync keeps it current (`access::sync`).
    join_ip: std::sync::Mutex<Option<IpAddr>>,
}

#[derive(Clone)]
struct Running {
    name: String,
    want: Want,
}

struct Wanted {
    ports: Vec<Want>,
    /// Every running server is in it.
    complete: bool,
}

/// What [`Network::check_now`] found: Core's own port, and every port the router was asked to
/// forward.
#[derive(Debug, Clone)]
pub struct Checked {
    pub facts: Facts,
    /// The router this computer sends internet traffic through.
    pub gateway: Option<Ipv4Addr>,
    pub mappings: Vec<Mapped>,
}

/// One port the router was asked to forward.
#[derive(Debug, Clone)]
pub struct Mapped {
    /// Ready to print: `Core` or `server "SMP"`.
    pub what: String,
    pub transport: Transport,
    pub port: u16,
    /// The outside port the router granted, or its refusal in words.
    pub outside: Result<u16, String>,
}

impl Network {
    pub fn new(
        db: SqlitePool,
        api_port: u16,
        installed: bool,
        off: Option<Off>,
        reactivity: rsfx::reactivity::Reactivity,
    ) -> Self {
        Self {
            db,
            api_port,
            installed,
            off,
            forwarder: SetOnce::new(),
            running: tokio::sync::Mutex::default(),
            reports: std::sync::Mutex::default(),
            reactivity,
            join_ip: std::sync::Mutex::default(),
        }
    }

    /// A Network that never talks to the router.
    #[cfg(test)]
    pub fn off(db: SqlitePool) -> Self {
        Self::new(
            db,
            0,
            false,
            Some(Off::Setting),
            rsfx::reactivity::Reactivity::new(),
        )
    }

    /// The Core's API port, which the store and Connect share.
    pub fn api_port(&self) -> u16 {
        self.api_port
    }

    /// Whether `core-cli setup` installed this Core.
    pub fn installed(&self) -> bool {
        self.installed
    }

    /// The last check of a server's port, or of Core's with [`CORE`].
    pub fn report(&self, key: &str) -> Option<Report> {
        self.reports.lock().expect("not poisoned").get(key).cloned()
    }

    /// The IP players join this Core's servers at, with each server's game port. `None` until
    /// backend sync has looked it up once.
    pub fn join_ip(&self) -> Option<IpAddr> {
        *self.join_ip.lock().expect("not poisoned")
    }

    pub fn set_join_ip(&self, ip: IpAddr) {
        *self.join_ip.lock().expect("not poisoned") = Some(ip);
    }

    /// The port on the router's internet side that reaches Connect, when the router forwards
    /// one.
    pub fn connect_port(&self) -> Option<u16> {
        let reports = self.forwarder.get()?.reports();
        match &reports.borrow().get(CONNECT)?.asked.router {
            RouterFacts::Found {
                mapping: Ok(port), ..
            } => Some(*port),
            _ => None,
        }
    }

    /// Forward Core's port and every running server's, and keep what is found about each. Runs as
    /// long as Core does.
    pub async fn run(self: Arc<Self>, servers: Arc<Servers>) {
        if self.off.is_some() {
            return;
        }
        let mut events = servers.events.subscribe();
        // The runs Core adopted at start were announced before this subscribed, and are all known.
        let forwarder = {
            let mut running = self.running.lock().await;
            let mut wanted = self.wanted(&servers, &mut running).await;
            // Starting without a server that runs would close its port.
            for _ in 0..READ_AGAIN {
                if wanted.complete {
                    break;
                }
                tokio::time::sleep(READ_WAIT).await;
                wanted = self.wanted(&servers, &mut running).await;
            }
            PortForwarder::start(
                DESCRIPTION,
                Saves(self.db.clone()),
                wanted.ports,
            )
        };
        let mut reports = forwarder.reports();
        let _ = self.forwarder.set(forwarder);
        let mut again = tokio::time::interval(LOOK_AGAIN);
        again.reset();
        loop {
            tokio::select! {
                event = events.recv() => match event {
                    Ok(_) | Err(RecvError::Lagged(_)) => {
                        self.refresh(&servers).await;
                        self.take_reports().await;
                    }
                    Err(RecvError::Closed) => return,
                },
                _ = again.tick() => self.refresh(&servers).await,
                changed = reports.changed() => match changed {
                    Ok(()) => self.take_reports().await,
                    Err(_) => return,
                },
            }
        }
    }

    /// Have the ports of the servers that run now forwarded, and no others.
    async fn refresh(&self, servers: &Servers) {
        let forwarder = self.forwarder.wait().await;
        // Held until the ports are set, so an older look at the servers never wins.
        let mut running = self.running.lock().await;
        let wanted = self.wanted(servers, &mut running).await;
        forwarder.set(wanted.ports);
    }

    /// Every port to forward now, with `running` brought up to date.
    async fn wanted(
        &self,
        servers: &Servers,
        running: &mut BTreeMap<String, Running>,
    ) -> Wanted {
        let mut before = std::mem::take(running);
        let mut complete = true;
        for id in servers.running() {
            let Some(run) = servers.run_of(&id) else {
                continue;
            };
            match self.server(servers, &id, run).await {
                Ok(Some(server)) => {
                    running.insert(id, server);
                }
                Ok(None) => {}
                // One that cannot be read right now keeps its port.
                Err(error) => {
                    warn!(%id, %error, "could not read a running server");
                    match before.remove(&id) {
                        Some(server) => {
                            running.insert(id, server);
                        }
                        None => complete = false,
                    }
                }
            }
        }
        let own = |key: &str, transport| Want {
            key: key.into(),
            port: self.api_port,
            transport,
            run: 0,
        };
        let ports = [own(CORE, Transport::Tcp), own(CONNECT, Transport::Udp)]
            .into_iter()
            .chain(running.values().map(|server| server.want.clone()))
            .collect();
        Wanted { ports, complete }
    }

    async fn server(
        &self,
        servers: &Servers,
        id: &str,
        run: u64,
    ) -> color_eyre::Result<Option<Running>> {
        let server = server_rows::get(&self.db, servers.engine(), id).await?;
        Ok(server.and_then(|server| {
            Some(Running {
                want: Want {
                    key: id.into(),
                    port: u16::try_from(server.port).ok()?,
                    transport: Transport::Tcp,
                    run,
                },
                name: server.name,
            })
        }))
    }

    /// Ask the router for Core's ports and every running server's now, looking for it again
    /// when none answered before. `None` while forwarding is off.
    pub async fn check_now(&self, servers: &Servers) -> Option<Checked> {
        if self.off.is_some() {
            return None;
        }
        self.refresh(servers).await;
        let asked = self.forwarder.wait().await.check_now().await;
        let running = self.running.lock().await;
        let mappings = asked
            .iter()
            .filter_map(|asked| {
                let RouterFacts::Found { mapping, .. } = &asked.router else {
                    return None;
                };
                Some(Mapped {
                    what: match asked.want.key.as_str() {
                        CORE | CONNECT => "Core".into(),
                        // One that stopped meanwhile has nothing to report.
                        id => format!("server \"{}\"", running.get(id)?.name),
                    },
                    transport: asked.want.transport,
                    port: asked.want.port,
                    outside: mapping.clone(),
                })
            })
            .collect();
        let core = asked.into_iter().find(|asked| asked.want.key == CORE)?;
        Some(Checked {
            // Core's port listens while Core answers this.
            facts: self.facts("Core's store".into(), core, true),
            gateway: router::default_gateway(),
            mappings,
        })
    }

    /// Forward a running server's port if it is not yet, and check it again. While forwarding
    /// is off, only check whether it answers on this computer.
    pub async fn check(&self, servers: &Servers, id: &str) {
        if self.off.is_some() {
            return self.check_here(servers, id).await;
        }
        self.refresh(servers).await;
        self.forwarder.wait().await.check(id).await;
        self.take_reports().await;
    }

    async fn check_here(&self, servers: &Servers, id: &str) {
        let Some(run) = servers.run_of(id) else {
            return;
        };
        let Ok(Some(server)) = self.server(servers, id, run).await else {
            return;
        };
        let listening = forward::listening(server.want.port).await;
        let asked = Asked {
            local_ip: public_ip::local_ipv4()
                .unwrap_or(Ipv4Addr::UNSPECIFIED)
                .into(),
            router: RouterFacts::NotAsked,
            want: server.want,
        };
        let facts = self.facts(game(&server.name), asked, listening);
        if servers.run_of(id) == Some(run) {
            let mut reports = self.reports.lock().expect("not poisoned");
            let report = report(&facts, now(), reports.get(id));
            reports.insert(id.into(), report);
        }
        self.reactivity.invalidate([crate::servers::LIST]);
    }

    /// Put what the forwarder found into words. A server that stopped or started anew has no
    /// report from the run before, also while the forwarder is still busy with the router.
    async fn take_reports(&self) {
        let Some(forwarder) = self.forwarder.get() else {
            return;
        };
        let running = self.running.lock().await;
        {
            let mut reports = self.reports.lock().expect("not poisoned");
            let mut found = forwarder.reports().borrow().clone();
            found.retain(|key, found| {
                key == CORE
                    || running
                        .get(key)
                        .is_some_and(|server| server.want == found.asked.want)
            });
            reports.retain(|key, _| found.contains_key(key));
            for (key, found) in found {
                let what = match running.get(&key) {
                    Some(server) => game(&server.name),
                    None => "Core's store".into(),
                };
                let facts = self.facts(what, found.asked, found.listening);
                let report = report(
                    &facts,
                    chrono::DateTime::<chrono::Utc>::from(found.at).timestamp(),
                    reports.get(&key),
                );
                reports.insert(key, report);
            }
        }
        self.reactivity.invalidate([crate::servers::LIST]);
    }

    fn facts(&self, what: String, asked: Asked, listening: bool) -> Facts {
        Facts {
            what,
            port: asked.want.port,
            transport: asked.want.transport,
            local_ip: asked.local_ip,
            listening,
            firewall: self.firewall(),
            router: asked.router,
            off: self.off,
            outside: Outside::NotChecked(
                "this Core has no test from the internet yet".into(),
            ),
        }
    }

    /// `core-cli setup` opens the firewall for Core's port and the server ports, and Core never
    /// changes it, so after setup it is open as far as Core knows.
    fn firewall(&self) -> Firewall {
        if self.installed {
            Firewall::Open
        } else {
            Firewall::Unsure {
                found: "Core runs without core-cli setup, which opens it".into(),
                fix: vec![
                    "Run core-cli doctor fix as admin. It opens the firewall for Core's port and the server ports."
                        .into(),
                ],
            }
        }
    }
}

fn game(name: &str) -> String {
    format!("Minecraft server \"{name}\"")
}

/// Diagnose `facts`, and log what is new. Checks repeat every few minutes; the log says what
/// changed since `previous`, not the same advice again.
fn report(facts: &Facts, at: i64, previous: Option<&Report>) -> Report {
    let diagnosis = diagnose(facts);
    let previous = previous.map(|report| &report.diagnosis);
    if changed(previous, &diagnosis) {
        if !diagnosis.usable() {
            info!("{}", diagnosis.render(facts));
        } else if previous.is_some() {
            info!("{}: {}", facts.what, diagnosis.title);
        }
    }
    Report {
        outside: outside(facts, &diagnosis),
        diagnosis,
        at,
    }
}

/// Whether a check found something other than the one before it: another case or another
/// cause.
fn changed(previous: Option<&Diagnosis>, now: &Diagnosis) -> bool {
    previous.is_none_or(|previous| {
        discriminant(&previous.case) != discriminant(&now.case)
            || previous.title != now.title
    })
}

/// Where a usable port is joined from the internet: this computer's own public address, or the
/// router's internet side with the port it granted.
fn outside(facts: &Facts, diagnosis: &Diagnosis) -> Option<SocketAddr> {
    if !diagnosis.usable() {
        return None;
    }
    match &facts.router {
        RouterFacts::NoNat => Some(SocketAddr::new(facts.local_ip, facts.port)),
        RouterFacts::Found {
            wan_ip: Some(ip),
            mapping: Ok(port),
            ..
        } => Some(SocketAddr::new(*ip, *port)),
        _ => None,
    }
}

/// The `port_mappings` table.
struct Saves(SqlitePool);

impl Saved for Saves {
    async fn load(&self) -> Vec<(String, Mapping)> {
        let rows: Vec<(String, String)> =
            sqlx::query_as("SELECT key, mapping FROM port_mappings")
                .fetch_all(&self.0)
                .await
                .unwrap_or_else(|error| {
                    warn!(%error, "could not read the saved port mappings");
                    Vec::new()
                });
        rows.into_iter()
            .filter_map(|(key, mapping)| {
                let mapping = serde_json::from_str(&mapping)
                    .inspect_err(|error| {
                        warn!(%key, %error, "forgot a port mapping Core cannot read");
                    })
                    .ok()?;
                Some((key, mapping))
            })
            .collect()
    }

    async fn save(&self, key: &str, mapping: &Mapping) {
        let result = sqlx::query(
            "INSERT INTO port_mappings (key, mapping) VALUES (?, ?) \
         ON CONFLICT (key) DO UPDATE SET mapping = excluded.mapping",
        )
        .bind(key)
        .bind(serde_json::to_string(mapping).expect("serializes"))
        .execute(&self.0)
        .await;
        if let Err(error) = result {
            warn!(%key, %error, "could not save a port mapping");
        }
    }

    async fn forget(&self, key: &str) {
        let _ = sqlx::query("DELETE FROM port_mappings WHERE key = ?")
            .bind(key)
            .execute(&self.0)
            .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    #[test]
    fn the_same_result_is_logged_once() {
        use connect::diagnosis::Case;

        let result = |case, title: &str| Diagnosis {
            case,
            title: title.into(),
            checks: Vec::new(),
            found: Vec::new(),
            fix: Vec::new(),
        };
        let no_upnp =
            result(Case::NoProtocol, "The router does not forward ports");
        assert!(changed(None, &no_upnp), "the first check is logged");
        // The same advice again, with other checks behind it, is not.
        let mut again = no_upnp.clone();
        again.found.push("tried again".into());
        assert!(!changed(Some(&no_upnp), &again));
        assert!(changed(
            Some(&no_upnp),
            &result(Case::NoProtocol, "The router refused the port")
        ));
        assert!(changed(
            Some(&no_upnp),
            &result(Case::Unverified, "The router does not forward ports")
        ));
    }

    #[tokio::test]
    async fn mappings_outlive_a_core() {
        let mapping: Mapping = serde_json::from_str(
            r#"{"internal":25565,"external":25565,"transport":"tcp","via":{"protocol":"upnp"}}"#,
        )
        .unwrap();
        let saves = Saves(db::memory().await);
        saves.save("server", &mapping).await;
        assert_eq!(saves.load().await, [("server".to_owned(), mapping)]);
        saves.forget("server").await;
        assert!(saves.load().await.is_empty());
    }
}
