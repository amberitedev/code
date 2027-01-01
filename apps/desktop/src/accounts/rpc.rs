//! Serves `AccountRpcs`: the Amberite accounts the App keeps sessions for, and the Minecraft
//! accounts it plays as. Both lists are `sql.reactive` reads on [`super::keys`].

use std::{sync::Arc, time::Duration};

use futures::{Stream, StreamExt as _, stream};
use rsfx::rpc::{Failure, RpcServerBuilder};
use sharing::backend::BackendCallError;
use tauri::{
    Manager, UserAttentionType, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tokio::time::Instant;
use url::Url;

use crate::{
    accounts::{
        amberite::{self, LinkError},
        minecraft_auth, mr_auth,
        state::{Credentials, MicrosoftPrompt, ModrinthCredentials},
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
    MinecraftAccountTaken,
    MinecraftSignInFailed,
    MinecraftSignInFailure,
    MinecraftUnreachable,
    SignInCanceled,
    SignInFailed,
    SignInFailure,
    SignedIn,
    TooManyMinecraftAccounts,
} from "@amberite/contracts/accounts");
rsfx::import!({ BackendError } from "@amberite/contracts/backend");

use account_rpcs::{
    CheckMinecraftReachable, LinkMinecraftAccount, RemoveAccount,
    RemoveMinecraftAccount, SetActiveMinecraftAccount, SignIn,
    SignInToMinecraft, SignOut, SwitchAccount, WatchAccounts,
    WatchMinecraftAccounts,
};

/// Where Microsoft sends the sign-in window once the person has signed in.
const MICROSOFT_REDIRECT: &str = "https://login.live.com/oauth20_desktop.srf";
const MICROSOFT_SIGN_IN_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// What the handlers reach: the engine once it starts, the main socket a sign-in reconnects,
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
            move |SignIn { minecraft_id }, _| {
                let host = host.clone();
                async move {
                    let desktop = host.ready().await.map_err(never)?;
                    let account = match minecraft_id {
                        Some(id) => {
                            Credentials::renewed(id, desktop.accounts())
                                .await
                                .map_err(minecraft_failed)?
                                .ok_or(AccountNotFound { id: id.to_string() })
                                .map_err(account_rpcs::SignInError::from)?
                        }
                        None => {
                            add_minecraft_account(&desktop, &host.app).await?
                        }
                    };
                    amberite::sign_in(&desktop, &host.presence, &account)
                        .await
                        .map_err(|error| match error {
                            LinkError::Minecraft(error) => {
                                minecraft_failed(error)
                            }
                            error => sign_in_failed(&error),
                        })?;
                    focus_main_window(&host.app).await;
                    Ok(())
                }
            }
        })
        .handle({
            let host = host.clone();
            move |_: LinkMinecraftAccount, _| {
                let host = host.clone();
                async move {
                    let desktop = host.ready().await.map_err(never)?;
                    let mut account = microsoft_sign_in(
                        &desktop,
                        &host.app,
                        MicrosoftPrompt::Login,
                    )
                    .await?;
                    focus_main_window(&host.app).await;
                    let linked = amberite::link(&desktop, &mut account)
                        .await
                        .map_err(|error| match error {
                        LinkError::Backend(BackendCallError::Refused(
                            BackendError::LimitReached(reached),
                        )) => Failure::Fail(
                            account_rpcs::LinkMinecraftAccountError::from(
                                TooManyMinecraftAccounts {
                                    limit: reached.limit as i64,
                                },
                            ),
                        ),
                        LinkError::Minecraft(error) => minecraft_failed(error),
                        error => sign_in_failed(&error),
                    })?;
                    if !linked {
                        let username = account.offline_profile.name;
                        return Err(Failure::Fail(
                            MinecraftAccountTaken { username }.into(),
                        ));
                    }
                    Ok(())
                }
            }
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
                        desktop.accounts(),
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
                    let account =
                        add_minecraft_account(&desktop, &host.app).await?;
                    // Someone who signed out may be adding this one to an account they have, and
                    // a new account of its own would keep it from being linked.
                    let first = !ModrinthCredentials::any_saved(
                        desktop.accounts(),
                        &desktop.sessions,
                    )
                    .await
                    .map_err(die_as)?;
                    // They can already play, so this half may fail alone.
                    if first
                        && let Err(error) = amberite::sign_in(
                            &desktop,
                            &host.presence,
                            &account,
                        )
                        .await
                    {
                        tracing::warn!(
                            "Could not sign in to Amberite: {error}"
                        );
                    }
                    Ok(())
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
        ModrinthCredentials::get_all(desktop.accounts(), &desktop.sessions)
            .await?;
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

/// A finished sign-in leaves Microsoft's window, so the App's comes forward.
async fn focus_main_window(app: &AppSlot) {
    if crate::dev::may_take_focus()
        && let Some(window) = app.wait().await.get_window("main")
    {
        window.set_focus().ok();
    }
}

/// Opens Microsoft's sign-in window and adds the account it signs in to to the launcher.
async fn add_minecraft_account<E>(
    desktop: &Desktop,
    app: &AppSlot,
) -> Result<Credentials, Failure<E>>
where
    E: From<SignInCanceled> + From<MinecraftSignInFailed>,
{
    let account =
        microsoft_sign_in(desktop, app, MicrosoftPrompt::SelectAccount).await?;
    minecraft_auth::save(desktop, &account)
        .await
        .map_err(minecraft_failed)?;
    Ok(account)
}

/// Opens Microsoft's sign-in window and answers the account it signs in to, saved nowhere yet.
async fn microsoft_sign_in<E>(
    desktop: &Desktop,
    app: &AppSlot,
    prompt: MicrosoftPrompt,
) -> Result<Credentials, Failure<E>>
where
    E: From<SignInCanceled> + From<MinecraftSignInFailed>,
{
    let flow = minecraft_auth::begin_login(desktop, prompt)
        .await
        .map_err(minecraft_failed)?;
    let app = app.wait().await;
    // Again when the wait ended early, as it can for a window that was closing already.
    while let Some(window) = app.get_webview_window("signin") {
        close(&window)
            .await
            .map_err(|error| window_failed(error.to_string()))?;
    }
    let url: Url = flow
        .auth_request_uri
        .parse()
        .map_err(|error: url::ParseError| minecraft_failed(error.into()))?;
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
        return Err(Failure::Fail(SignInCanceled {}.into()));
    };
    minecraft_auth::finish_login(desktop, &code, flow)
        .await
        .map_err(minecraft_failed)
}

/// Closes `window` and waits until it is gone: until then no other one can have its name.
async fn close(window: &WebviewWindow) -> tauri::Result<()> {
    let (gone, mut is_gone) = tokio::sync::mpsc::channel(1);
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            gone.try_send(()).ok();
        }
    });
    window.close()?;
    // It also ends when the window was closing before: Tauri then drops the handler.
    is_gone.recv().await;
    Ok(())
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

fn window_failed<E: From<MinecraftSignInFailed>>(detail: String) -> Failure<E> {
    tracing::warn!("The Minecraft sign-in window failed: {detail}");
    Failure::Fail(
        MinecraftSignInFailed {
            reason: MinecraftSignInFailure::WindowFailed,
            detail,
        }
        .into(),
    )
}

fn minecraft_failed<E: From<MinecraftSignInFailed>>(
    error: engine::Error,
) -> Failure<E> {
    tracing::warn!("{error:?}");
    Failure::Fail(minecraft_sign_in_failed(&error).into())
}

/// The failure the UI explains, for a sign-in or for a launch that needed one.
pub(crate) fn minecraft_sign_in_failed(
    error: &engine::Error,
) -> MinecraftSignInFailed {
    MinecraftSignInFailed {
        reason: minecraft_reason(error),
        detail: format!("{error:#}"),
    }
}

/// A Minecraft sign-in failure, as the UI words it.
fn minecraft_reason(error: &engine::Error) -> MinecraftSignInFailure {
    match super::error_code(error) {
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
    }
}

/// The Amberite half of a sign-in failed.
fn sign_in_failed<E: From<SignInFailed>>(error: &LinkError) -> Failure<E> {
    tracing::warn!("Amberite sign-in failed: {error}");
    let reason = match error {
        LinkError::Backend(BackendCallError::Unreachable(_)) => {
            SignInFailure::Unreachable
        }
        LinkError::Backend(BackendCallError::Refused(
            BackendError::AccountLocked(_),
        )) => SignInFailure::Locked,
        LinkError::Backend(BackendCallError::Refused(_)) => {
            SignInFailure::Refused
        }
        _ => SignInFailure::Unknown,
    };
    Failure::Fail(
        SignInFailed {
            reason,
            detail: error.to_string(),
        }
        .into(),
    )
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
}
