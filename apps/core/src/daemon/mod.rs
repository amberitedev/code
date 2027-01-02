//! Startup and shutdown of the Core process. `core-cli run` lands here, in the foreground or under
//! the service manager.

pub mod account;
pub mod config;
pub mod dev;
pub mod folders;
pub mod install;
pub mod paths;
pub mod sandbox;
pub mod service;
#[cfg(windows)]
pub mod win;

use std::{
    fs::File,
    future::Future,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::Arc,
};

use color_eyre::eyre::{Result, WrapErr, bail, eyre};
use engine::Engine;
use futures::channel::mpsc;
use tracing::{info, warn};
use tracing_subscriber::{
    EnvFilter, layer::SubscriberExt, util::SubscriberInitExt,
};

use crate::{
    access, api, db,
    network::{diagnosis::Off, forward::Network, tls::Identity},
    servers::Servers,
    update::Updater,
};
use account::Account;
use config::Config;
use install::InstallRecord;
use paths::Paths;

rsfx::import!({ Action, ActionUser } from "@amberite/contracts/core");

/// Every request the Core makes, to the backend and to Modrinth, names it with this.
pub(crate) const USER_AGENT: &str =
    concat!("amberite-core/", env!("CARGO_PKG_VERSION"));

const CRASH_REPORTS_DSN: &str = "https://960d83957aef3243d9406cbeb3542214@o4511631054733312.ingest.de.sentry.io/4512543945326672";

/// `core-cli run`: the launcher (see `update::launcher`), which runs Core as its child. `service`
/// is set by the Windows service manager, which starts Core that way.
pub fn run(service: bool) -> Result<()> {
    if service {
        #[cfg(windows)]
        return service::dispatch();
        #[cfg(not(windows))]
        bail!(
            "--service is for the Windows service manager; systemd and launchd use core-cli run"
        );
    }
    let paths = Paths::new(config::data_dir());
    #[cfg(unix)]
    nix::sys::stat::umask(nix::sys::stat::Mode::from_bits_truncate(0o027));
    logging(&paths, "launcher");
    let code = tokio::runtime::Runtime::new()?.block_on(
        crate::update::launcher::run(&paths, false, exit_requested()),
    )?;
    std::process::exit(code)
}

/// How Core ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Exit {
    Stopped,
    /// An update or rollback: the launcher starts the active version.
    Restart,
}

/// `core-cli core`: Core itself, as the launcher runs it. It stops when its stdin closes, which is
/// how the launcher stops it, or on Ctrl+C.
pub fn core() -> Result<()> {
    // A thread of its own: a blocking read must not hold the runtime open at exit.
    let (closed, stdin_closed) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
        let _ = closed.send(());
    });
    let stop = async {
        tokio::select! {
            _ = stdin_closed => {}
            () = exit_requested() => {}
        }
    };
    match tokio::runtime::Runtime::new()?.block_on(serve(stop))? {
        Exit::Stopped => Ok(()),
        Exit::Restart => std::process::exit(crate::update::launcher::RESTART),
    }
}

/// Run Core until `stop` resolves or an update asks for a restart: adopt running servers, then
/// serve the API over Connect, HTTPS and the local socket. Servers keep running after Core stops.
pub async fn serve(stop: impl Future<Output = ()>) -> Result<Exit> {
    let config = Config::load()?;
    if config.crash_reports {
        engine::crash_reports::start(
            CRASH_REPORTS_DSN,
            concat!("amberite-core@", env!("CARGO_PKG_VERSION")),
        );
    }
    let paths = Paths::new(&config.data_dir);
    #[cfg(unix)]
    nix::sys::stat::umask(nix::sys::stat::Mode::from_bits_truncate(0o027));
    let record = InstallRecord::load(&paths)?;
    let installed = record.is_some();
    let owner = match record {
        Some(record) => {
            let account = Account::find()?.ok_or_else(|| {
                eyre!("the Core's account is missing. Run core-cli setup again")
            })?;
            if !account.is_current()? {
                bail!(
                    "Core is installed here, so it runs as the {} account. {}",
                    account::CORE,
                    if cfg!(windows) {
                        "Start the amberite-core service instead"
                    } else {
                        "Start the amberite-core service, or run: sudo -u amberite-core core-cli run"
                    }
                );
            }
            record.owner
        }
        // Development: the account running Core is the owner.
        None => account::current_id()?,
    };
    folders::create(&paths, None)?;
    logging(&paths, "core");
    let _lock = lock(&paths)?;
    if let Err(error) = sandbox::prepare(&paths) {
        warn!(%error, "could not write our Bubblewrap");
    }
    engine::install_crypto_provider();

    let sql = db::open(&paths.database()).await?;
    let db = sql.pool().clone();
    let core_id = db::core_id(&db).await?;
    access::activity::log(
        &db,
        ActionUser::Core {},
        None,
        Action::CoreStarted {
            version: env!("CARGO_PKG_VERSION").into(),
        },
    )
    .await;
    tokio::spawn(access::activity::prune_daily(db.clone()));
    let paired = access::pairing::paired(&db).await?;
    let identity = Identity::load_or_create(&paths, paired)?;
    let http = crate::network::http()
        .user_agent(USER_AGENT)
        .connect_timeout(std::time::Duration::from_secs(15))
        .build()?;
    let keys =
        access::keys::load(db.clone(), config.backend_url.as_deref()).await?;
    let access = Arc::new(access::CoreAccess::new(db.clone(), keys));
    let engine =
        start_engine(&paths, config.backend_url.as_deref(), sql).await?;
    let storage = Arc::new(crate::storage::Storage::new(
        db.clone(),
        paths.clone(),
        core_id.clone(),
        config.backend_url.clone(),
        installed,
        Arc::clone(&access.owed),
    ));
    storage.start();
    storage.follow(engine.pool());
    let servers = Servers::open(
        paths.clone(),
        db.clone(),
        Arc::clone(&engine),
        config.port,
        config.local_only(),
    )
    .await?;
    let backups = crate::backups::Backups::open(
        paths.clone(),
        db.clone(),
        Arc::clone(&servers),
        engine.pool().reactivity().clone(),
    )
    .await?;
    let update = Arc::new(Updater::new(
        paths.clone(),
        db.clone(),
        http.clone(),
        config.update_url.clone(),
    ));
    update.follow(engine.pool());
    tokio::spawn(Arc::clone(&update).auto(Arc::clone(&servers)));
    tokio::spawn(crate::servers::restarts::run(Arc::clone(&servers)));
    let network = Arc::new(Network::new(
        db.clone(),
        config.port,
        installed,
        if config.local_only().is_some() {
            Some(Off::LocalOnly)
        } else if !config.forward_ports {
            Some(Off::Setting)
        } else {
            None
        },
        engine.pool().reactivity().clone(),
    ));
    tokio::spawn(Arc::clone(&network).run(Arc::clone(&servers)));
    tokio::spawn(crate::servers::platform::take_up(Arc::clone(&servers)));
    let state = Arc::new(api::CoreState {
        db: db.clone(),
        engine,
        servers,
        access: Arc::clone(&access),
        backups,
        update: Arc::clone(&update),
        network: Arc::clone(&network),
        storage: Arc::clone(&storage),
        consoles: Arc::default(),
        measures: api::disk::Measures::default(),
    });
    let updates = api::follow::apply_on_stop(Arc::clone(&state));
    let rpc = api::rpcs(&state)?;
    let router = api::router(Arc::clone(&state), &rpc)?;
    let address = SocketAddr::new(config.bind, config.port);
    let connect = Arc::new(crate::network::connect::Connect::open(
        address,
        identity.connect.clone(),
        Arc::clone(&network),
    )?);
    match config.backend_url.clone() {
        Some(backend_url) => {
            let (introductions, introduced) = mpsc::unbounded();
            tokio::spawn({
                let connect = Arc::clone(&connect);
                async move { connect.follow(introduced).await }
            });
            let sync = Arc::new(access::sync::Sync {
                db,
                http,
                backend_url,
                core_id,
                cert_fingerprint: identity.fingerprint.clone(),
                port: config.port,
                bind: config.bind,
                access: Arc::clone(&access),
                storage,
                servers: Arc::clone(&state.servers),
                network,
                introductions,
                sessions: state.engine.sessions.clone(),
            });
            // The updates that waited for this start read from the backend at once.
            sync.key().await;
            tokio::spawn(access::sync::run(sync));
            tokio::spawn(
                async move { state.access.keys.refresh_daily().await },
            );
        }
        None => warn!(
            "no backend is set (ACCOUNT_API_URL), so this Core cannot pair and only core-cli can use it"
        ),
    }
    tokio::spawn(updates);

    let listener = listen(address)
        .wrap_err_with(|| format!("could not listen on {address}"))?;
    // On every IPv4 address by default, so on every IPv6 one too. A machine without IPv6 skips it.
    let v6 = SocketAddr::new(IpAddr::V6(Ipv6Addr::UNSPECIFIED), config.port);
    let v6 = (config.bind == IpAddr::V4(Ipv4Addr::UNSPECIFIED))
        .then(|| listen(v6))
        .and_then(|result| {
            result
                .inspect_err(|error| warn!(%error, "not listening on IPv6"))
                .ok()
        });
    let v6_router = router.clone();
    let serve_v6 = async {
        match v6 {
            Some(v6) => {
                crate::network::tls::serve(v6, v6_router, &identity).await;
            }
            None => std::future::pending().await,
        }
    };
    info!(
        %address,
        data = %paths.root().display(),
        fingerprint = %identity.fingerprint,
        "Core {} is running",
        env!("CARGO_PKG_VERSION")
    );
    tokio::spawn(answer_once(paths.clone()));
    let exit = tokio::select! {
        () = crate::network::tls::serve(listener, router.clone(), &identity) => Exit::Stopped,
        () = serve_v6 => Exit::Stopped,
        () = connect.serve(router.clone()) => Exit::Stopped,
        result = access::local::serve(&paths, &owner, router) => {
            result?;
            Exit::Stopped
        }
        () = update.restart.notified() => {
            info!("restarting into another version; servers keep running");
            Exit::Restart
        }
        () = stop => {
            info!("stopping; servers keep running");
            Exit::Stopped
        }
    };
    connect.close().await;
    Ok(exit)
}

/// The engine on `<root>/engine`, whose instances are the servers. Nothing desktop starts. Its
/// game files and Java go in `<root>/meta`, which servers may read and run. Its share calls go
/// to `backend_url` with the Core's key (`access::sync`).
pub async fn start_engine(
    paths: &Paths,
    backend_url: Option<&str>,
    db: rsfx::sql_sqlite::SqliteClient,
) -> Result<Arc<Engine>> {
    engine::install_crypto_provider();
    let accounts = backend_url
        .map(engine::AccountEndpoints::new)
        .transpose()
        .map_err(|error| eyre!("{error:#}"))?;
    Engine::new(engine::EngineConfig {
        db,
        data_dir: paths.engine(),
        instances_dir: paths.servers(),
        logs_dir: None,
        metadata_dir: Some(paths.meta()),
        host: engine::Host::Core,
        sandbox_env: sandbox::Sandboxes::new(paths.clone())
            .env()
            .await
            .cloned()
            .map_err(|error| format!("{error:#}")),
        max_concurrent_downloads: 10,
        max_concurrent_writes: 10,
        feeds: engine::Feeds::new(),
        accounts,
        hooks: None,
        server_lists: None,
        secrets: None,
        user_agent: USER_AGENT.to_owned(),
        persistence: rsfx::persistence::BackingPersistence::memory(),
        modrinth_api: None,
    })
    .await
    .map_err(|error| eyre!("the engine did not start: {error:#}"))
}

/// A TCP listener on `address`. An IPv6 one takes IPv6 only, so it can sit next to the IPv4
/// one on every OS.
fn listen(address: SocketAddr) -> std::io::Result<tokio::net::TcpListener> {
    let socket = socket2::Socket::new(
        socket2::Domain::for_address(address),
        socket2::Type::STREAM,
        None,
    )?;
    if address.is_ipv6() {
        socket.set_only_v6(true)?;
    }
    // Lets a restarted Core take its port back at once. Windows lets another process share
    // the port with it, so there it stays off.
    #[cfg(unix)]
    socket.set_reuse_address(true)?;
    socket.bind(&address.into())?;
    socket.listen(1024)?;
    socket.set_nonblocking(true)?;
    tokio::net::TcpListener::from_std(socket.into())
}

/// Ask this Core for `/health` over the local socket, so the first answer, which writes the
/// health marker, comes even when nobody else asks.
async fn answer_once(paths: Paths) {
    let client = crate::cli::Client::at(paths);
    for _ in 0..20 {
        if client.is_up().await {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    warn!("Core could not reach its own local socket");
}

/// Log to the console and to a file in `logs/` named `prefix` that starts over daily, keeping a
/// week.
fn logging(paths: &Paths, prefix: &str) {
    let file = tracing_appender::rolling::Builder::new()
        .rotation(tracing_appender::rolling::Rotation::DAILY)
        .filename_prefix(prefix)
        .filename_suffix("log")
        .max_log_files(7)
        .build(paths.logs())
        .ok();
    let _ = tracing_subscriber::registry()
        .with(EnvFilter::try_from_default_env().unwrap_or_else(|_| {
            EnvFilter::new("warn,core_cli=info,connect=info")
        }))
        .with(tracing_subscriber::fmt::layer())
        .with(file.map(|file| {
            tracing_subscriber::fmt::layer()
                .with_ansi(false)
                .with_writer(file)
        }))
        .try_init();
}

/// Hold the lock that keeps a second Core off this data folder, until the process exits.
fn lock(paths: &Paths) -> Result<File> {
    let path = paths.core_lock();
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&path)
        .wrap_err_with(|| format!("could not open {}", path.display()))?;
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(std::fs::TryLockError::WouldBlock) => {
            bail!("another Core already runs on {}", paths.root().display())
        }
        Err(std::fs::TryLockError::Error(error)) => Err(error.into()),
    }
}

/// Resolves on Ctrl+C, or a service manager's stop on Unix.
async fn exit_requested() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut terminate) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = terminate.recv() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_core_cannot_take_the_data_folder() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(dir.path());
        folders::create(&paths, None).unwrap();
        let first = lock(&paths).unwrap();
        assert!(lock(&paths).is_err());
        drop(first);
        assert!(lock(&paths).is_ok());
    }
}
