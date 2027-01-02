use std::{
    collections::HashMap,
    ffi::OsStr,
    io::ErrorKind,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::{Path, PathBuf},
    str::FromStr,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use parking_lot::Mutex;
use rand::{RngExt, distr::Alphanumeric};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::Semaphore,
    time::Instant,
};
use tracing::{error, info, warn};
use url::Url;
use uuid::Uuid;

use crate::{
    ExposedPath, PathPermission, Requests, SandboxHandle,
    api::desktop::{OpenFileDialogArgs, OpenFileDialogFilter},
};

const DEFAULT_SESSION_JOIN: &str =
    "https://sessionserver.mojang.com/session/minecraft/join";

/// How every token starts that stands for a real one in a game.
const STAND_IN: &str = "SandboxAccessToken_";
/// Each game has an address of its own below these, which no other one knows.
const ACCOUNT_SERVICES: [&str; 2] = ["/sandboxauth/", "/sandboxrealms/"];

const MAX_CONNECTIONS: usize = 64;

const UPSTREAM_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const UPSTREAM_READ_TIMEOUT: Duration = Duration::from_secs(30);
const WRITE_TIMEOUT: Duration = Duration::from_secs(30);
/// The game waits for a request of its own meanwhile, and gives up on that after 5 seconds.
const RESUMED_DISCOVERY_TIMEOUT: Duration = Duration::from_secs(2);

/// macOS's sandbox handles file dialogs without any intervention.
const SHOWS_FILE_DIALOGS: bool = cfg!(not(target_os = "macos"));

/// This is only necessary on Linux X11.
/// On Windows, the drag_intercept.rs code intercepts the drop, grants access, and forwards it.
/// On macOS, the OS grants access before sending the drop
/// On Wayland, the game receives a FD which it can use with the xdg document portal to
/// receive access to the file through FUSE.
const EXPOSES_DROPPED_FILES: bool =
    cfg!(not(any(windows, target_os = "macos")));

fn shows_file_dialogs(requests: &Requests) -> bool {
    SHOWS_FILE_DIALOGS && requests.choose_files
}

fn exposes_dropped_files(requests: &Requests) -> bool {
    EXPOSES_DROPPED_FILES && requests.dropped_files
}

/// The link is already parsed, so its scheme, and the host of a website, are in lower case.
fn is_link_allowed(requests: &Requests, url: &Url) -> bool {
    requests
        .links
        .iter()
        .any(|start| url.as_str().starts_with(start.as_str()))
}

#[derive(Default)]
struct DiscoveredEndpoints {
    custom_session_join: Option<Url>,
    replace_authorization_header: HashMap<Arc<str>, Url>,
    /// Set when a game asked for these before this program ran. It asks only once, at its start.
    ask_again: bool,
}

// todo(boris): idk how this will look in ffi, probably going to be a bit of a pain so feel free
// to adjust as much as you want
pub trait SandboxApiLauncher: Send + Sync {
    /// Retrieve the session token for a given account
    fn login(&self, uuid: Uuid, token: tokio::sync::oneshot::Sender<Arc<str>>);
}

/// Contains info required for the game to communicate with the sandbox api
/// Dropping this handle will result in the child being unregistered
/// Dropping all handles will result in the localhost server being stopped until the next call to start
#[derive(Clone)]
pub struct SandboxApiChild(Arc<SandboxApiChildInner>);

/// Everything the service knew of a child, so that another run of the launcher can serve it.
#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct SavedApiChild {
    dummy_access_token: Arc<str>,
    account_key: Arc<str>,
    secret: Arc<str>,
    /// Of the service then. The sandbox still knows the launcher by it.
    pub(crate) port: u16,
    pub(crate) account: Uuid,
    requests: Requests,
}

struct SandboxApiChildInner {
    dummy_access_token: Arc<str>,
    account_key: Arc<str>,
    secret: Arc<str>,
    port: u16,
    notify: Arc<tokio::sync::Notify>,
    inner: Arc<Mutex<SandboxApiServiceInner>>,
}

impl std::fmt::Debug for SandboxApiChild {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SandboxApiChild").finish()
    }
}

impl SandboxApiChild {
    pub fn get_dummy_access_token(&self) -> Arc<str> {
        self.0.dummy_access_token.clone()
    }

    pub fn get_secret(&self) -> Arc<str> {
        self.0.secret.clone()
    }

    pub fn get_address(&self) -> SocketAddr {
        SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), self.0.port)
    }

    /// `None` once it is no longer registered.
    pub(crate) fn save(&self) -> Option<SavedApiChild> {
        let inner = self.0.inner.lock();
        let child = inner.children_by_secret.get(&self.0.secret)?;
        let account = inner.stand_ins.get(&self.0.account_key)?.account;
        Some(SavedApiChild {
            dummy_access_token: self.0.dummy_access_token.clone(),
            account_key: self.0.account_key.clone(),
            secret: self.0.secret.clone(),
            port: self.0.port,
            account,
            requests: Requests::clone(&child.requests),
        })
    }

    /// Arguments which make the game use the sandbox api, when running it with the
    /// sandbox agent and the [secret ones](Self::get_secret_jvm_arguments). `address` is the one it has
    /// inside of the sandbox.
    pub fn get_jvm_arguments(&self, address: SocketAddr) -> Vec<String> {
        let requests = self
            .0
            .inner
            .lock()
            .children_by_secret
            .get(&self.0.secret)
            .map(|child| child.requests.clone())
            .unwrap_or_default();
        let mut args = vec![
            format!("-Dmodrinth.sandboxagent.address={address}"),
            "-Dmodrinth.sandboxagent.transform.auth=true".to_owned(),
            "-Dmodrinth.sandboxagent.transform.openuri=true".to_owned(),
        ];
        for (transform, allowed) in [
            ("dragdrop", exposes_dropped_files(&requests)),
            ("filedialog", shows_file_dialogs(&requests)),
        ] {
            if allowed {
                args.push(format!(
                    "-Dmodrinth.sandboxagent.transform.{transform}=true"
                ));
            }
        }

        args.extend([
            "-Drealms.environment=local".to_owned(),
            "-Dminecraft.api.env=sandboxauth".to_owned(),
            // used in 1.21.9 (authlib 7) - 26.2 (authlib 9)
            "-Dminecraft.api.profiles.host=https://api.mojang.com".to_owned(),
            // used in 1.16 (authlib 2) - 1.20.3 (authlib 5)
            "-Dminecraft.api.account.host=https://api.mojang.com".to_owned(),
            // used in 1.16 (authlib 2) - 1.20.2 (authlib 4)
            "-Dminecraft.api.auth.host=https://authserver.mojang.com"
                .to_owned(),
        ]);
        args
    }

    /// The ones that let whoever knows them act as this game. They belong in
    /// [`SandboxCommand::secret_options`](crate::SandboxCommand::secret_options).
    pub fn get_secret_jvm_arguments(&self, address: SocketAddr) -> Vec<String> {
        let Self(child) = self;
        let auth =
            format!("http://{address}/sandboxauth/{}", child.account_key);
        let realms =
            format!("http://{address}/sandboxrealms/{}", child.account_key);
        vec![
            format!("-Dmodrinth.sandboxagent.secret={}", child.secret),
            format!("-Dmodrinth.sandboxagent.realms={realms}"),
            // used in 26.3 (authlib 10)+
            format!("-Dminecraft.api.discovery.host={auth}/discovery"),
            // used in 1.16 (authlib 2) - 26.2 (authlib 9)
            format!("-Dminecraft.api.session.host={auth}/session"),
            // used in 1.16 (authlib 2) - 26.2 (authlib 9)
            format!("-Dminecraft.api.services.host={auth}/services"),
        ]
    }

    /// What the game can ask for, which is nothing until this is called. Its JVM arguments depend on
    /// it.
    pub fn set_requests(&self, requests: Requests) {
        if let Some(child) = self
            .0
            .inner
            .lock()
            .children_by_secret
            .get_mut(&self.0.secret)
        {
            child.requests = Arc::new(requests);
        }
    }

    pub fn set_sandbox_handle(&self, sandbox_handle: crate::SandboxHandle) {
        if let Some(child) = self
            .0
            .inner
            .lock()
            .children_by_secret
            .get_mut(&self.0.secret)
        {
            child.handle = Some(sandbox_handle);
        }
    }
}

impl Drop for SandboxApiChildInner {
    fn drop(&mut self) {
        {
            let mut inner = self.inner.lock();
            inner.children_by_secret.remove(&self.secret);
            inner.stand_ins.remove(&self.account_key);
        }

        self.notify.notify_waiters();
    }
}

#[derive(Clone)]
pub struct SandboxApiService {
    notify: Arc<tokio::sync::Notify>,
    http_client: reqwest::Client,
    launcher_api: Arc<dyn SandboxApiLauncher>,
    inner: Arc<Mutex<SandboxApiServiceInner>>,
    connections: Arc<Semaphore>,
}

#[derive(Default, Clone, Debug)]
struct ServiceChildState {
    handle: Option<SandboxHandle>,
    requests: Arc<Requests>,
    disallow_request_access: Arc<AtomicBool>,
}

/// What one game signs in with.
#[derive(Clone)]
struct StandIn {
    token: Arc<str>,
    account: Uuid,
}

#[derive(Default)]
struct SandboxApiServiceInner {
    reuse_buffer: Option<Vec<u8>>,
    discovered_endpoints: DiscoveredEndpoints,
    children_by_secret: HashMap<Arc<str>, ServiceChildState>,
    /// By the key in the address of the game.
    stand_ins: HashMap<Arc<str>, StandIn>,
    /// Where the server listens, while there are children.
    port: Option<u16>,
}

impl SandboxApiService {
    pub fn new(launcher_api: Arc<dyn SandboxApiLauncher>) -> Self {
        let http_client = reqwest::Client::builder()
            .connect_timeout(UPSTREAM_CONNECT_TIMEOUT)
            .read_timeout(UPSTREAM_READ_TIMEOUT)
            .build()
            .expect("client configuration should be valid");
        Self::new_with_client(launcher_api, http_client)
    }

    pub fn new_with_client(
        launcher_api: Arc<dyn SandboxApiLauncher>,
        http_client: reqwest::Client,
    ) -> Self {
        Self {
            notify: Arc::default(),
            http_client,
            launcher_api,
            inner: Arc::default(),
            connections: Arc::new(Semaphore::new(MAX_CONNECTIONS)),
        }
    }

    /// Fails when there is no port to listen on. The game must not start then, because it would tell
    /// its secrets to whoever has the address.
    pub fn start(self, account_uuid: Uuid) -> std::io::Result<SandboxApiChild> {
        let random = || {
            rand::rng()
                .sample_iter(Alphanumeric)
                .take(32)
                .map(char::from)
                .collect::<String>()
        };
        self.register(SavedApiChild {
            dummy_access_token: format!("{STAND_IN}{}", random()).into(),
            account_key: random().into(),
            secret: random().into(),
            port: 0,
            account: account_uuid,
            requests: Requests::default(),
        })
    }

    /// Serves a child that an earlier run of the launcher started. The sandbox has to be brought to the
    /// address it has now.
    pub(crate) fn resume(
        self,
        child: SavedApiChild,
    ) -> std::io::Result<SandboxApiChild> {
        self.inner.lock().discovered_endpoints.ask_again = true;
        self.register(child)
    }

    fn register(
        self,
        child: SavedApiChild,
    ) -> std::io::Result<SandboxApiChild> {
        let SavedApiChild {
            dummy_access_token,
            account_key,
            secret,
            port: _,
            account,
            requests,
        } = child;
        let port = {
            let mut inner = self.inner.lock();
            let port = match inner.port {
                Some(port) => port,
                None => {
                    let listener =
                        std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
                    listener.set_nonblocking(true)?;
                    let listener = TcpListener::from_std(listener)?;
                    let address = listener.local_addr()?;
                    info!("starting sandboxapi service on {address}");
                    tokio::task::spawn(
                        self.clone().run_localhost_server(listener),
                    );
                    *inner.port.insert(address.port())
                }
            };
            // The server looks at these under the same lock before it stops
            inner.children_by_secret.insert(
                secret.clone(),
                ServiceChildState {
                    requests: Arc::new(requests),
                    ..Default::default()
                },
            );
            inner.stand_ins.insert(
                account_key.clone(),
                StandIn {
                    token: dummy_access_token.clone(),
                    account,
                },
            );
            port
        };

        Ok(SandboxApiChild(Arc::new(SandboxApiChildInner {
            dummy_access_token,
            account_key,
            secret,
            port,
            notify: self.notify.clone(),
            inner: self.inner,
        })))
    }

    async fn run_localhost_server(self, listener: TcpListener) {
        loop {
            // Before looking, so that no change after it is missed
            let notify = self.notify.clone().notified_owned();
            {
                let mut inner = self.inner.lock();
                if inner.children_by_secret.is_empty() {
                    inner.port = None;
                    return;
                }
            }
            let accept = async {
                let permit = self
                    .connections
                    .clone()
                    .acquire_owned()
                    .await
                    .expect("the semaphore is never closed");
                (listener.accept().await, permit)
            };
            tokio::select! {
                (res, permit) = accept => {
                    match res {
                        Ok((stream, _)) => {
                            let service = self.clone();
                            tokio::task::spawn(async move {
                                _ = service.handle_incoming(stream).await;
                                drop(permit);
                            });
                        }
                        Err(err) => {
                            // Errors are usually temporary, so keep the server running
                            warn!("sandboxapi service failed to accept connection: {err}");
                            tokio::time::sleep(Duration::from_millis(50)).await;
                        }
                    }
                },
                _ = notify => {},
            }
        }
    }

    async fn handle_incoming(self, stream: TcpStream) -> std::io::Result<()> {
        let mut buf = self
            .inner
            .lock()
            .reuse_buffer
            .take()
            .unwrap_or_else(|| vec![0_u8; 1024]);
        let res = self
            .clone()
            .handle_incoming_with_buffer(stream, &mut buf)
            .await;
        match &mut self.inner.lock().reuse_buffer {
            Some(old) => {
                if old.len() < buf.len() {
                    *old = buf;
                }
            }
            v => *v = Some(buf),
        }
        res
    }

    async fn handle_incoming_with_buffer(
        self,
        mut stream: TcpStream,
        buf: &mut Vec<u8>,
    ) -> std::io::Result<()> {
        let deadline = Instant::now() + Duration::from_secs(5);

        let mut read = 0;
        'read_loop: loop {
            if read == buf.len() {
                if buf.len() >= 1048576 {
                    return Err(ErrorKind::OutOfMemory.into());
                }
                buf.resize(buf.len() * 2, 0);
            }

            let n = tokio::select! {
                n = stream.read(&mut buf[read..]) => n?,
                _ = tokio::time::sleep_until(deadline) => {
                    return Err(ErrorKind::TimedOut.into());
                }
            };
            read += n;

            if read == 0 {
                return Ok(());
            }

            let mut headers = [httparse::EMPTY_HEADER; 32];
            let mut request = httparse::Request::new(&mut headers);
            let Ok(parsed) = request.parse(&buf[..read]) else {
                return Err(ErrorKind::InvalidData.into());
            };

            let httparse::Status::Complete(body_offset) = parsed else {
                if n == 0 {
                    return Err(ErrorKind::InvalidData.into());
                } else {
                    continue;
                }
            };

            // Make sure we're read enough content according to Content-Length
            if n > 0 {
                for header in request.headers.iter() {
                    if !header.name.eq_ignore_ascii_case("Content-Length") {
                        continue;
                    }
                    let Ok(content_length_str) = str::from_utf8(header.value)
                    else {
                        break;
                    };
                    let Ok(content_length) =
                        content_length_str.parse::<usize>()
                    else {
                        break;
                    };
                    let received_length = read - body_offset;
                    if received_length < content_length {
                        continue 'read_loop;
                    }
                    break;
                }
            }

            self.handle_request(request, &buf[body_offset..read], stream)
                .await;
            return Ok(());
        }
    }

    async fn handle_request(
        self,
        request: httparse::Request<'_, '_>,
        body: &[u8],
        mut stream: TcpStream,
    ) {
        let Some(path) = request.path else {
            RequestStatus::NotFound.write(stream).await;
            return;
        };
        let (path, params) = path.split_once('?').unwrap_or((path, ""));
        let params_or_none = if params.is_empty() {
            None
        } else {
            Some(params)
        };

        // A token can get out, such as when a mod starts Minecraft again and puts it on a command line.
        // So it only counts at the address of its own game.
        let account_service = ACCOUNT_SERVICES.iter().find_map(|service| {
            let (key, rest) = path.strip_prefix(service)?.split_once('/')?;
            Some((key, format!("{service}{rest}")))
        });
        let (key, path) = match &account_service {
            Some((key, path)) => (*key, path.as_str()),
            None => ("", path),
        };
        let stand_in = self.inner.lock().stand_ins.get(key).cloned();
        if stand_in.is_none()
            && ACCOUNT_SERVICES
                .iter()
                .any(|service| path.starts_with(service))
        {
            RequestStatus::Forbidden.write(stream).await;
            return;
        }
        let stand_in = stand_in.as_ref();

        // We check for this authorization header in order to prevent other applications
        // on the system from interacting with our API. This isn't strictly necessary, but
        // is good practice
        let child_state = if path.starts_with("/sandboxapi/") {
            match self.clone().check_authorization_secret(&request) {
                Ok(child_state) => Some(child_state),
                Err(error_status) => {
                    error_status.write(stream).await;
                    return;
                }
            }
        } else {
            None
        };
        let requests = child_state
            .as_ref()
            .map(|child_state| Arc::clone(&child_state.requests))
            .unwrap_or_default();

        if let Some(realms_path) = path.strip_prefix("/sandboxrealms/") {
            if let Ok(mut url) = Url::parse(&format!(
                "https://pc.realms.minecraft.net/{realms_path}"
            )) {
                url.set_query(params_or_none);
                self.proxy_with_replacement(
                    &request,
                    stand_in,
                    body.to_vec(),
                    url,
                    stream,
                )
                .await;
            }
            return;
        }

        match path {
            "/sandboxapi/open-uri" => {
                if request.method != Some("POST") {
                    RequestStatus::MethodNotAllowed.write(stream).await;
                    return;
                }
                let status =
                    self.handle_request_open_uri(params, child_state).await;
                status.write(stream).await;
            }
            "/sandboxapi/request-access" => {
                if !exposes_dropped_files(&requests) {
                    RequestStatus::Forbidden.write(stream).await;
                    return;
                }
                if request.method != Some("GET") {
                    RequestStatus::MethodNotAllowed.write(stream).await;
                    return;
                }
                match self
                    .handle_request_request_access(params, child_state)
                    .await
                {
                    Ok(path) => {
                        write_text_response(stream, &path.to_string_lossy())
                            .await
                    }
                    Err(error_status) => error_status.write(stream).await,
                };
            }
            "/sandboxapi/open-file-dialog" => {
                if !shows_file_dialogs(&requests) {
                    RequestStatus::Forbidden.write(stream).await;
                    return;
                }
                if request.method != Some("GET") {
                    RequestStatus::MethodNotAllowed.write(stream).await;
                    return;
                }
                match self
                    .handle_request_open_file_dialog(params, child_state)
                    .await
                {
                    Ok(paths) => {
                        let mut response = String::new();
                        for path in paths {
                            if !response.is_empty() {
                                response.push('\n');
                            }
                            response.push_str(&path.to_string_lossy());
                        }
                        write_text_response(stream, &response).await
                    }
                    Err(error_status) => error_status.write(stream).await,
                };
            }
            "/sandboxauth/session/session/minecraft/join" => {
                // Need special handling for the join request since it puts the
                // access token in the body instead of in the Authorization header
                // like all other requests
                let Ok(mut join_request) =
                    serde_json::from_slice::<MinecraftJoinRequest>(body)
                else {
                    RequestStatus::BadRequest.write(stream).await;
                    return;
                };

                let own = stand_in
                    .filter(|own| own.account == join_request.selected_profile);
                match self.real_token(own, &join_request.access_token).await {
                    Ok(Some(real_token)) => {
                        join_request.access_token = real_token;
                    }
                    Ok(None) => {}
                    Err(error_status) => {
                        error_status.write(stream).await;
                        return;
                    }
                }

                let Ok(new_body) = serde_json::to_vec(&join_request) else {
                    RequestStatus::InternalServerError.write(stream).await;
                    return;
                };

                self.discover_for_resumed_games().await;
                let to = self
                    .inner
                    .lock()
                    .discovered_endpoints
                    .custom_session_join
                    .clone()
                    .or_else(|| Url::parse(DEFAULT_SESSION_JOIN).ok());

                let Some(mut to) = to else {
                    RequestStatus::InternalServerError.write(stream).await;
                    return;
                };

                to.set_query(params_or_none);
                self.proxy_with_replacement(
                    &request, stand_in, new_body, to, stream,
                )
                .await;
            }
            "/sandboxauth/discovery" => {
                // The one the game reached us at, which can differ from ours in a sandbox.
                let Some(address) = request
                    .headers
                    .iter()
                    .find(|header| header.name.eq_ignore_ascii_case("Host"))
                    .and_then(|header| str::from_utf8(header.value).ok())
                else {
                    RequestStatus::BadRequest.write(stream).await;
                    return;
                };
                let here = format!("http://{address}/sandboxauth/{key}");
                let discovery_result = match self.discover(&here).await {
                    Ok(discovery_result) => discovery_result,
                    Err(error_status) => {
                        error_status.write(stream).await;
                        return;
                    }
                };

                if write_json_response(&mut stream, &discovery_result)
                    .await
                    .is_err()
                {
                    RequestStatus::InternalServerError.write(stream).await;
                }
            }
            _ => {
                if let Some(session_path) =
                    path.strip_prefix("/sandboxauth/session/")
                {
                    // Proxy minecraft.api.session.host requests
                    let Ok(mut to) = Url::parse(&format!(
                        "https://sessionserver.mojang.com/{session_path}"
                    )) else {
                        RequestStatus::BadRequest.write(stream).await;
                        return;
                    };
                    to.set_query(params_or_none);
                    self.proxy_with_replacement(
                        &request,
                        stand_in,
                        body.to_vec(),
                        to,
                        stream,
                    )
                    .await;
                    return;
                } else if let Some(service_path) =
                    path.strip_prefix("/sandboxauth/services/")
                {
                    // Proxy minecraft.api.services.host requests
                    let Ok(mut to) = Url::parse(&format!(
                        "https://api.minecraftservices.com/{service_path}"
                    )) else {
                        RequestStatus::BadRequest.write(stream).await;
                        return;
                    };
                    to.set_query(params_or_none);
                    self.proxy_with_replacement(
                        &request,
                        stand_in,
                        body.to_vec(),
                        to,
                        stream,
                    )
                    .await;
                    return;
                } else if path.starts_with("/sandboxauth/discovered-service") {
                    // Arbitrary service discovered through discovery.minecraftservices.com (26.3+)
                    self.discover_for_resumed_games().await;
                    let to = self
                        .inner
                        .lock()
                        .discovered_endpoints
                        .replace_authorization_header
                        .get(path)
                        .cloned();
                    if let Some(mut to) = to {
                        to.set_query(params_or_none);
                        self.proxy_with_replacement(
                            &request,
                            stand_in,
                            body.to_vec(),
                            to,
                            stream,
                        )
                        .await;
                        return;
                    }
                }
                RequestStatus::NotFound.write(stream).await;
            }
        }
    }

    /// Where Minecraft's services are, as the game that reaches us at `here` should see it. Requests to
    /// those are passed on to the real ones from then on.
    async fn discover(
        &self,
        here: &str,
    ) -> Result<MinecraftDiscoveryResult, RequestStatus> {
        let discovery = self
            .http_client
            .get("https://discovery.minecraftservices.com/minecraft/client")
            .send()
            .await
            .map_err(|_| RequestStatus::InternalServerError)?;

        let mut discovery_result =
            match discovery.json::<MinecraftDiscoveryResult>().await {
                Ok(discovery_result) => discovery_result,
                Err(err) => {
                    error!("failed to get discovery: {:?}", err);
                    return Err(RequestStatus::InternalServerError);
                }
            };

        discovery_result.environment = Some("sandboxauth".into());
        for (service_name, endpoints) in
            &mut discovery_result.discovery.services
        {
            for (endpoint_name, endpoint) in &mut endpoints.endpoints {
                let Some(old_uri) = &endpoint.uri else {
                    continue;
                };
                if old_uri.contains('{') && old_uri.contains('}') {
                    // Skip URIs with path replacements for now, currently these are only
                    // used for profile/skin lookups which are unauthenticated anyways
                    continue;
                }
                let Ok(old_url) = Url::parse(old_uri) else {
                    continue;
                };
                if !old_url.has_host() {
                    continue;
                }

                // Custom behaviour for session join since it puts the access token in the
                // body instead of the Authorization header
                if &**service_name == "session" && &**endpoint_name == "join" {
                    // Update custom_session_join
                    self.inner
                        .lock()
                        .discovered_endpoints
                        .custom_session_join =
                        if &**old_uri == DEFAULT_SESSION_JOIN {
                            None
                        } else {
                            Some(old_url)
                        };

                    // Override join with our custom endpoint
                    *endpoint = MinecraftEndpoint {
                        uri: Some(
                            format!("{here}/session/session/minecraft/join")
                                .into(),
                        ),
                        valid_uris: None,
                        other_values: HashMap::default(),
                    };
                } else {
                    // Create new endpoint string
                    let new_endpoint_path: Arc<str> = format!("/sandboxauth/discovered-service/{service_name}/{endpoint_name}").into();
                    let new_endpoint: Arc<str> = format!("{here}/discovered-service/{service_name}/{endpoint_name}").into();

                    self.inner
                        .lock()
                        .discovered_endpoints
                        .replace_authorization_header
                        .insert(new_endpoint_path.clone(), old_url);

                    *endpoint = MinecraftEndpoint {
                        uri: Some(new_endpoint),
                        valid_uris: None,
                        other_values: HashMap::default(),
                    };
                }
            }
        }

        self.inner.lock().discovered_endpoints.ask_again = false;
        Ok(discovery_result)
    }

    /// Without an answer, the services are where they always were.
    async fn discover_for_resumed_games(&self) {
        let ask_again = self.inner.lock().discovered_endpoints.ask_again;
        if !ask_again {
            return;
        }
        let found =
            tokio::time::timeout(RESUMED_DISCOVERY_TIMEOUT, self.discover(""));
        if !matches!(found.await, Ok(Ok(_))) {
            warn!("unable to find Minecraft's services again");
        }
    }

    /// The real token for the one that stands for it in the game that asks, and `None` for what is not
    /// ours. Refuses the one of another game.
    async fn real_token(
        &self,
        stand_in: Option<&StandIn>,
        token: &str,
    ) -> Result<Option<Arc<str>>, RequestStatus> {
        if let Some(own) = stand_in
            && *own.token == *token
        {
            let (sender, receiver) = tokio::sync::oneshot::channel();
            self.launcher_api.login(own.account, sender);
            return receiver
                .await
                .map(Some)
                .map_err(|_| RequestStatus::Unauthorized);
        }
        if token.starts_with(STAND_IN) {
            return Err(RequestStatus::Unauthorized);
        }
        Ok(None)
    }

    async fn proxy_with_replacement(
        self,
        request: &httparse::Request<'_, '_>,
        stand_in: Option<&StandIn>,
        body: Vec<u8>,
        to: Url,
        mut stream: TcpStream,
    ) {
        let headers = match self
            .create_headers_with_replacement(request, stand_in)
            .await
        {
            Ok(headers) => headers,
            Err(status) => {
                status.write(stream).await;
                return;
            }
        };

        let method = request
            .method
            .and_then(|method| {
                reqwest::Method::from_bytes(method.as_bytes()).ok()
            })
            .unwrap_or(reqwest::Method::GET);

        let response = self
            .http_client
            .request(method.clone(), to.clone())
            .headers(headers)
            .body(body)
            .send()
            .await;

        let response = match response {
            Ok(response) => response,
            Err(err) => {
                tracing::error!(
                    "Sandbox service was unable to send request to upstream {to}: {err}"
                );
                RequestStatus::InternalServerError.write(stream).await;
                return;
            }
        };

        let status = response.status();

        let mut builder = Vec::from("HTTP/1.1 ");
        builder.extend_from_slice(response.status().as_str().as_bytes());
        if let Some(canonical_reason) = response.status().canonical_reason() {
            builder.push(b' ');
            builder.extend_from_slice(canonical_reason.as_bytes());
        }
        builder.extend_from_slice(b"\r\n");

        let no_body = status.is_informational()
            || status == reqwest::StatusCode::NO_CONTENT
            || status == reqwest::StatusCode::NOT_MODIFIED;
        let override_content_length =
            !no_body && method != reqwest::Method::HEAD;

        let connection_listed_headers: Vec<String> = response
            .headers()
            .get_all(reqwest::header::CONNECTION)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .flat_map(|value| value.split(','))
            .map(|name| name.trim().to_ascii_lowercase())
            .filter(|name| !name.is_empty())
            .collect();

        for (name, value) in response.headers() {
            let lowercase_name = name.as_str().trim().to_ascii_lowercase();
            if is_hop_by_hop_header(lowercase_name.as_str())
                || connection_listed_headers
                    .iter()
                    .any(|listed| listed == lowercase_name.as_str())
            {
                continue;
            }
            if override_content_length
                && name.as_str().eq_ignore_ascii_case("content-length")
            {
                continue;
            }
            builder.extend_from_slice(name.as_str().as_bytes());
            builder.extend_from_slice(b": ");
            builder.extend_from_slice(value.as_bytes());
            builder.extend_from_slice(b"\r\n");
        }

        let content = match response.bytes().await {
            Ok(content) => content,
            Err(err) => {
                tracing::error!(
                    "Sandbox service was unable to read upstream response from {to}: {err}"
                );
                RequestStatus::InternalServerError.write(stream).await;
                return;
            }
        };

        if override_content_length {
            builder.extend_from_slice(
                format!("Content-Length: {}\r\n", content.len()).as_bytes(),
            );
        }
        builder.extend_from_slice(b"Connection: close\r\n\r\n");
        builder.extend_from_slice(&content);

        write_response(&mut stream, &builder).await;
    }

    async fn create_headers_with_replacement(
        &self,
        request: &httparse::Request<'_, '_>,
        stand_in: Option<&StandIn>,
    ) -> Result<HeaderMap, RequestStatus> {
        let mut headers = HeaderMap::new();

        for old_header in request.headers.iter() {
            if is_hop_by_hop_header(&old_header.name.to_ascii_lowercase()) {
                continue;
            }
            if old_header.name.eq_ignore_ascii_case("Host")
                || old_header.name.eq_ignore_ascii_case("Content-Length")
                || old_header.name.eq_ignore_ascii_case("Connection")
            {
                // Reqwest will automatically set these headers
                continue;
            }
            // Access token authorization header
            if old_header.name.eq_ignore_ascii_case("Authorization")
                && let Some(bearer) = old_header.value.strip_prefix(b"Bearer")
                && let Ok(bearer) = str::from_utf8(bearer)
            {
                let access_token = bearer.trim_ascii_start();
                if let Some(real_token) =
                    self.real_token(stand_in, access_token).await?
                {
                    if let Ok(header_value) =
                        HeaderValue::from_str(&format!("Bearer {real_token}"))
                    {
                        headers.insert("Authorization", header_value);
                    }
                    continue;
                }
            }
            // Realms cookie header
            if old_header.name.eq_ignore_ascii_case("Cookie")
                && let Ok(cookie) = str::from_utf8(old_header.value)
            {
                let mut new_cookie = String::new();
                let mut first = true;
                for element in cookie.split(';') {
                    if first {
                        first = false;
                    } else {
                        new_cookie.push(';');
                    }

                    // Auth cookie is `sid=token:access:uuid`
                    if let Some((key, value)) = element.split_once('=')
                        && key == "sid"
                        && let Some(right) = value.strip_prefix("token:")
                        && let Some((token, uuid_str)) = right.split_once(':')
                        && let Ok(uuid) = Uuid::from_str(uuid_str)
                    {
                        let own = stand_in.filter(|own| own.account == uuid);
                        if let Some(real_token) =
                            self.real_token(own, token).await?
                        {
                            new_cookie.push_str("sid=token:");
                            new_cookie.push_str(&real_token);
                            new_cookie.push(':');
                            new_cookie.push_str(uuid_str);
                            continue;
                        }
                    }
                    new_cookie.push_str(element);
                }

                if let Ok(header_value) = HeaderValue::from_str(&new_cookie) {
                    headers.insert("Cookie", header_value);
                }
                continue;
            }
            if let Ok(header_name) = HeaderName::from_str(old_header.name)
                && let Ok(header_value) =
                    HeaderValue::from_bytes(old_header.value)
            {
                headers.append(header_name, header_value);
            }
        }

        Ok(headers)
    }

    fn check_authorization_secret(
        self,
        request: &httparse::Request<'_, '_>,
    ) -> Result<ServiceChildState, RequestStatus> {
        for header in request.headers.iter() {
            if header.name == "Authorization" {
                let Some(token) =
                    header.value.trim_ascii_start().strip_prefix(b"Bearer")
                else {
                    return Err(RequestStatus::Forbidden);
                };
                let Ok(token) = str::from_utf8(token) else {
                    return Err(RequestStatus::BadRequest);
                };
                if let Some(child) = self
                    .inner
                    .lock()
                    .children_by_secret
                    .get(token.trim_ascii_start())
                {
                    return Ok(child.clone());
                } else {
                    return Err(RequestStatus::Forbidden);
                }
            }
        }
        Err(RequestStatus::Unauthorized)
    }

    async fn handle_request_open_uri(
        self,
        params: &str,
        child_state: Option<ServiceChildState>,
    ) -> RequestStatus {
        let mut uri = None;
        for (key, value) in
            params.split("&").filter_map(|arg| arg.split_once('='))
        {
            if key == "uri" {
                uri = Some(value);
            } else {
                warn!("unrecognized option for open-uri: {key}");
            }
        }

        let Some(encoded) = uri else {
            return RequestStatus::BadRequest;
        };

        let encoded = encoded.replace("+", "%20");
        let Ok(decoded) = urlencoding::decode(&encoded) else {
            return RequestStatus::BadRequest;
        };

        let Ok(url) = url::Url::parse(&decoded) else {
            return RequestStatus::BadRequest;
        };

        let is_allowed = child_state
            .as_ref()
            .is_some_and(|child| is_link_allowed(&child.requests, &url));
        if !is_allowed {
            return RequestStatus::Forbidden;
        }

        if url.scheme() == "file" {
            let Ok(path) = url.to_file_path() else {
                return RequestStatus::BadRequest;
            };
            let Some(sandbox_handle) =
                child_state.and_then(|child_state| child_state.handle)
            else {
                return RequestStatus::InternalServerError;
            };
            if sandbox_handle.is_path_risky_or_blocked(&path) {
                warn!(
                    path = %path.display(),
                    "refusing to open risky or blocked path"
                );
                return RequestStatus::OK;
            }
            if let Ok(path) = path.canonicalize() {
                if path.is_dir() {
                    tokio::task::spawn(super::desktop::open_dir(path));
                } else {
                    tokio::task::spawn(super::desktop::launch_file_safe(
                        path,
                        sandbox_handle,
                    ));
                }
            };
            // If the path doesn't exist, do nothing. This prevents enumeration of existing files
            RequestStatus::OK
        } else {
            let sandbox_handle =
                child_state.and_then(|child_state| child_state.handle);
            tokio::task::spawn(super::desktop::open_url(url, sandbox_handle));
            RequestStatus::OK
        }
    }

    /// Exposes a file which was drag-dropped on the game.
    async fn handle_request_request_access(
        self,
        params: &str,
        child_state: Option<ServiceChildState>,
    ) -> Result<PathBuf, RequestStatus> {
        let Some(child_state) = child_state else {
            return Err(RequestStatus::InternalServerError);
        };

        let Some(sandbox_handle) = child_state.handle else {
            return Err(RequestStatus::InternalServerError);
        };

        let mut path = None;
        for (key, value) in
            params.split("&").filter_map(|arg| arg.split_once('='))
        {
            if key == "path" {
                path = Some(value);
            } else {
                warn!("unrecognized option for request-access: {key}");
            }
        }

        let Some(encoded) = path else {
            return Err(RequestStatus::BadRequest);
        };

        let encoded = encoded.replace("+", "%20");
        let Ok(decoded) = urlencoding::decode(&encoded) else {
            return Err(RequestStatus::BadRequest);
        };

        let path = Path::new(&*decoded);

        if sandbox_handle.is_path_readable(path) {
            return Ok(path.to_path_buf());
        }

        if child_state.disallow_request_access.load(Ordering::SeqCst) {
            return Err(RequestStatus::Unauthorized);
        }

        info!(
            path = %path.display(),
            "got request to access dropped file"
        );

        if sandbox_handle.is_path_risky_or_blocked(path) {
            warn!(
                "rejecting request-access since the path is risky or blocked"
            );
            return Err(RequestStatus::Unauthorized);
        }

        if !path.exists() {
            // This API should only be used for DnD file paths
            // Therefore, it should only ever be called for files that actually exist
            // If we're receiving a request for a file that doesn't exist, it's possible
            // that a malicious program is attempting to enumerate files on the computer
            // To prevent this, we return Unauthorized and block the process from further requests
            //
            // Note: We only prevent access in this specific case. A mod asking for access to a
            // non-zip file isn't malicious since a user can drag non-zip files into the window
            child_state
                .disallow_request_access
                .store(true, Ordering::SeqCst);
            warn!(
                "rejecting request-access since the path doesn't exist, blocking application from further requests"
            );
            return Err(RequestStatus::Unauthorized);
        }

        // We only allow certain zip file formats (resourcepacks, mods, shaders, etc.)
        let Ok(archive) =
            async_zip::tokio::read::fs::ZipFileReader::new(path).await
        else {
            warn!("rejecting request-access since the path is not a zip");
            return Err(RequestStatus::Unauthorized);
        };

        let mut allow = false;
        let is_zip = path.extension() == Some(OsStr::new("zip"));
        for entry in archive.file().entries() {
            let Ok(filename) = entry.filename().as_str() else {
                continue;
            };
            let filename = filename.strip_prefix('/').unwrap_or(filename);
            let is_content_file = match filename {
                "pack.mcmeta" => true,        // Resourcepack/datapack
                "mcmod.info" => true,         // Old forge mod
                "fabric.mod.json" => true,    // Fabric mod
                "META-INF/mods.toml" => true, // New forge mod
                "META-INF/neoforge.mods.toml" => true, // Neoforge mod
                "META-INF/jarjar/metadata.json" => true, // Forge jarjar
                "modrinth.index.json" => true, // Mrpack
                "metaData.json" => path.extension() == Some(OsStr::new("mcpr")), // Replaymod replay
                _ => {
                    let is_shaderpack =
                        filename.starts_with("shaders/") && is_zip;
                    let is_flashback_replay =
                        filename.ends_with(".flashback") && is_zip;
                    is_shaderpack || is_flashback_replay
                }
            };
            if is_content_file {
                allow = true;
                break;
            }
        }

        if !allow {
            warn!(
                "rejecting request-access since the path is not an allowed zip format"
            );
            return Err(RequestStatus::Unauthorized);
        }

        info!(
            path = %path.display(),
            "dropped file passed content validation"
        );
        match sandbox_handle.expose_path(path, PathPermission::ReadOnly) {
            Ok(ExposedPath::Direct) => {
                info!(
                    path = %path.display(),
                    "granted sandbox direct access to dropped file"
                );
                Ok(path.to_path_buf())
            }
            Ok(ExposedPath::Proxied(proxied)) => {
                info!(
                    path = %path.display(),
                    exposed_path = %proxied.display(),
                    "granted sandbox proxied access to dropped file"
                );
                Ok(proxied)
            }
            Err(err) => {
                warn!("failed to expose path: {err:#}");
                Err(RequestStatus::InternalServerError)
            }
        }
    }

    async fn handle_request_open_file_dialog(
        self,
        params: &str,
        child_state: Option<ServiceChildState>,
    ) -> Result<Vec<PathBuf>, RequestStatus> {
        let Some(child_state) = child_state else {
            return Err(RequestStatus::InternalServerError);
        };

        let Some(sandbox_handle) = child_state.handle else {
            return Err(RequestStatus::InternalServerError);
        };

        let mut open_args = OpenFileDialogArgs::default();

        for (key, value) in
            params.split("&").filter_map(|arg| arg.split_once('='))
        {
            let value = value.replace("+", "%20");
            let Ok(value) = urlencoding::decode(&value) else {
                return Err(RequestStatus::BadRequest);
            };

            match key {
                "title" => {
                    open_args.title = Some(value.to_string());
                }
                "accept_label" => {
                    open_args.accept_label = Some(value.to_string());
                }
                "save" => {
                    open_args.save = value
                        .parse::<bool>()
                        .map_err(|_| RequestStatus::BadRequest)?;
                }
                "multiple" => {
                    open_args.multiple = value
                        .parse::<bool>()
                        .map_err(|_| RequestStatus::BadRequest)?;
                }
                "directory" => {
                    open_args.directory = value
                        .parse::<bool>()
                        .map_err(|_| RequestStatus::BadRequest)?;
                }
                "filter" => {
                    let (extension, friendly) =
                        value.split_once(',').unwrap_or((&*value, &*value));
                    open_args.filters.push(OpenFileDialogFilter {
                        user_friendly_name: friendly.to_string(),
                        extension: extension.to_string(),
                    });
                }
                "default_location" => {
                    let path = Path::new(&*value);
                    if sandbox_handle.is_path_risky_or_blocked(path) {
                        warn!(
                            path = %path.display(),
                            "ignoring default location because the path is risky or blocked"
                        );
                    } else {
                        open_args.default_location = Some(path.to_path_buf());
                    }
                }
                _ => {
                    warn!("unrecognized option for open-file-dialog: {key}");
                }
            }
        }

        let permission_for_new_file = if open_args.save {
            PathPermission::ReadWrite
        } else {
            PathPermission::ReadOnly
        };

        let mut paths = match super::desktop::open_file_dialog(open_args).await
        {
            Ok(paths) => paths,
            Err(err) => {
                error!("failed to open file dialog: {err:#}");
                return Err(RequestStatus::InternalServerError);
            }
        };

        for path in &mut paths {
            let desired_permission = {
                let path_copy = path.clone();
                tokio::task::spawn_blocking(move || {
                    crate::path_access::get_user_selected_permission(&path_copy)
                        .unwrap_or(permission_for_new_file)
                })
                .await
                .map_err(|_| RequestStatus::InternalServerError)?
            };

            match sandbox_handle.expose_path(path, desired_permission) {
                Ok(ExposedPath::Direct) => {}
                Ok(ExposedPath::Proxied(proxied)) => {
                    *path = proxied;
                }
                Err(err) => {
                    error!("unable to expose path to sandbox: {err:#}");
                    return Err(RequestStatus::InternalServerError);
                }
            }
        }

        Ok(paths)
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct MinecraftDiscoveryResult {
    #[serde(skip_serializing_if = "skip_if_none")]
    environment: Option<Arc<str>>,
    discovery: MinecraftDiscovery,

    #[serde(flatten)]
    other_values: HashMap<Arc<str>, serde_json::Value>,
}

#[derive(Debug, Serialize, Deserialize)]
struct MinecraftDiscovery {
    #[serde(skip_serializing_if = "skip_if_none")]
    product: Option<Arc<str>>,
    #[serde(flatten)]
    services: HashMap<Arc<str>, MinecraftEndpoints>,
}

#[derive(Debug, Serialize, Deserialize)]
struct MinecraftEndpoints {
    endpoints: HashMap<Arc<str>, MinecraftEndpoint>,

    #[serde(flatten)]
    other_values: HashMap<Arc<str>, serde_json::Value>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MinecraftEndpoint {
    #[serde(skip_serializing_if = "skip_if_none")]
    uri: Option<Arc<str>>,
    #[serde(skip_serializing_if = "skip_if_none")]
    valid_uris: Option<Arc<[Arc<str>]>>,

    #[serde(flatten)]
    other_values: HashMap<Arc<str>, serde_json::Value>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MinecraftJoinRequest {
    access_token: Arc<str>,
    selected_profile: Uuid,
    server_id: Arc<str>,
}

fn skip_if_none<T>(value: &Option<T>) -> bool {
    value.is_none()
}

#[derive(Clone, Copy)]
enum RequestStatus {
    OK,
    BadRequest,
    Unauthorized,
    Forbidden,
    NotFound,
    MethodNotAllowed,
    InternalServerError,
}

async fn write_json_response<T: Serialize>(
    stream: &mut TcpStream,
    t: &T,
) -> serde_json::Result<()> {
    let raw = serde_json::to_string(t)?;
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        raw.len(),
        raw
    );
    write_response(stream, response.as_bytes()).await;
    Ok(())
}

fn is_hop_by_hop_header(lowercase_name: &str) -> bool {
    const HOP_BY_HOP_HEADERS: &[&str] = &[
        "connection",
        "keep-alive",
        "proxy-connection",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailer",
        "transfer-encoding",
        "upgrade",
    ];
    HOP_BY_HOP_HEADERS.contains(&lowercase_name)
}

async fn write_text_response(mut stream: TcpStream, t: &str) {
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        t.len(),
        t
    );
    write_response(&mut stream, response.as_bytes()).await;
}

/// Gives up if the client isn't reading the response.
async fn write_response(stream: &mut TcpStream, response: &[u8]) {
    _ = tokio::time::timeout(WRITE_TIMEOUT, async {
        stream.write_all(response).await?;
        stream.shutdown().await
    })
    .await;
}

impl RequestStatus {
    pub async fn write(self, mut stream: TcpStream) {
        let response = match self {
            RequestStatus::OK => {
                "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            }
            RequestStatus::BadRequest => {
                "HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            }
            RequestStatus::Unauthorized => {
                "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            }
            RequestStatus::Forbidden => {
                "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            }
            RequestStatus::NotFound => {
                "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            }
            RequestStatus::MethodNotAllowed => {
                "HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            }
            RequestStatus::InternalServerError => {
                "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            }
        };
        write_response(&mut stream, response.as_bytes()).await;
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::SandboxRules;

    #[test]
    fn a_game_opens_only_the_links_in_its_rules() {
        let rules = SandboxRules::game();
        let is_allowed = |link: &str| {
            is_link_allowed(&rules.requests, &Url::parse(link).unwrap())
        };
        for link in [
            "https://modrinth.com/mod/sodium",
            "HTTP://example.com",
            "steam://open/keyboard",
            "steam://forceinputappid/480",
            "signalrgb://effect/apply/Rain",
            "file:///home/me/instance/resourcepacks",
        ] {
            assert!(is_allowed(link), "{link}");
        }
        for link in [
            "steam://run/480",
            "steam://user@open/keyboard",
            "signalrgb://effect/install/Rain",
            "file://server/share/program.exe",
            "ms-settings:privacy",
            "javascript:alert(1)",
        ] {
            assert!(!is_allowed(link), "{link}");
        }
        let link = Url::parse("https://modrinth.com").unwrap();
        assert!(!is_link_allowed(&SandboxRules::server().requests, &link));
    }

    struct NoAccounts;

    impl SandboxApiLauncher for NoAccounts {
        fn login(
            &self,
            _uuid: Uuid,
            _token: tokio::sync::oneshot::Sender<Arc<str>>,
        ) {
        }
    }

    pub(crate) fn service() -> SandboxApiService {
        // The launcher does this. Only a build with TLS asks for it.
        _ = rustls::crypto::ring::default_provider().install_default();
        SandboxApiService::new(Arc::new(NoAccounts))
    }

    /// Says which accounts it was asked for, and signs in to none.
    #[derive(Default)]
    struct Asked(Mutex<Vec<Uuid>>);

    impl SandboxApiLauncher for Asked {
        fn login(
            &self,
            uuid: Uuid,
            _token: tokio::sync::oneshot::Sender<Arc<str>>,
        ) {
            self.0.lock().push(uuid);
        }
    }

    #[tokio::test]
    async fn a_token_only_counts_at_the_address_of_its_own_game() {
        _ = rustls::crypto::ring::default_provider().install_default();
        let asked = Arc::new(Asked::default());
        let service = SandboxApiService::new(asked.clone());
        let accounts = [1, 2].map(Uuid::from_u128);
        let [own, other] = accounts.map(|account| {
            service.clone().start(account).unwrap().save().unwrap()
        });
        // Kept, or the service forgets them.
        let children = [&own, &other]
            .map(|saved| service.clone().register(saved.clone()).unwrap());
        let address = children[0].get_address();

        let token = &own.dummy_access_token;
        let account = own.account;
        for (key, login) in [
            (&own.account_key, Some(account)),
            (&other.account_key, None),
        ] {
            let join = format!(
                r#"{{"accessToken":"{token}","selectedProfile":"{account}","serverId":"a"}}"#
            );
            for request in [
                format!(
                    "POST /sandboxauth/{key}/session/session/minecraft/join HTTP/1.1\r\nContent-Length: {}\r\n\r\n{join}",
                    join.len()
                ),
                format!(
                    "GET /sandboxauth/{key}/services/privileges HTTP/1.1\r\nAuthorization: Bearer {token}\r\n\r\n"
                ),
                format!(
                    "GET /sandboxrealms/{key}/worlds HTTP/1.1\r\nCookie: sid=token:{token}:{account}\r\n\r\n"
                ),
            ] {
                let answer = answer(address, &request).await;
                assert!(answer.starts_with("HTTP/1.1 401"), "{answer}");
                let logins = std::mem::take(&mut *asked.0.lock());
                assert_eq!(logins, Vec::from_iter(login), "{request}");
            }
        }
        for path in ["/sandboxauth/services/a", "/sandboxrealms/a/worlds"] {
            let request = format!("GET {path} HTTP/1.1\r\n\r\n");
            let answer = answer(address, &request).await;
            assert!(answer.starts_with("HTTP/1.1 403"), "{answer}");
        }
    }

    async fn answer(address: SocketAddr, request: &str) -> String {
        let mut stream = TcpStream::connect(address).await.unwrap();
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).await.unwrap();
        answer
    }

    /// Which the service only understands from a child it knows, and answers with 400.
    pub(crate) fn request_that_says_nothing(child: &SavedApiChild) -> String {
        format!(
            "POST /sandboxapi/open-uri HTTP/1.1\r\nAuthorization: Bearer {}\r\n\r\n",
            child.secret
        )
    }

    /// Whether the service at `address` knows the child: it does not refuse its request.
    async fn knows(address: SocketAddr, child: &SavedApiChild) -> bool {
        let answer = answer(address, &request_that_says_nothing(child)).await;
        let knows = answer.starts_with("HTTP/1.1 400");
        assert!(knows || answer.starts_with("HTTP/1.1 403"), "{answer}");
        knows
    }

    /// A child of a launcher that has ended since.
    fn child_of_an_earlier_run() -> SavedApiChild {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let _runtime = runtime.enter();
        let child = service().start(Uuid::nil()).unwrap();
        child.set_requests(SandboxRules::game().requests);
        let saved = serde_json::to_string(&child.save().unwrap()).unwrap();
        serde_json::from_str(&saved).unwrap()
    }

    #[test]
    fn another_run_serves_a_child_again() {
        let saved = child_of_an_earlier_run();
        // One thread, so that the server stops when we yield.
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let service = service();
            // Has a port of its own by now
            let other = service.clone().start(Uuid::nil()).unwrap();
            assert!(!knows(other.get_address(), &saved).await);

            let resumed = service.clone().resume(saved.clone()).unwrap();
            assert!(knows(resumed.get_address(), &saved).await);
            assert!(knows(other.get_address(), &other.save().unwrap()).await);

            drop(resumed);
            assert!(!knows(other.get_address(), &saved).await);
            drop(other);
            tokio::task::yield_now().await;
            // Not by taking its port: a program that another test starts has that too for a moment.
            assert_eq!(service.inner.lock().port, None, "nobody needs it");
        });
    }
}
