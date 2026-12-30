//! The shared file pool's store: encrypted objects named by hash, kept
//! for versions a backend-signed ticket names, served to whoever holds a fetch ticket.
//!
//! It runs as `core-cli store`, a child process the Core starts and supervises, and is reached only
//! through the Core: the Core forwards `/store/...` from its own address and port to the store's
//! HTTP listener on `127.0.0.1`, unread. The store has no identity of its own: no backend record,
//! key, or sign-in, no database, and neither the Core's backend key nor its TLS key, so a
//! compromise of it yields none. What it holds reaches the backend in the Core's reports.
//!
//! The Core manages it over its stdin and stdout ([`local`]): the store says where it listens, then
//! answers status, drop, and config calls. Only the Core holds the pipes, so the calls need no
//! token. Closing stdin stops the store. stderr is its log, which the Core copies into its own.
//!
//! Its routes are `StoreApi` in `@amberite/contracts/store` ([`server`]), and [`client`] is how
//! everyone else calls them. [`keys`] and [`tickets`] check the backend's tickets, for the store
//! and for the Core's own sign-in.
#![cfg_attr(
    test,
    allow(
        clippy::disallowed_methods,
        reason = "no crash cuts off a test's files"
    )
)]

pub mod client;
pub mod keys;
mod limits;
pub mod local;
mod objects;
mod pull;
mod server;
mod tar;
pub mod tickets;

use std::{
    net::Ipv4Addr,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

use color_eyre::eyre::{Result, WrapErr};
use shared::Hash;
use tracing::{info, warn};

rsfx::import!({
    EgressSpent, HeldVersion, InvalidUpload, ListedObject, NotHeld, PullFailed, PulledVersion,
    RangeNotSatisfiable, Sha256, StoreApi, StoreBusy, StoreFailed, StoreFull, TicketProblem,
    TicketRefused, UploadAbandoned, UploadStatus, VersionList
} from "@amberite/contracts/store");
rsfx::import!({
    Audience, FetchTicket, PublicKey, PublicKeys, PullSource, PullTicket, StoreHost, StoreTicket,
    TICKET_ISSUER, TicketCommon, TicketKeysApi, TicketKind
} from "@amberite/contracts/tickets");
rsfx::import!({ DISK_MARGIN_BYTES, MAX_VERSION_LIST_BYTES } from "@amberite/contracts/limits");

use keys::{JsonFile, Keys};
use limits::Limits;
use local::{Caps, Dropped, Status};
pub use objects::JUST_CAME;
use objects::{Index, Layout, ListExt, ListState, ObjectExt};

const GC_EVERY: Duration = Duration::from_secs(10 * 60);

/// `core-cli store`, as the Core starts it.
#[derive(Debug, clap::Args)]
pub struct Args {
    /// The store's own folder.
    #[arg(long)]
    pub data_dir: PathBuf,
    /// The audience pool tickets must name.
    #[arg(long)]
    pub core_id: String,
    /// The backend whose keys sign tickets, or `none`.
    #[arg(long)]
    pub backend_url: String,
    /// Bytes the store may hold.
    #[arg(long)]
    pub cap: u64,
    /// Bytes it may serve a day.
    #[arg(long)]
    pub egress_cap: u64,
    /// Let a pull copy from a private address, as Cores do in development.
    #[arg(long)]
    pub allow_private_sources: bool,
}

/// Why the store refuses a call: one of the contract's errors, which each route narrows to its
/// own (`server`).
#[derive(Debug)]
pub(crate) enum Refusal {
    TicketRefused(TicketRefused),
    StoreBusy(StoreBusy),
    EgressSpent(EgressSpent),
    NotHeld(NotHeld),
    RangeNotSatisfiable(RangeNotSatisfiable),
    InvalidUpload(InvalidUpload),
    StoreFull(StoreFull),
    UploadAbandoned(UploadAbandoned),
    PullFailed(PullFailed),
    StoreFailed(StoreFailed),
}

pub(crate) fn invalid(message: impl Into<String>) -> Refusal {
    Refusal::InvalidUpload(InvalidUpload {
        message: message.into(),
    })
}

pub(crate) fn not_held(message: &str) -> Refusal {
    Refusal::NotHeld(NotHeld {
        message: message.into(),
    })
}

fn full(message: &str) -> Refusal {
    Refusal::StoreFull(StoreFull {
        message: message.into(),
    })
}

/// An I/O failure as the answer a caller sees; the cause goes to the log.
pub(crate) fn io_error(error: std::io::Error) -> Refusal {
    warn!(%error, "the store failed");
    Refusal::StoreFailed(StoreFailed {})
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// Everything the store's routes reach.
pub struct Store {
    layout: Layout,
    core_id: String,
    keys: Keys<JsonFile>,
    allow_private_sources: bool,
    /// Pulls from other Cores. One for the life of the store.
    client: client::StoreClient,
    caps: Mutex<Caps>,
    index: Mutex<Index>,
    limits: Limits,
}

impl Store {
    /// The store in `layout`'s folder, creating it when missing.
    fn open(
        layout: Layout,
        core_id: String,
        keys: Keys<JsonFile>,
        allow_private_sources: bool,
        caps: Caps,
    ) -> std::io::Result<Self> {
        layout.create()?;
        let index = Index::load(&layout)?;
        Ok(Self {
            limits: Limits::load(layout.egress()),
            layout,
            core_id,
            keys,
            allow_private_sources,
            client: client::StoreClient::new(concat!(
                "amberite-core-store/",
                env!("CARGO_PKG_VERSION")
            )),
            caps: Mutex::new(caps),
            index: Mutex::new(index),
        })
    }

    fn caps(&self) -> Caps {
        *self.caps.lock().expect("not poisoned")
    }

    fn set_caps(&self, caps: Caps) {
        *self.caps.lock().expect("not poisoned") = caps;
    }

    fn index(&self) -> std::sync::MutexGuard<'_, Index> {
        self.index.lock().expect("not poisoned")
    }

    fn is_stored(&self, root: &Hash) -> bool {
        self.index().stored.contains_key(root)
    }

    /// Whether `root` is stored, for a push or pull that counts on it staying ([`objects::JUST_CAME`]).
    fn keep(&self, root: &Hash) -> bool {
        let mut index = self.index();
        index.came(*root);
        index.stored.contains_key(root)
    }

    /// Take `list` as `root`'s, checked against `root`, `max_bytes` (a store ticket's), and the
    /// caps, and keep it pending until every object is present. Returns the objects missing.
    async fn begin(
        &self,
        root: &Hash,
        list: VersionList,
        max_bytes: Option<u64>,
    ) -> Result<Vec<Hash>, Refusal> {
        list.check(root).map_err(invalid)?;
        if max_bytes.is_some_and(|max| list.bytes() > max) {
            return Err(invalid(
                "The version is larger than its ticket allows.",
            ));
        }
        let missing = objects::missing(&self.layout, &list)
            .await
            .map_err(io_error)?;
        let needed: u64 = list
            .objects
            .iter()
            .filter(|entry| missing.contains(&entry.parsed()))
            .map(|entry| entry.size)
            .sum();
        // The cap check and the reservation are one step under the index lock, so concurrent
        // uploads count each other. A later failure takes the reservation back.
        let cap = self.caps().cap;
        let list = Arc::new(list);
        let reserved = {
            let mut index = self.index();
            if index.used_with(Some(&list)) > cap {
                return Err(full(
                    "This Core's storage for shared files is full.",
                ));
            }
            (!index.pending.contains_key(root)).then(|| {
                let at = now();
                index.pending.insert(*root, (at, Arc::clone(&list)));
                at
            })
        };
        let unreserve = || {
            if reserved.is_some() {
                self.index().pending.remove(root);
            }
        };
        let free = shared::disk::free(self.layout.root())
            .inspect_err(|_| unreserve())
            .map_err(io_error)?;
        if free < needed + DISK_MARGIN_BYTES as u64 {
            unreserve();
            return Err(full("This Core's disk is full."));
        }
        if let Some(at) = reserved {
            objects::write_atomic(
                &self.layout.list(root, ListState::Pending(at)),
                &serde_json::to_vec(list.as_ref()).expect("lists serialize"),
            )
            .await
            .inspect_err(|_| unreserve())
            .map_err(io_error)?;
        }
        Ok(missing)
    }

    /// Store `root`'s pending list once every object is present. Returns those still missing.
    async fn finish(&self, root: &Hash) -> Result<Vec<Hash>, Refusal> {
        let pending = {
            let mut index = self.index();
            // Now and not only once stored, so no drop takes the list away as it is written.
            index.came(*root);
            index.pending.get(root).cloned()
        };
        let Some((at, list)) = pending else {
            if self.is_stored(root) {
                return Ok(Vec::new());
            }
            return Err(Refusal::UploadAbandoned(UploadAbandoned {}));
        };
        let missing = objects::missing(&self.layout, &list)
            .await
            .map_err(io_error)?;
        if !missing.is_empty() {
            return Ok(missing);
        }
        objects::write_atomic(
            &self.layout.list(root, ListState::Stored),
            &serde_json::to_vec(list.as_ref()).expect("lists serialize"),
        )
        .await
        .map_err(io_error)?;
        {
            let mut index = self.index();
            index.pending.remove(root);
            index.stored.insert(*root, list);
            index.came(*root);
        }
        let _ = tokio::fs::remove_file(
            self.layout.list(root, ListState::Pending(at)),
        )
        .await;
        info!(%root, "stored a version");
        Ok(Vec::new())
    }

    /// Stop holding `roots`, except those that just came. Their lists are kept as dropped for the
    /// grace period, so fetch tickets already out keep working; cleanup deletes the objects after.
    fn drop_versions(&self, roots: &[Hash]) -> std::io::Result<Dropped> {
        let at = now();
        let mut spared = false;
        for root in roots {
            // Held through the rename, so no upload counts on a version that is going.
            let mut index = self.index();
            let Some(list) = index.stored.get(root).cloned() else {
                continue;
            };
            if index.just_came(root) {
                spared = true;
                continue;
            }
            std::fs::rename(
                self.layout.list(root, ListState::Stored),
                self.layout.list(root, ListState::Dropped(at)),
            )?;
            index.stored.remove(root);
            index.dropped.push((*root, at, list));
            info!(%root, "dropped a version");
        }
        Ok(Dropped { spared })
    }

    fn status(&self) -> std::io::Result<Status> {
        let caps = self.caps();
        let (used, versions) = {
            let index = self.index();
            let versions = index
                .stored
                .iter()
                .map(|(root, list)| HeldVersion {
                    root: (*root).into(),
                    bytes: list.bytes(),
                })
                .collect();
            (index.used(), versions)
        };
        Ok(Status {
            cap: caps.cap,
            used,
            free: shared::disk::free(self.layout.root())?,
            egress_cap: caps.egress_cap,
            egress_today: self.limits.egress_today(),
            versions,
        })
    }

    /// Delete what no list needs any more.
    async fn collect_garbage(self: &Arc<Self>) {
        let store = Arc::clone(self);
        let done = tokio::task::spawn_blocking(move || {
            objects::collect_garbage(&store.layout, &store.index, now())
        })
        .await;
        match done {
            Ok(Ok(())) => {}
            Ok(Err(error)) => warn!(%error, "could not clean up the store"),
            Err(error) => warn!(%error, "the store's cleanup stopped"),
        }
    }
}

/// `core-cli store`: serve until stdin closes, which is how the Core stops it.
pub async fn main(args: Args) -> Result<()> {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "sharing_storage=info".into()),
        )
        // The Core writes each line into its own log, which adds the time.
        .without_time()
        .with_ansi(false)
        .with_writer(std::io::stderr)
        .try_init();
    let backend_url =
        Some(args.backend_url).filter(|url| !url.is_empty() && url != "none");
    let layout = Layout::new(&args.data_dir);
    let keys = keys::load_file(
        layout.keys(),
        keys::http(concat!("amberite-core-store/", env!("CARGO_PKG_VERSION"))),
        backend_url.as_deref(),
    );
    let store = Arc::new(
        Store::open(
            layout,
            args.core_id,
            keys,
            args.allow_private_sources,
            Caps {
                cap: args.cap,
                egress_cap: args.egress_cap,
            },
        )
        .wrap_err_with(|| {
            format!("could not open the store in {}", args.data_dir.display())
        })?,
    );
    if backend_url.is_some() {
        let store = Arc::clone(&store);
        tokio::spawn(async move { store.keys.refresh_daily().await });
    }
    let background = Arc::clone(&store);
    tokio::spawn(async move {
        loop {
            background.collect_garbage().await;
            tokio::time::sleep(GC_EVERY).await;
        }
    });
    let saver = Arc::clone(&store);
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            saver.limits.save().await;
        }
    });

    let server = rsfx::http::HttpServer::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let port = server.local_addr()?.port();
    let local = local::serve(
        Arc::clone(&store),
        port,
        tokio::io::stdin(),
        tokio::io::stdout(),
    );
    // Dropping the server when stdin closes closes its connections too.
    tokio::select! {
        served = server.serve(server::app(Arc::clone(&store))) => served?,
        local = local => {
            if let Err(error) = local {
                warn!(%error, "lost the pipes to the Core");
            }
        }
    }
    store.limits.save().await;
    Ok(())
}
