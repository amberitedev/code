//! Serves `AccountRpcs`: the Amberite accounts the App keeps sessions for, and the Minecraft
//! accounts it plays as. Both lists are `sql.reactive` reads on [`super::keys`].

use std::{net::SocketAddr, sync::Arc, time::Duration};

use futures::{Stream, StreamExt as _, stream};
use rsfx::rpc::{Failure, RpcServerBuilder};
use tauri::{Manager, UserAttentionType, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;
use tokio::time::Instant;
use url::Url;

use crate::{
    accounts::{
        minecraft_auth, mr_auth,
        oauth_utils::{
            auth_code_reply::{AuthReplySession, cancel_pending_auth},
            auth_seal::AuthSeal,
        },
        state::ModrinthCredentials,
    },
    desktop::AppSlot,
    engine_handle::EngineHandle,
    presence::Presence,
    state::Desktop,
};

rsfx::import!({
    AccountNotFound,
    AccountRpcs,
    Accounts,
    MinecraftAccount,
    MinecraftSignInFailed,
    MinecraftSignInFailure,
    MinecraftUnreachable,
    SignInCanceled,
    SignInFailed,
    SignInFailure,
    SignInFlow,
    SignedIn,
} from "@amberite/contracts/accounts");

use account_rpcs::{
    CancelSignIn, CheckMinecraftReachable, RemoveAccount,
    RemoveMinecraftAccount, SetActiveMinecraftAccount, SignIn, SignInError,
    SignInToMinecraft, SignInToMinecraftError, SignOut, SwitchAccount,
    WatchAccounts, WatchMinecraftAccounts,
};

const LAUNCHER_AUTH_PROTOCOL: &str = "2";
/// Where Microsoft sends the sign-in window once the person has signed in.
const MICROSOFT_REDIRECT: &str = "https://login.live.com/oauth20_desktop.srf";
const MICROSOFT_SIGN_IN_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// What the handlers reach: the engine once it starts, the friends socket a sign-in reconnects,
/// and the Tauri app that opens the sign-in windows.
#[derive(Clone)]
pub struct AccountsHost {
    pub engine: EngineHandle,
    pub presence: Arc<Presence>,
    pub app: AppSlot,
}

impl AccountsHost {
    async fn ready(&self) -> Result<Desktop, Failure<rsfx::Never>> {
        self.engine
            .ready()
            .await
            .map_err(|error| Failure::die(error.description))
    }
}

/// Every handler of `AccountRpcs`.
pub fn handlers(
    builder: RpcServerBuilder<AccountRpcs>,
    host: AccountsHost,
) -> RpcServerBuilder<AccountRpcs> {
    builder
        .handle_stream({
            let host = host.clone();
            move |_: WatchAccounts, _| {
                watch(host.clone(), |desktop| {
                    let reader = desktop.clone();
                    desktop.pool().reactive(
                        [super::keys::ACCOUNTS],
                        move || {
                            let desktop = reader.clone();
                            async move { accounts(&desktop).await }
                        },
                    )
                })
            }
        })
        .handle({
            let host = host.clone();
            move |SignIn { flow, add_account }, _| {
                let host = host.clone();
                async move {
                    let desktop = host.ready().await.map_err(never)?;
                    sign_in(&desktop, &host, flow, add_account).await
                }
            }
        })
        .handle(|_: CancelSignIn, _| {
            cancel_pending_auth();
            async { Ok(()) }
        })
        .handle({
            let host = host.clone();
            move |_: SignOut, _| {
                let host = host.clone();
                async move {
                    let desktop = host.ready().await?;
                    mr_auth::logout(&desktop, &host.presence).await.map_err(die)
                }
            }
        })
        .handle({
            let host = host.clone();
            move |SwitchAccount { user_id }, _| {
                let host = host.clone();
                async move {
                    let desktop = host.ready().await.map_err(never)?;
                    let saved = ModrinthCredentials::get_all(
                        desktop.db(),
                        &desktop.sessions,
                    )
                    .await
                    .map_err(die_as)?;
                    if !saved.iter().any(|account| account.user_id == user_id) {
                        return Err(AccountNotFound { id: user_id }.into());
                    }
                    mr_auth::set_active(&desktop, &host.presence, &user_id)
                        .await
                        .map_err(die_as)
                }
            }
        })
        .handle({
            let host = host.clone();
            move |RemoveAccount { user_id }, _| {
                let host = host.clone();
                async move {
                    let desktop = host.ready().await?;
                    mr_auth::remove_user(&desktop, &host.presence, &user_id)
                        .await
                        .map_err(die)
                }
            }
        })
        .handle_stream({
            let host = host.clone();
            move |_: WatchMinecraftAccounts, _| {
                watch(host.clone(), |desktop| {
                    let reader = desktop.clone();
                    desktop.pool().reactive(
                        [super::keys::MINECRAFT],
                        move || {
                            let desktop = reader.clone();
                            async move { minecraft_accounts(&desktop).await }
                        },
                    )
                })
            }
        })
        .handle({
            let host = host.clone();
            move |_: SignInToMinecraft, _| {
                let host = host.clone();
                async move {
                    let desktop = host.ready().await.map_err(never)?;
                    sign_in_to_minecraft(&desktop, &host.app).await
                }
            }
        })
        .handle({
            let host = host.clone();
            move |SetActiveMinecraftAccount { id }, _| {
                let host = host.clone();
                async move {
                    let desktop = host.ready().await.map_err(never)?;
                    if !minecraft_auth::users(&desktop)
                        .await
                        .map_err(die_as)?
                        .iter()
                        .any(|account| account.profile.id == id)
                    {
                        return Err(
                            AccountNotFound { id: id.to_string() }.into()
                        );
                    }
                    minecraft_auth::set_default_user(&desktop, id)
                        .await
                        .map_err(die_as)
                }
            }
        })
        .handle({
            move |RemoveMinecraftAccount { id }, _| {
                let host = host.clone();
                async move {
                    let desktop = host.ready().await?;
                    minecraft_auth::remove_user(&desktop, id).await.map_err(die)
                }
            }
        })
        .handle(|_: CheckMinecraftReachable, _| async {
            minecraft_auth::check_reachable().await.map_err(|error| {
                MinecraftUnreachable {
                    detail: format!("{error:#}"),
                }
                .into()
            })
        })
}

/// A watch that waits for the engine, then follows `list`. An error ends it.
fn watch<T, S>(
    host: AccountsHost,
    list: impl Fn(&Desktop) -> S + Send + 'static,
) -> impl Stream<Item = Result<T, Failure<rsfx::Never>>> + Send + 'static
where
    T: Send + 'static,
    S: Stream<Item = engine::Result<T>> + Send + 'static,
{
    stream::once(async move { host.ready().await }).flat_map(move |desktop| {
        match desktop {
            Ok(desktop) => {
                list(&desktop).map(|item| item.map_err(die)).left_stream()
            }
            Err(failure) => stream::once(async { Err(failure) }).right_stream(),
        }
    })
}

async fn accounts(desktop: &Desktop) -> engine::Result<Accounts> {
    let saved =
        ModrinthCredentials::get_all(desktop.db(), &desktop.sessions).await?;
    let signed_in =
        saved
            .iter()
            .find(|account| account.active)
            .map(|account| SignedIn {
                user_id: account.user_id.clone(),
                token: account.session.clone(),
            });
    Ok(Accounts {
        signed_in,
        saved: saved.into_iter().map(|account| account.user_id).collect(),
    })
}

async fn minecraft_accounts(
    desktop: &Desktop,
) -> engine::Result<Vec<MinecraftAccount>> {
    Ok(minecraft_auth::users(desktop)
        .await?
        .into_iter()
        .map(minecraft_account)
        .collect())
}

fn minecraft_account(
    summary: minecraft_auth::MinecraftAccountSummary,
) -> MinecraftAccount {
    MinecraftAccount {
        id: summary.profile.id,
        name: summary.profile.name,
        active: summary.active,
    }
}

/// The browser hands the session back to a loopback listener, or through a `modrinth://auth` deep
/// link that `crate::desktop::opening` delivers.
async fn sign_in(
    desktop: &Desktop,
    host: &AccountsHost,
    flow: SignInFlow,
    add_account: bool,
) -> Result<(), Failure<SignInError>> {
    use SignInFailure::{BadReply, Browser, Unknown, Unreachable};
    let seal = AuthSeal::generate();
    let mut reply = AuthReplySession::start(seal.nonce().to_string());
    let socket = reply.socket_addr().await.map_err(failed(Unknown))?;
    let begin = mr_auth::authenticate_begin_flow(
        desktop,
        matches!(flow, SignInFlow::SignUp),
    )
    .await
    .map_err(failed(Unreachable))?;
    let url = auth_request_url(
        &begin,
        &socket,
        &seal.public_key().map_err(failed(Unknown))?,
        seal.nonce(),
        add_account,
    )
    .map_err(failed(Unknown))?;

    let app = host.app.wait().await;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| failed(Browser)(error.into()))?;

    let Some(sealed) = reply.wait().await.map_err(failed(Unknown))? else {
        return Err(SignInError::from(SignInCanceled {}).into());
    };
    let session = seal.open(&sealed).map_err(failed(BadReply))?;
    mr_auth::authenticate_finish_flow(desktop, &host.presence, &session)
        .await
        .map_err(failed(Unreachable))?;

    if crate::dev::may_take_focus()
        && let Some(window) = app.get_window("main")
    {
        window.set_focus().ok();
    }
    Ok(())
}

async fn sign_in_to_minecraft(
    desktop: &Desktop,
    app: &AppSlot,
) -> Result<MinecraftAccount, Failure<SignInToMinecraftError>> {
    let flow = minecraft_auth::begin_login(desktop)
        .await
        .map_err(sign_in_failed)?;
    let app = app.wait().await;
    if let Some(window) = app.get_webview_window("signin") {
        window
            .close()
            .map_err(|error| window_failed(error.to_string()))?;
    }
    let url: Url = flow
        .auth_request_uri
        .parse()
        .map_err(|error: url::ParseError| sign_in_failed(error.into()))?;
    let window =
        WebviewWindowBuilder::new(app, "signin", WebviewUrl::External(url))
            .title("Sign into Minecraft")
            .always_on_top(true)
            .min_inner_size(500.0, 500.0)
            .inner_size(1000.0, 700.0)
            .focused(true)
            .center()
            .build()
            .map_err(|error| window_failed(error.to_string()))?;
    window
        .request_user_attention(Some(UserAttentionType::Critical))
        .ok();

    let code =
        microsoft_code(|| window.title().ok().and_then(|_| window.url().ok()))
            .await;
    window.close().ok();
    let Some(code) = code else {
        return Err(SignInToMinecraftError::from(SignInCanceled {}).into());
    };
    let credentials = minecraft_auth::finish_login(desktop, &code, flow)
        .await
        .map_err(sign_in_failed)?;
    Ok(minecraft_account(credentials.account_summary().await))
}

/// Polls the sign-in window, which `address` reads as `None` once it is closed, until Microsoft
/// sends it back with a code. The window staying open too long cancels the sign-in too.
async fn microsoft_code(address: impl Fn() -> Option<Url>) -> Option<String> {
    let deadline = Instant::now() + MICROSOFT_SIGN_IN_TIMEOUT;
    while Instant::now() < deadline {
        let url = address()?;
        if url.as_str().starts_with(MICROSOFT_REDIRECT)
            && let Some((_, code)) =
                url.query_pairs().find(|(key, _)| key == "code")
        {
            return Some(code.into_owned());
        }
        rsfx::clock::sleep(Duration::from_millis(50)).await;
    }
    None
}

fn window_failed(detail: String) -> Failure<SignInToMinecraftError> {
    tracing::warn!("The Minecraft sign-in window failed: {detail}");
    SignInToMinecraftError::from(MinecraftSignInFailed {
        reason: MinecraftSignInFailure::WindowFailed,
        detail,
    })
    .into()
}

/// A Minecraft sign-in failure, as the UI words it.
fn sign_in_failed(error: engine::Error) -> Failure<SignInToMinecraftError> {
    tracing::warn!("{error:?}");
    let reason = match super::error_code(&error) {
        "minecraft_auth_token_expired" => MinecraftSignInFailure::TokenExpired,
        "minecraft_auth_clock_out_of_sync" => {
            MinecraftSignInFailure::ClockOutOfSync
        }
        "minecraft_auth_rate_limited" => MinecraftSignInFailure::RateLimited,
        "minecraft_auth_service_unavailable" => {
            MinecraftSignInFailure::ServiceUnavailable
        }
        "minecraft_auth_connection_refused" => {
            MinecraftSignInFailure::ConnectionRefused
        }
        "minecraft_auth_network" | "network_error" => {
            MinecraftSignInFailure::Network
        }
        "minecraft_auth_age_verification" => {
            MinecraftSignInFailure::AgeVerification
        }
        "minecraft_auth_banned" => MinecraftSignInFailure::Banned,
        "minecraft_auth_restricted" => MinecraftSignInFailure::Restricted,
        "minecraft_auth_no_xbox_profile" => {
            MinecraftSignInFailure::NoXboxProfile
        }
        "minecraft_auth_terms_not_accepted" => {
            MinecraftSignInFailure::TermsNotAccepted
        }
        "minecraft_auth_region_unavailable" => {
            MinecraftSignInFailure::RegionUnavailable
        }
        "minecraft_auth_adult_verification" => {
            MinecraftSignInFailure::AdultVerification
        }
        "minecraft_auth_underage" => MinecraftSignInFailure::Underage,
        "minecraft_auth_xsts_rejected" => MinecraftSignInFailure::XstsRejected,
        "no_minecraft_profile" => MinecraftSignInFailure::NoMinecraftProfile,
        _ => MinecraftSignInFailure::Unknown,
    };
    SignInToMinecraftError::from(MinecraftSignInFailed {
        reason,
        detail: format!("{error:#}"),
    })
    .into()
}

fn auth_request_url(
    begin_url: &str,
    socket: &SocketAddr,
    public_key: &str,
    nonce: &str,
    add_account: bool,
) -> engine::Result<String> {
    let mut url = Url::parse(begin_url)?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("launcher", "true");
        query.append_pair("protocol", LAUNCHER_AUTH_PROTOCOL);
        query.append_pair("key", public_key);
        query.append_pair("nonce", nonce);
        query.append_pair("ipver", if socket.is_ipv4() { "4" } else { "6" });
        query.append_pair("port", &socket.port().to_string());
        if add_account {
            query.append_pair("add_account", "true");
        }
    }
    Ok(url.into())
}

/// A Modrinth sign-in failure of `reason`, keeping the error for a support request.
fn failed(
    reason: SignInFailure,
) -> impl FnOnce(engine::Error) -> Failure<SignInError> {
    move |error| {
        tracing::warn!("Modrinth sign-in failed: {error:#}");
        SignInError::from(SignInFailed {
            reason,
            detail: format!("{error:#}"),
        })
        .into()
    }
}

/// Reading or writing app.db failed: a bug, not an answer.
fn die(error: engine::Error) -> Failure<rsfx::Never> {
    Failure::die(format!("{error:#}"))
}

fn die_as<E>(error: engine::Error) -> Failure<E> {
    Failure::die(format!("{error:#}"))
}

fn never<E>(failure: Failure<rsfx::Never>) -> Failure<E> {
    match failure {
        Failure::Die(defect) => Failure::Die(defect),
        Failure::Fail(never) => match never {},
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn closing_the_microsoft_window_cancels_and_its_redirect_gives_the_code()
     {
        assert_eq!(microsoft_code(|| None).await, None);

        let redirect = Url::parse(
            "https://login.live.com/oauth20_desktop.srf?code=M.code&lc=1033",
        )
        .unwrap();
        let code = microsoft_code(|| Some(redirect.clone())).await;
        assert_eq!(code.as_deref(), Some("M.code"));
    }

    #[tokio::test]
    async fn cancelling_a_sign_in_ends_the_wait_with_nothing() {
        let seal = AuthSeal::generate();
        let mut reply = AuthReplySession::start(seal.nonce().to_string());
        reply.socket_addr().await.unwrap();
        let waiting = tokio::spawn(async move { reply.wait().await });

        cancel_pending_auth();

        assert!(waiting.await.unwrap().unwrap().is_none());
    }
}
