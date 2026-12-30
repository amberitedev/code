//! Keeps the router forwarding the ports a host wants open, and says how each is doing.
//!
//! One task owns the router and every mapping, so nothing here is locked. A mapping lasts its
//! lease by itself and is saved ([`Saved`]), so a host that restarts renews the ones it had
//! instead of asking for new ones, and dropping a [`PortForwarder`] removes none.
//!
//! Every few minutes the task forwards what should be forwarded and is not, looking for the router
//! again when none answered. Less often it renews every lease and checks every port again.

use std::{
    collections::{HashMap, HashSet},
    future::Future,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    time::{Duration, Instant, SystemTime},
};

use tokio::{
    sync::{mpsc, oneshot, watch},
    task::{AbortHandle, JoinSet},
};
use tracing::{info, warn};

use crate::{
    diagnosis::RouterFacts,
    ip::is_private,
    public_ip,
    router::{self, Mapping, Router, Transport},
};

const RENEW_EVERY: Duration = Duration::from_secs(20 * 60);
const RECONCILE_EVERY: Duration = Duration::from_secs(5 * 60);
/// How long before a router is looked for again after none answered. Shorter than a reconcile, so
/// that each one looks.
const SEARCH_AGAIN: Duration = Duration::from_secs(4 * 60);
/// Requests in a row the router may fail before it is looked for again.
const FAILURES_BEFORE_SEARCH: u32 = 3;
/// How long a program may take to open its port before it is checked anyway.
const LISTEN_WAIT: Duration = Duration::from_secs(120);

/// A port to keep open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Want {
    /// What it is for. Mappings are saved by it.
    pub key: String,
    pub port: u16,
    pub transport: Transport,
    /// Another number each time what listens there starts anew, which has it checked again.
    pub run: u64,
}

/// What the router did about one port.
#[derive(Debug, Clone)]
pub struct Asked {
    pub want: Want,
    /// This computer's address on its network, unspecified when it has none.
    pub local_ip: IpAddr,
    pub router: RouterFacts,
}

/// The last check of one port.
#[derive(Debug, Clone)]
pub struct Report {
    pub asked: Asked,
    /// Whether something on this computer accepts connections there. UDP cannot be tested, so it
    /// is taken to.
    pub listening: bool,
    pub at: SystemTime,
}

/// By [`Want::key`].
pub type Reports = HashMap<String, Report>;

/// Where a host keeps its mappings between runs. It logs what goes wrong there itself.
pub trait Saved: Send + Sync + 'static {
    fn load(&self) -> impl Future<Output = Vec<(String, Mapping)>> + Send;
    fn save(
        &self,
        key: &str,
        mapping: &Mapping,
    ) -> impl Future<Output = ()> + Send;
    fn forget(&self, key: &str) -> impl Future<Output = ()> + Send;
}

pub struct PortForwarder {
    wanted: watch::Sender<Vec<Want>>,
    asks: mpsc::UnboundedSender<Ask>,
    reports: watch::Receiver<Reports>,
}

enum Ask {
    Check(String, oneshot::Sender<()>),
    CheckNow(oneshot::Sender<Vec<Asked>>),
    RemoveAll(oneshot::Sender<bool>),
}

impl PortForwarder {
    /// Keep `wanted` forwarded from now on, as `description` in the router's own list. A saved
    /// mapping that is not wanted is removed at once, so `wanted` has to be complete.
    pub fn start(
        description: &'static str,
        saved: impl Saved,
        wanted: Vec<Want>,
    ) -> Self {
        let (wanted, wants) = watch::channel(wanted);
        let (asks, asked) = mpsc::unbounded_channel();
        let (report, reports) = watch::channel(Reports::new());
        tokio::spawn(
            Forwarding::new(description, saved, wants, report, here).run(asked),
        );
        Self {
            wanted,
            asks,
            reports,
        }
    }

    /// Forward these ports and no others.
    pub fn set(&self, wanted: Vec<Want>) {
        self.wanted.send_if_modified(|now| {
            let changed = *now != wanted;
            *now = wanted;
            changed
        });
    }

    /// The last check of each port, and when one changes.
    pub fn reports(&self) -> watch::Receiver<Reports> {
        self.reports.clone()
    }

    /// Check one port now, waiting for what listens there. Its report is out once this is done,
    /// unless nobody wants the port any more.
    pub async fn check(&self, key: &str) {
        let (answer, told) = oneshot::channel();
        let _ = self.asks.send(Ask::Check(key.into(), answer));
        let _ = told.await;
    }

    /// Ask the router for every port now, looking for it again when none answered before.
    pub async fn check_now(&self) -> Vec<Asked> {
        let (answer, told) = oneshot::channel();
        let _ = self.asks.send(Ask::CheckNow(answer));
        told.await.unwrap_or_default()
    }

    /// Stop forwarding everything, and whether every mapping is gone. One only the router can
    /// remove stays saved while it does not answer.
    pub async fn remove_all(&self) -> bool {
        self.set(Vec::new());
        let (answer, told) = oneshot::channel();
        let _ = self.asks.send(Ask::RemoveAll(answer));
        told.await.unwrap_or(false)
    }
}

/// This computer's address and the router it sends internet traffic through. Another pair means
/// another network.
type Here = (Option<Ipv4Addr>, Option<Ipv4Addr>);

fn here() -> Here {
    (public_ip::local_ipv4(), router::default_gateway())
}

/// Which ports to check.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Due {
    /// Those wanted anew.
    New,
    /// And those the router does not forward.
    Unforwarded,
    All,
}

/// What the task owns.
struct Forwarding<S> {
    description: &'static str,
    saved: S,
    wanted: watch::Receiver<Vec<Want>>,
    reports: watch::Sender<Reports>,
    here: fn() -> Here,
    router: Option<Router>,
    searched: Option<Instant>,
    found_on: Option<Here>,
    /// Requests the router failed in a row.
    failures: u32,
    /// Every mapping made and not seen to go: those wanted, and those the router could not be
    /// asked to remove yet.
    mappings: HashMap<String, Mapping>,
    /// Keys whose renewal failed. Their mapping is kept, nonce and all, and renewed again soon.
    renew: HashSet<String>,
    /// What each key was last checked as.
    checked: HashMap<String, Want>,
    /// Waits for what should listen on a port, one per key.
    listening: JoinSet<(Asked, bool)>,
    waits: HashMap<String, AbortHandle>,
    /// Who asked for a check of a key.
    callers: HashMap<String, Vec<oneshot::Sender<()>>>,
}

impl<S: Saved> Forwarding<S> {
    fn new(
        description: &'static str,
        saved: S,
        wanted: watch::Receiver<Vec<Want>>,
        reports: watch::Sender<Reports>,
        here: fn() -> Here,
    ) -> Self {
        Self {
            description,
            saved,
            wanted,
            reports,
            here,
            router: None,
            searched: None,
            found_on: None,
            failures: 0,
            mappings: HashMap::new(),
            renew: HashSet::new(),
            checked: HashMap::new(),
            listening: JoinSet::new(),
            waits: HashMap::new(),
            callers: HashMap::new(),
        }
    }

    async fn run(mut self, mut asks: mpsc::UnboundedReceiver<Ask>) {
        self.mappings = self.saved.load().await.into_iter().collect();
        self.settle(Due::All).await;
        let mut reconcile = tokio::time::interval(RECONCILE_EVERY);
        let mut renew = tokio::time::interval(RENEW_EVERY);
        reconcile.tick().await;
        renew.tick().await;
        loop {
            tokio::select! {
                changed = self.wanted.changed() => match changed {
                    Ok(()) => self.settle(Due::New).await,
                    Err(_) => return,
                },
                ask = asks.recv() => match ask {
                    Some(ask) => self.answer(ask).await,
                    None => return,
                },
                Some(waited) = self.listening.join_next_with_id() => {
                    // One that was called off has nothing to say, also when it was done by then.
                    if let Ok((id, (asked, listening))) = waited
                        && self
                            .waits
                            .get(&asked.want.key)
                            .is_some_and(|wait| wait.id() == id)
                    {
                        self.report(asked, listening);
                    }
                }
                _ = reconcile.tick() => self.settle(Due::Unforwarded).await,
                _ = renew.tick() => self.settle(Due::All).await,
            }
        }
    }

    async fn answer(&mut self, ask: Ask) {
        match ask {
            Ask::Check(key, caller) => {
                let want = self
                    .wanted
                    .borrow()
                    .iter()
                    .find(|want| want.key == key)
                    .cloned();
                if let Some(want) = want {
                    self.callers.entry(key).or_default().push(caller);
                    self.check(want).await;
                }
            }
            Ask::CheckNow(caller) => {
                if self.router.is_none() {
                    self.searched = None;
                }
                let wanted = self.wanted.borrow().clone();
                let mut asked = Vec::new();
                for want in wanted {
                    asked.extend(self.check(want).await);
                }
                let _ = caller.send(asked);
            }
            Ask::RemoveAll(caller) => {
                self.settle(Due::New).await;
                let _ = caller.send(self.mappings.is_empty());
            }
        }
    }

    /// Bring the mappings in line with what is wanted: drop those of ports nobody wants, and check
    /// the ones that are due.
    async fn settle(&mut self, due: Due) {
        let wanted = self.wanted.borrow_and_update().clone();
        let mut gone: HashSet<String> = self.mappings.keys().cloned().collect();
        gone.extend(self.checked.keys().cloned());
        // Someone may wait for a port that was never checked.
        gone.extend(self.callers.keys().cloned());
        for want in &wanted {
            gone.remove(&want.key);
        }
        for key in gone {
            self.close(&key).await;
        }
        for want in wanted {
            let new = self.checked.get(&want.key) != Some(&want);
            // A mapping whose renewal failed counts as not forwarded.
            let forwarded = self.mappings.contains_key(&want.key)
                && !self.renew.contains(&want.key);
            if new || due == Due::All || (due == Due::Unforwarded && !forwarded)
            {
                self.check(want).await;
            }
        }
    }

    fn is_wanted(&self, want: &Want) -> bool {
        self.wanted.borrow().contains(want)
    }

    /// Forward a port, or renew that, then report on it once something listens there. `None`
    /// when it is no longer wanted.
    async fn check(&mut self, want: Want) -> Option<Asked> {
        let here @ (local, gateway) = (self.here)();
        let router = match local {
            None => RouterFacts::NoProtocol { gateway },
            Some(ip) if !is_private(IpAddr::V4(ip)) => RouterFacts::NoNat,
            Some(ip) => self.forward(&want, ip, here).await?,
        };
        // A mapping from before the router was found again is not renewed yet.
        if matches!(router, RouterFacts::NoProtocol { .. })
            && self.mappings.contains_key(&want.key)
        {
            self.renew.insert(want.key.clone());
        }
        self.checked.insert(want.key.clone(), want.clone());
        let asked = Asked {
            local_ip: local.unwrap_or(Ipv4Addr::UNSPECIFIED).into(),
            router,
            want,
        };
        match asked.want.transport {
            Transport::Udp => self.report(asked.clone(), true),
            Transport::Tcp => {
                let waiting = asked.clone();
                let wait = self.listening.spawn(async move {
                    let listening = listening(waiting.want.port).await;
                    (waiting, listening)
                });
                if let Some(before) =
                    self.waits.insert(asked.want.key.clone(), wait)
                {
                    before.abort();
                }
            }
        }
        Some(asked)
    }

    fn report(&mut self, asked: Asked, listening: bool) {
        if !self.is_wanted(&asked.want) {
            return;
        }
        let key = asked.want.key.clone();
        let report = Report {
            asked,
            listening,
            at: SystemTime::now(),
        };
        self.reports.send_modify(|reports| {
            reports.insert(key.clone(), report);
        });
        for caller in self.callers.remove(&key).unwrap_or_default() {
            let _ = caller.send(());
        }
    }

    /// Look for the router when there is none, when this computer moved to another network, or
    /// after it failed [`FAILURES_BEFORE_SEARCH`] requests in a row.
    async fn find(&mut self, local: Ipv4Addr, here: Here) {
        if self.router.is_some()
            && (self.found_on != Some(here)
                || self.failures >= FAILURES_BEFORE_SEARCH)
        {
            info!("looking for the router again");
            self.router = None;
            self.searched = None;
        }
        let search = self.router.is_none()
            && self
                .searched
                .is_none_or(|searched| searched.elapsed() > SEARCH_AGAIN);
        if search {
            self.router = Router::discover(local).await;
            self.searched = Some(Instant::now());
            self.found_on = Some(here);
            self.failures = 0;
        }
    }

    /// Ask the router to forward `want`, renewing a mapping it already has, also one from an
    /// earlier run. `None` when it is no longer wanted.
    async fn forward(
        &mut self,
        want: &Want,
        local: Ipv4Addr,
        here: Here,
    ) -> Option<RouterFacts> {
        self.find(local, here).await;
        // Finding it takes seconds.
        if !self.is_wanted(want) {
            return None;
        }
        let Some(router) = &self.router else {
            return Some(RouterFacts::NoProtocol { gateway: here.1 });
        };
        let Want {
            key,
            port,
            transport,
            ..
        } = want;
        let mapping = match self.mappings.remove(key) {
            Some(mapping) if mapping.is_for(*port, *transport) => Some(mapping),
            Some(another) => {
                if !Router::remove(Some(router), &another).await {
                    warn!(%key, port = another.external, "the router kept a port open that nothing uses");
                }
                None
            }
            None => None,
        };
        let map = || router.map(*port, *transport, self.description);
        // Renewing restores a mapping the router forgot. A failed renewal may still have renewed
        // it with only the answer lost, and a new mapping would clash with that one, so the
        // mapping is kept to renew again; only one made through another router is replaced.
        let (result, kept) = match mapping {
            Some(mut mapping) => {
                match router.renew(&mut mapping, self.description).await {
                    Ok(()) => (Ok(mapping), None),
                    Err(error) if router.serves(&mapping) => {
                        (Err(error), Some(mapping))
                    }
                    Err(_) => (map().await, None),
                }
            }
            None => (map().await, None),
        };
        let granted = result
            .as_ref()
            .map(|mapping| mapping.external)
            .map_err(ToString::to_string);
        // Saved before anything else is asked: a mapping nobody remembers cannot be removed.
        match (result, kept) {
            (Ok(mapping), _) => {
                self.failures = 0;
                self.renew.remove(key);
                self.saved.save(key, &mapping).await;
                self.mappings.insert(key.clone(), mapping);
            }
            (Err(error), Some(mapping)) => {
                self.failures += 1;
                self.renew.insert(key.clone());
                self.mappings.insert(key.clone(), mapping);
                warn!(%key, %error, "could not renew a port mapping; trying again soon");
            }
            (Err(refusal), None) => {
                self.failures += 1;
                self.renew.remove(key);
                self.saved.forget(key).await;
                warn!(port, %refusal, "the router refused to forward");
            }
        }
        Some(RouterFacts::Found {
            protocols: router.protocols(),
            wan_ip: router.wan_ip().await,
            mapping: granted,
        })
    }

    /// Nobody wants `key` any more: its report goes, and its mapping once the router removed it. A
    /// mapping only the router can remove stays, saved, until it can be asked: each reconcile
    /// tries again.
    async fn close(&mut self, key: &str) {
        self.checked.remove(key);
        self.callers.remove(key);
        self.renew.remove(key);
        if let Some(wait) = self.waits.remove(key) {
            wait.abort();
        }
        self.reports
            .send_if_modified(|reports| reports.remove(key).is_some());
        let Some(mapping) = self.mappings.remove(key) else {
            self.saved.forget(key).await;
            return;
        };
        // After a restart a mapping is known before the router is.
        if mapping.needs_router()
            && let here @ (Some(local), _) = (self.here)()
        {
            self.find(local, here).await;
        }
        if Router::remove(self.router.as_ref(), &mapping).await {
            self.saved.forget(key).await;
        } else {
            self.mappings.insert(key.into(), mapping);
        }
    }
}

/// Whether something on this computer accepts connections on `port`, waiting up to
/// [`LISTEN_WAIT`] for a program that is still starting.
pub async fn listening(port: u16) -> bool {
    let deadline = Instant::now() + LISTEN_WAIT;
    loop {
        let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
        let connect = tokio::net::TcpStream::connect(address);
        if let Ok(Ok(_)) =
            tokio::time::timeout(Duration::from_secs(2), connect).await
        {
            return true;
        }
        if Instant::now() > deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use tokio::net::TcpListener;

    use super::*;
    use crate::router::tests::fake_router;

    #[derive(Clone, Default)]
    struct Memory(Arc<Mutex<HashMap<String, Mapping>>>);

    impl Saved for Memory {
        async fn load(&self) -> Vec<(String, Mapping)> {
            self.0.lock().unwrap().clone().into_iter().collect()
        }

        async fn save(&self, key: &str, mapping: &Mapping) {
            self.0.lock().unwrap().insert(key.into(), mapping.clone());
        }

        async fn forget(&self, key: &str) {
            self.0.lock().unwrap().remove(key);
        }
    }

    /// Start with `router` already found on the network `here` names.
    fn start(
        saved: Memory,
        wanted: Vec<Want>,
        here: fn() -> Here,
        router: Option<Router>,
    ) -> PortForwarder {
        let (wanted, wants) = watch::channel(wanted);
        let (asks, asked) = mpsc::unbounded_channel();
        let (report, reports) = watch::channel(Reports::new());
        let mut forwarding =
            Forwarding::new("test", saved, wants, report, here);
        forwarding.router = router;
        forwarding.found_on = Some(here());
        tokio::spawn(forwarding.run(asked));
        PortForwarder {
            wanted,
            asks,
            reports,
        }
    }

    #[tokio::test]
    async fn a_port_is_forwarded_while_it_is_wanted() {
        let gateway = Ipv4Addr::new(127, 0, 0, 2);
        let mapped = fake_router(gateway).await;
        let program =
            TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = program.local_addr().unwrap().port();
        let want = Want {
            key: "server".into(),
            port,
            transport: Transport::Tcp,
            run: 1,
        };
        let saved = Memory::default();
        let forwarder = start(
            saved.clone(),
            vec![want],
            || (Some(Ipv4Addr::new(192, 168, 1, 20)), None),
            Some(Router::nat_pmp(gateway)),
        );
        let mut reports = forwarder.reports();
        let report = reports
            .wait_for(|reports| reports.contains_key("server"))
            .await
            .unwrap()["server"]
            .clone();
        assert!(report.listening);
        assert!(matches!(
            report.asked.router,
            RouterFacts::Found { mapping: Ok(outside), .. } if outside == port + 1
        ));
        assert_eq!(mapped.lock().unwrap().get(&port), Some(&(port + 1, 1)));

        // Another check renews the mapping it has.
        forwarder.check("server").await;
        assert_eq!(mapped.lock().unwrap().get(&port), Some(&(port + 1, 2)));

        assert!(forwarder.remove_all().await);
        assert!(mapped.lock().unwrap().is_empty());
        assert!(saved.0.lock().unwrap().is_empty());
        assert!(reports.borrow().is_empty());
    }

    #[tokio::test]
    async fn a_mapping_only_the_router_can_remove_waits_for_it() {
        let mapping: Mapping = serde_json::from_str(
            r#"{"internal":25565,"external":25565,"transport":"tcp","via":{"protocol":"upnp"}}"#,
        )
        .unwrap();
        let saved = Memory::default();
        saved.save("server", &mapping).await;
        // Nobody wants the port, and no router was found to ask. A UPnP mapping may be permanent,
        // so it is kept, saved, for the next try.
        let forwarder = start(saved.clone(), vec![], || (None, None), None);
        assert!(!forwarder.remove_all().await);
        assert_eq!(saved.0.lock().unwrap().get("server"), Some(&mapping));
    }
}
