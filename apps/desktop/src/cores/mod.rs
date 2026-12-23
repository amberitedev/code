//! Paired Cores: a direct connection to each, and this device's session there.
//!
//! The WebView cannot talk to a Core itself. The App reaches each over Connect (see `tunnel` and
//! the `connect` crate): QUIC to the program that holds the certificate the App learned at
//! pairing, with no port forwarded. A window's `core/<id>` socket is a `CoreRpcs` socket over it,
//! opened with this device's session there, and the Core's big files go through
//! `DownloadCoreFile` and `UploadModpackToCore`, so the WebView never holds a session token.
//!
//! A Core on this computer or its network is dialed at its own address. Any other answers only
//! devices the backend introduced, and the account session never leaves the WebView, so the
//! WebView carries the introduction: `ConnectCore` answers with what to introduce, and is called
//! again with where the backend says the Core is.
//!
//! A session comes from a ticket: the WebView gets one from the backend and hands it to
//! `SignInToCore`, which trades it with the Core for a session token and keeps the token in the
//! OS keychain (see `sessions`).

mod sessions;
mod tunnel;

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use connect::{CoreAddress, PeerId, on_own_network};
use rsfx::http_api::{Body, ClientError};
use rsfx::rpc::{CallOptions, Failure, RpcError, RpcServerBuilder};
use rsfx::schema::JsonCodec;
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt as _};

use self::{
    sessions::{Key, Sessions},
    tunnel::{Dialers, Tunnel, Unanswered},
};

rsfx::import!({ CoreRpcs } from "@amberite/contracts/core-rpcs");
rsfx::import!({ CoreFilesApi, CoreSession } from "@amberite/contracts/core");
rsfx::import!({
    AccountChanged, CoreDialer, CoreFile, CoreOffline, CoreRoute, CoreUnanswered,
    NotSignedInToCore, Reached
} from "@amberite/contracts/desktop-cores");
rsfx::import!({ DesktopRpcs } from "@amberite/contracts/desktop");

use core_files_api::{
    DownloadBackupHeaders, DownloadBackupParams, DownloadWorldHeaders,
    DownloadWorldParams, ExportModpackHeaders, ExportModpackParams,
    InstallModpackHeaders, InstallModpackParams,
};
use core_rpcs::{SignIn, SignOut};
use desktop_rpcs::{
    CheckCoreSession, ConnectCore, DownloadCoreFile, DownloadCoreFileError,
    SignInToCore, SignInToCoreError, SignOutOfCore, UploadModpackToCore,
    UploadModpackToCoreError,
};

/// Core's own limit on a device name.
const MAX_DEVICE_NAME: usize = 64;
/// How long a Core on this computer or its network may take to answer before the backend is
/// asked for an introduction.
const LOCAL_ANSWER: Duration = Duration::from_millis(2500);
/// How long an introduced Core may take to answer: both routers have to let the other side in.
const INTRODUCED_ANSWER: Duration = Duration::from_secs(10);

pub struct Cores {
    sessions: Sessions,
    tunnels: Mutex<Vec<Arc<Tunnel>>>,
    dialers: Arc<Dialers>,
}

impl Cores {
    pub fn new() -> Self {
        Self {
            sessions: Sessions::default(),
            tunnels: Mutex::default(),
            dialers: Arc::new(Dialers::new()),
        }
    }

    /// The tunnel to the Core `core` as `key`'s account, made on first use.
    fn tunnel_to(&self, key: Key, core: PeerId) -> Arc<Tunnel> {
        let mut tunnels = self.tunnels.lock().expect("not poisoned");
        if let Some(tunnel) = tunnels
            .iter()
            .find(|tunnel| tunnel.key == key && tunnel.core == core)
        {
            return Arc::clone(tunnel);
        }
        let tunnel =
            Arc::new(Tunnel::new(key, core, Arc::clone(&self.dialers)));
        tunnels.push(Arc::clone(&tunnel));
        tunnel
    }

    /// The account's tunnels to a Core, whichever certificate each was made for.
    fn tunnels_of(&self, key: &Key) -> Vec<Arc<Tunnel>> {
        self.tunnels
            .lock()
            .expect("not poisoned")
            .iter()
            .filter(|tunnel| tunnel.key == *key)
            .cloned()
            .collect()
    }

    /// A tunnel of `key`'s, with its session at the Core.
    async fn signed_in(&self, key: &Key) -> Option<(Arc<Tunnel>, String)> {
        let token = self.sessions.token(key).await?;
        let tunnel = self.tunnels_of(key).into_iter().next()?;
        Some((tunnel, token))
    }

    /// Connect to the Core unless a connection is open: where the backend's introduction says
    /// it is, or with none, at its own address when this computer is on that network. A Core
    /// not reached with no introduction is answered with what to introduce.
    async fn connect(
        &self,
        target: ConnectCore,
    ) -> Result<CoreRoute, Failure<CoreUnanswered>> {
        let core = fingerprint(&target.fingerprint)?;
        let core_id = target.core_id.clone();
        let tunnel = self.tunnel_to(
            Key {
                account: target.account,
                core_id: target.core_id,
            },
            core,
        );
        let mut dialer = None;
        if tunnel.reached().is_none() {
            match target.introduced {
                Some(candidates) => {
                    let candidates: Vec<_> = candidates
                        .iter()
                        .filter_map(|candidate| candidate.parse().ok())
                        .collect();
                    tunnel.dial(&candidates, INTRODUCED_ANSWER).await;
                }
                None => {
                    let own = CoreAddress::parse(&target.address)
                        .ok()
                        .map(CoreAddress::socket)
                        .filter(|address| on_own_network(address.ip()));
                    let answered = match own {
                        Some(address) => {
                            tunnel.dial_here(address, LOCAL_ANSWER).await
                        }
                        None => false,
                    };
                    // A Core that listens on loopback is only ever on this computer, so
                    // there is nobody to be introduced to.
                    let here = own.is_some_and(|own| own.ip().is_loopback());
                    if !answered && !here {
                        dialer = Some(self.dialer(&core_id).await?);
                    }
                }
            }
        }
        Ok(CoreRoute {
            reached: tunnel.reached(),
            dialer,
        })
    }

    /// A `CoreRpcs` socket on a Core, as `path` (`<account>/<core id>`) names it, with this
    /// device's session there, so the WebView never holds it. A session the Core refuses is
    /// forgotten, so the next sign-in check finds none and signs in again.
    pub async fn open_rpc(
        &self,
        path: &str,
    ) -> Result<impl AsyncRead + AsyncWrite + Unpin + Send + use<>, String>
    {
        let Some((account, core_id)) = path.split_once('/') else {
            return Err(format!("not a Core socket: {path}"));
        };
        let key = Key {
            account: account.into(),
            core_id: core_id.into(),
        };
        let Some((tunnel, token)) = self.signed_in(&key).await else {
            return Err("Sign in to this Core first.".into());
        };
        match tunnel.rpc(Some(&token)).await {
            Ok(Some(socket)) => Ok(socket),
            Ok(None) => {
                self.sessions.forget(&key).await;
                Err("This session ended. Sign in again.".into())
            }
            Err(Unanswered::Offline) => {
                Err("This Core is not connected right now.".into())
            }
            Err(Unanswered::Lost(problem)) => Err(problem),
        }
    }

    /// Trades a ticket for a session and keeps it for the account that asked.
    async fn sign_in(
        &self,
        request: SignInToCore,
    ) -> Result<CoreSession, Failure<SignInToCoreError>> {
        let core = fingerprint(&request.fingerprint)?;
        let key = Key {
            account: request.account.clone(),
            core_id: request.core_id.clone(),
        };
        let tunnel = self.tunnel_to(key.clone(), core);
        let client = tunnel
            .client(None)
            .await
            .map_err(|unanswered| reach(&key.core_id, unanswered))?;
        let signed = client
            .call(SignIn {
                ticket: request.ticket,
                device_name: device_name(),
            })
            .await
            .map_err(|error| match error {
                RpcError::Failure(refused) => Failure::Fail(relay(refused)),
                other => Failure::Fail(unanswered(&key.core_id, other).into()),
            })?;
        // The ticket was fetched for whoever was signed in then. A session for anyone but the
        // account that asked, as after an account switch mid sign-in, is ended and never kept.
        if signed.session.user.id != request.account {
            end_session(&tunnel, &signed.token).await;
            return Err(Failure::Fail(AccountChanged {}.into()));
        }
        self.sessions.store(&key, signed.token).await;
        Ok(signed.session)
    }

    /// Ends the session there through the first of the account's tunnels to the Core that
    /// answers, and forgets it either way.
    async fn sign_out(&self, key: Key) {
        if let Some(token) = self.sessions.token(&key).await {
            for tunnel in self.tunnels_of(&key) {
                if end_session(&tunnel, &token).await {
                    break;
                }
            }
        }
        self.sessions.forget(&key).await;
    }

    async fn download(
        &self,
        request: DownloadCoreFile,
    ) -> Result<(), Failure<DownloadCoreFileError>> {
        let key = Key {
            account: request.account,
            core_id: request.core_id,
        };
        let result = self.download_as(&key, request.file, request.path).await;
        self.forget_ended(&key, result).await
    }

    async fn download_as(
        &self,
        key: &Key,
        file: CoreFile,
        path: String,
    ) -> Result<(), Failure<DownloadCoreFileError>> {
        let core_id = key.core_id.clone();
        let (tunnel, token) = self.signed_in(key).await.ok_or_else(|| {
            Failure::Fail(
                NotSignedInToCore {
                    core_id: core_id.clone(),
                }
                .into(),
            )
        })?;
        let files = tunnel.files();
        let authorization = Some(format!("Bearer {token}"));
        let mut body = match file {
            CoreFile::Backup {
                server_id,
                backup_id,
            } => files
                .download_backup(
                    DownloadBackupParams {
                        server_id,
                        backup_id,
                    },
                    DownloadBackupHeaders {
                        authorization,
                        range: None,
                    },
                )
                .await
                .map(|file| file.body)
                .map_err(|error| refused(&core_id, error))?,
            CoreFile::World { server_id } => files
                .download_world(
                    DownloadWorldParams { server_id },
                    DownloadWorldHeaders { authorization },
                )
                .await
                .map(|file| file.body)
                .map_err(|error| refused(&core_id, error))?,
            CoreFile::Modpack { server_id } => files
                .export_modpack(
                    ExportModpackParams { server_id },
                    ExportModpackHeaders { authorization },
                )
                .await
                .map(|file| file.body)
                .map_err(|error| refused(&core_id, error))?,
        };
        let lost = |problem: String| {
            Failure::Fail(
                CoreUnanswered {
                    core_id: core_id.clone(),
                    detail: problem,
                }
                .into(),
            )
        };
        let broken = |error: std::io::Error| Failure::die(format!("{error:#}"));
        // Beside the file it becomes, so a download that breaks off never replaces it. Dropped,
        // it deletes itself.
        let partial = tempfile::TempPath::try_from_path(format!("{path}.part"))
            .map_err(broken)?;
        let mut file =
            tokio::fs::File::create(&partial).await.map_err(broken)?;
        while let Some(chunk) = body.chunk().await {
            let chunk = chunk.map_err(|error| lost(error.to_string()))?;
            file.write_all(&chunk).await.map_err(broken)?;
        }
        file.flush().await.map_err(broken)?;
        drop(file);
        partial.persist(&path).map_err(|error| broken(error.error))
    }

    async fn upload(
        &self,
        request: UploadModpackToCore,
    ) -> Result<(), Failure<UploadModpackToCoreError>> {
        let key = Key {
            account: request.account.clone(),
            core_id: request.core_id.clone(),
        };
        let result = self.upload_as(&key, request).await;
        self.forget_ended(&key, result).await
    }

    async fn upload_as(
        &self,
        key: &Key,
        request: UploadModpackToCore,
    ) -> Result<(), Failure<UploadModpackToCoreError>> {
        let core_id = request.core_id;
        let (tunnel, token) = self.signed_in(key).await.ok_or_else(|| {
            Failure::Fail(
                NotSignedInToCore {
                    core_id: core_id.clone(),
                }
                .into(),
            )
        })?;
        let file = tokio::fs::File::open(&request.path)
            .await
            .map_err(|error| Failure::die(format!("{error:#}")))?;
        let pack = Body::stream(tokio_util::io::ReaderStream::new(file));
        tunnel
            .files()
            .install_modpack(
                InstallModpackParams {
                    server_id: request.server_id,
                },
                InstallModpackHeaders {
                    authorization: Some(format!("Bearer {token}")),
                },
                pack,
            )
            .await
            .map_err(|error| refused(&core_id, error))
    }

    /// `result`, after forgetting `key`'s session if the Core said it ended, so the next sign-in
    /// check finds none and signs in again.
    async fn forget_ended<T, E: JsonCodec>(
        &self,
        key: &Key,
        result: Result<T, Failure<E>>,
    ) -> Result<T, Failure<E>> {
        if let Err(Failure::Fail(error)) = &result
            && error.to_json()["_tag"] == "SessionEnded"
        {
            self.sessions.forget(key).await;
        }
        result
    }

    /// This device as the backend introduces it to a Core on another network.
    async fn dialer(
        &self,
        core_id: &str,
    ) -> Result<CoreDialer, Failure<CoreUnanswered>> {
        let endpoint = self.dialers.toward(false).await.map_err(|error| {
            Failure::Fail(CoreUnanswered {
                core_id: core_id.into(),
                detail: format!(
                    "this computer could not open a connection: {error}"
                ),
            })
        })?;
        Ok(CoreDialer {
            id: endpoint.id().to_string(),
            candidates: endpoint
                .candidates(&[])
                .await
                .iter()
                .map(ToString::to_string)
                .collect(),
        })
    }
}

/// `DesktopCoreRpcs`, beside the rest of `DesktopRpcs`.
pub fn handlers(
    builder: RpcServerBuilder<DesktopRpcs>,
    cores: Arc<Cores>,
) -> RpcServerBuilder<DesktopRpcs> {
    let with = move || Arc::clone(&cores);
    builder
        .handle({
            let cores = with();
            move |request: ConnectCore, _| {
                let cores = Arc::clone(&cores);
                async move { cores.connect(request).await }
            }
        })
        .handle({
            let cores = with();
            move |request: SignInToCore, _| {
                let cores = Arc::clone(&cores);
                async move { cores.sign_in(request).await }
            }
        })
        .handle({
            let cores = with();
            move |SignOutOfCore { core_id, account }, _| {
                let cores = Arc::clone(&cores);
                async move {
                    cores.sign_out(Key { account, core_id }).await;
                    Ok(())
                }
            }
        })
        .handle({
            let cores = with();
            move |CheckCoreSession { core_id, account }, _| {
                let cores = Arc::clone(&cores);
                async move {
                    let key = Key { account, core_id };
                    Ok(cores.sessions.token(&key).await.is_some())
                }
            }
        })
        .handle({
            let cores = with();
            move |request: DownloadCoreFile, _| {
                let cores = Arc::clone(&cores);
                async move { cores.download(request).await }
            }
        })
        .handle({
            let cores = with();
            move |request: UploadModpackToCore, _| {
                let cores = Arc::clone(&cores);
                async move { cores.upload(request).await }
            }
        })
}

/// A certificate's SHA-256 as the WebView sent it. Only a bug sends another.
fn fingerprint<E>(fingerprint: &str) -> Result<PeerId, Failure<E>> {
    fingerprint.parse().map_err(|problem| {
        Failure::die(format!("not a Core fingerprint: {problem}"))
    })
}

/// One of a Core's own errors, as the desktop call that relayed it declares it: the call's union
/// holds every tag the Core's can be.
fn relay<From: JsonCodec, To: JsonCodec>(error: From) -> To {
    To::from_json(error.to_json())
        .expect("the desktop call declares every error the Core's call can")
}

/// A Core that was not reached, or did not answer.
fn reach<
    E: std::convert::From<CoreOffline> + std::convert::From<CoreUnanswered>,
>(
    core_id: &str,
    unanswered: Unanswered,
) -> Failure<E> {
    Failure::Fail(match unanswered {
        Unanswered::Offline => CoreOffline {
            core_id: core_id.into(),
        }
        .into(),
        Unanswered::Lost(detail) => CoreUnanswered {
            core_id: core_id.into(),
            detail,
        }
        .into(),
    })
}

fn unanswered<E: std::fmt::Debug>(
    core_id: &str,
    error: RpcError<E>,
) -> CoreUnanswered {
    let detail = match error {
        RpcError::Defect(defect) => defect.to_string(),
        other => format!("{other:?}"),
    };
    CoreUnanswered {
        core_id: core_id.into(),
        detail,
    }
}

/// A file call's failure, as the desktop call declares it.
fn refused<From, To>(core_id: &str, error: ClientError<From>) -> Failure<To>
where
    From: JsonCodec + std::fmt::Debug,
    To: JsonCodec + std::convert::From<CoreUnanswered>,
{
    match error {
        ClientError::Failure(refused) => Failure::Fail(relay(refused)),
        ClientError::Transport(problem) => Failure::Fail(
            CoreUnanswered {
                core_id: core_id.into(),
                detail: problem.to_string(),
            }
            .into(),
        ),
        other => Failure::die(other.to_string()),
    }
}

/// End the session `token` on the Core. False when the Core did not answer.
async fn end_session(tunnel: &Tunnel, token: &str) -> bool {
    let Ok(client) = tunnel.client(None).await else {
        return false;
    };
    let options = CallOptions::default()
        .header("authorization", format!("Bearer {token}"));
    match client.call_with(SignOut, options).await {
        Ok(()) | Err(RpcError::Failure(_)) => true,
        Err(problem) => {
            tracing::debug!(?problem, "could not end a Core session there");
            false
        }
    }
}

/// This computer's name, as Core lists the session.
fn device_name() -> String {
    let name = whoami::hostname().unwrap_or_default();
    let name = name.trim();
    if name.is_empty() {
        "Amberite App".into()
    } else {
        name.chars().take(MAX_DEVICE_NAME).collect()
    }
}

#[cfg(test)]
mod tests;
