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

mod nearby;
mod sessions;
mod tunnel;

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};

use connect::{
    Answer, Connection, Connections, Dialer, Identity, Keep, PeerId,
    ip::is_private,
};
use engine::CORE_PROTOCOL;
use rsfx::Scope;
use rsfx::http_api::{Body, ClientError};
use rsfx::rpc::{CallOptions, Failure, RpcError, RpcServerBuilder};
use rsfx::schema::JsonCodec;
use shared::CoreAddress;
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt as _};

use self::{
    nearby::Nearby,
    sessions::{Key, Sessions},
    tunnel::{Tunnel, Unanswered},
};

rsfx::import!({ CoreRpcs } from "@amberite/contracts/core-rpcs");
rsfx::import!({ CoreFilesApi, CoreSession } from "@amberite/contracts/core");
rsfx::import!({
    AccountChanged, CoreDialer, CoreFile, CoreOffline, CoreRoute, CoreUnanswered,
    NotSignedInToCore, Reached
} from "@amberite/contracts/desktop-cores");

use crate::DesktopRpcs;
use crate::desktop_rpcs::{
    CheckCoreSession, ConnectCore, DownloadCoreFile, DownloadCoreFileError,
    SignInToCore, SignInToCoreError, SignOutOfCore, UploadModpackToCore,
    UploadModpackToCoreError,
};
use core_files_api::{
    DownloadBackupHeaders, DownloadBackupParams, DownloadWorldHeaders,
    DownloadWorldParams, ExportModpackHeaders, ExportModpackParams,
    InstallModpackHeaders, InstallModpackParams,
};
use core_rpcs::{SignIn, SignOut};

/// Core's own limit on a device name.
const MAX_DEVICE_NAME: usize = 64;
/// How long an introduced Core may take to answer: both routers have to let the other side in.
const INTRODUCED_ANSWER: Duration = Duration::from_secs(10);

/// A page keeps its socket for a while after its last use too, so this idle time starts after that
/// one. An open call or stream counts as use, however quiet.
const KEEP: Keep = Keep {
    idle: Duration::from_secs(5 * 60),
    rest: Duration::from_secs(5),
};

pub struct Cores {
    sessions: Sessions,
    /// The certificate each of an account's Cores was last named with.
    known: Mutex<HashMap<Key, PeerId>>,
    dialer: Arc<Dialer>,
    nearby: Nearby,
    connections: Arc<Connections<Nearby>>,
}

impl Cores {
    pub fn new() -> Self {
        // Made new on every start: a Core knows a device by its session, not by this.
        let identity = Identity::generate(CORE_PROTOCOL.server_name)
            .expect("a certificate can always be made");
        let dialer = Arc::new(Dialer::new(identity, CORE_PROTOCOL));
        let nearby = Nearby::default();
        Self {
            sessions: Sessions::default(),
            known: Mutex::default(),
            // Nothing closes this scope: the connections last as long as the App.
            connections: Arc::new(Connections::make(
                &Scope::new(),
                Arc::clone(&dialer),
                nearby.clone(),
                KEEP,
            )),
            dialer,
            nearby,
        }
    }

    /// `core` is what `key`'s account knows that Core as from now on.
    fn know(&self, key: Key, core: PeerId) {
        self.known.lock().expect("not poisoned").insert(key, core);
    }

    fn tunnel(&self, core: PeerId) -> Tunnel {
        Tunnel {
            core,
            connections: Arc::clone(&self.connections),
        }
    }

    /// The way to a Core of `key`'s account, once something named its certificate.
    fn tunnel_of(&self, key: &Key) -> Option<Tunnel> {
        let core = *self.known.lock().expect("not poisoned").get(key)?;
        Some(self.tunnel(core))
    }

    /// The way to `key`'s Core, with its session there.
    async fn signed_in(&self, key: &Key) -> Option<(Tunnel, String)> {
        let token = self.sessions.token(key).await?;
        Some((self.tunnel_of(key)?, token))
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
        self.know(
            Key {
                account: target.account,
                core_id: target.core_id,
            },
            core,
        );
        let own = CoreAddress::parse(&target.address)
            .ok()
            .map(CoreAddress::socket);
        self.nearby.found(core, own);
        // A Core that listens on loopback is only ever on this computer, so there is nobody to
        // be introduced to.
        let here = own.is_some_and(|own| own.ip().is_loopback());
        let introduce = target.introduced.is_none() && !here;
        let connection = match target.introduced {
            Some(candidates) => {
                let candidates = candidates
                    .iter()
                    .filter_map(|candidate| candidate.parse().ok())
                    .collect();
                let answer = Answer {
                    candidates,
                    within: INTRODUCED_ANSWER,
                };
                self.connections.dial(core, answer).await
            }
            None => self.connections.get(core).await,
        }
        .inspect_err(|problem| {
            tracing::debug!(%core, %problem, "could not connect to a Core");
        })
        .ok();
        if let Some(connection) = &connection {
            self.nearby.reached(core, connection.remote());
        }
        let dialer = if connection.is_none() && introduce {
            Some(self.dialer(&core_id).await?)
        } else {
            None
        };
        Ok(CoreRoute {
            reached: connection.as_deref().map(reached),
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
        self.know(key.clone(), core);
        let tunnel = self.tunnel(core);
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

    /// Ends the session there if the Core answers, and forgets it either way.
    async fn sign_out(&self, key: Key) {
        if let Some((tunnel, token)) = self.signed_in(&key).await {
            end_session(&tunnel, &token).await;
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

    #[expect(
        clippy::disallowed_methods,
        reason = "it gets its name only once it is whole"
    )]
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
        engine::util::io::finish(&mut file).await.map_err(broken)?;
        drop(file);
        engine::util::io::place(partial, path.as_ref())
            .await
            .map_err(|error| Failure::die(format!("{error:#}")))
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
        let offer = self.dialer.offer().await.map_err(|error| {
            Failure::Fail(CoreUnanswered {
                core_id: core_id.into(),
                detail: format!(
                    "this computer could not open a connection: {error}"
                ),
            })
        })?;
        Ok(CoreDialer {
            id: offer.id.to_string(),
            candidates: offer
                .candidates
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

fn reached(connection: &Connection) -> Reached {
    if is_private(connection.remote().ip()) {
        Reached::Local
    } else {
        Reached::Internet
    }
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
        problem @ ClientError::Transport(_) => Failure::Fail(
            CoreUnanswered {
                core_id: core_id.into(),
                detail: problem.to_string(),
            }
            .into(),
        ),
        other => Failure::die(other.to_string()),
    }
}

/// End the session `token` on the Core, if it answers.
async fn end_session(tunnel: &Tunnel, token: &str) {
    let Ok(client) = tunnel.client(None).await else {
        return;
    };
    let options = CallOptions::default()
        .header("authorization", format!("Bearer {token}"));
    match client.call_with(SignOut, options).await {
        Ok(()) | Err(RpcError::Failure(_)) => {}
        Err(problem) => {
            tracing::debug!(?problem, "could not end a Core session there");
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
