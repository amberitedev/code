//! Pairing: how a Core comes to belong to an account and gets its own backend key (`amc_...`).
//!
//! An unpaired Core asks the backend for a code and the key it will use, prints the code, and
//! waits on a WebSocket that the backend wakes when the code is approved, asking `/core/auth/poll`
//! for the answer each time it wakes. Where no socket opens, it polls instead. The owner enters the
//! code in the App, which approves it with their account; from then on the key works. The App never talks to the Core during pairing. The code being shown is kept
//! in the `pairing` table, so every copal process on one data folder shows the same code, and
//! `copal login` reads it there, or drops it and wakes the loop for a fresh one.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use bytes::Bytes;
use contracts::{
    Empty, Endpoint, ErrorCode, Json,
    backend::cores::{
        CoreOwner, NewSignInCode, PollSignIn, RequestSignInCode, SignInStatus,
        WaitForSignIn,
    },
    client::{CallError, Remote, call},
    core::{Action, ActionUser},
};
use futures::{SinkExt, StreamExt};
use reqwest::{
    StatusCode, Upgraded,
    header::{CONNECTION, SEC_WEBSOCKET_KEY, SEC_WEBSOCKET_VERSION, UPGRADE},
};
use sqlx::SqlitePool;
use tokio::sync::Notify;
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{Message, handshake::client::generate_key, protocol::Role},
};
use tracing::warn;

/// Wait between attempts to reach the backend.
const RETRY: Duration = Duration::from_secs(10);
/// Ping on the approval socket this often, so nothing between here and the backend drops it as
/// idle.
const PING: Duration = Duration::from_secs(30);

/// What pairing needs to know about this Core.
pub struct Pairing<'a> {
    pub db: &'a SqlitePool,
    pub http: &'a reqwest::Client,
    pub backend_url: &'a str,
    pub core_id: &'a str,
    /// Where the App reaches this Core, and the certificate it pins there.
    pub address: &'a str,
    pub cert_fingerprint: &'a str,
    /// Woken when the owner asks for a fresh code.
    pub new_code: &'a Notify,
}

/// The code an unpaired Core shows, as the App takes it.
pub struct Shown {
    /// Like `MZUX-D576`.
    pub code: String,
    /// Unix seconds.
    pub expires_at: i64,
}

/// What the owner does with `code`, shown until `expires_at`.
pub fn instructions(code: &str, expires_at: i64) -> String {
    format!(
        "Open Amberite, go to Settings > Cores > Add Core, and enter {code}.\nOr open amberite://approve/{code} on a computer with Amberite.\nExpires in {}.",
        time_left(expires_at)
    )
}

/// `5 minutes` until `expires_at`, rounded up: a code is never said to run out sooner
/// than it does.
pub fn time_left(expires_at: i64) -> String {
    match ((expires_at - now()).max(0) + 59) / 60 {
        0 | 1 => "1 minute".to_owned(),
        minutes => format!("{minutes} minutes"),
    }
}

/// The code this Core shows now, `None` while it has none.
pub async fn shown(db: &SqlitePool) -> sqlx::Result<Option<Shown>> {
    let row: Option<(String, i64)> = sqlx::query_as(
        "SELECT code, expires_at FROM pairing WHERE id = 1 AND expires_at > ?",
    )
    .bind(now())
    .fetch_optional(db)
    .await?;
    Ok(row.map(|(code, expires_at)| Shown {
        code: display_code(&code),
        expires_at,
    }))
}

/// Drop the code being shown, so the pairing loop asks for a new one once woken.
pub async fn drop_code(db: &SqlitePool) -> sqlx::Result<()> {
    sqlx::query("DELETE FROM pairing WHERE id = 1")
        .execute(db)
        .await?;
    Ok(())
}

/// A sign-in waiting for approval: the code being shown and the key that works once it is
/// approved. Shared through the database with any other copal process on this data directory.
#[derive(sqlx::FromRow)]
struct Pending {
    code: String,
    key: String,
    /// Unix seconds.
    expires_at: i64,
    poll_interval: i64,
}

/// Show pairing codes until one is approved, then store the owner and key.
pub async fn pair(state: &Pairing<'_>) {
    loop {
        // Another copal process on this data folder may have finished pairing.
        if matches!(paired(state.db).await, Ok(true)) {
            return;
        }
        let pending = match current_code(state).await {
            Some(pending) => pending,
            None => match request_code(state).await {
                Ok(pending) => pending,
                Err(problem) => {
                    println!(
                        "\nThis Core cannot sign in yet: {problem}\nRetrying in {} seconds.\n",
                        RETRY.as_secs()
                    );
                    // Also in Core's log, which the owner reads with `copal logs`.
                    warn!("no pairing code yet: {problem}");
                    tokio::time::sleep(RETRY).await;
                    continue;
                }
            },
        };
        println!(
            "\n{}\n",
            instructions(&display_code(&pending.code), pending.expires_at)
        );

        let interval =
            Duration::from_secs(pending.poll_interval.clamp(1, 60) as u64);
        let mut last_problem = String::new();
        loop {
            // Opened before polling, so an approval in between still wakes it.
            let socket = open_socket(state, &pending.key).await;
            match poll(state, &pending.key).await {
                Poll::Approved(account) => {
                    if let Err(error) =
                        set_owner(state.db, &account, &pending.key).await
                    {
                        warn!(%error, "could not store the Core owner");
                        tokio::time::sleep(RETRY).await;
                        continue;
                    }
                    forget_code(state, &pending.code).await;
                    println!("\nSigned in as {}.\n", account.username);
                    return;
                }
                Poll::Pending if pending.expires_at > now() => {}
                Poll::Pending | Poll::Gone => {
                    forget_code(state, &pending.code).await;
                    println!("\nThe code expired. Here is a new one.");
                    break;
                }
                Poll::Unavailable(problem) => {
                    if problem != last_problem {
                        println!(
                            "\nWaiting for approval, but {problem}. Retrying.\n"
                        );
                        last_problem = problem;
                    }
                }
            }
            match socket {
                Some(socket) => {
                    wait(socket, pending.expires_at, state.new_code).await
                }
                None => tokio::select! {
                    () = tokio::time::sleep(interval) => {}
                    () = state.new_code.notified() => {}
                },
            }
            // `copal login` dropped this code, or another copal process replaced it.
            if pending.expires_at > now()
                && current_code(state)
                    .await
                    .is_none_or(|current| current.code != pending.code)
            {
                break;
            }
        }
    }
}

/// A socket the backend wakes when this code is approved, or `None` when none opens, such as on
/// a network that blocks WebSockets or once the code is gone.
async fn open_socket(
    state: &Pairing<'_>,
    key: &str,
) -> Option<WebSocketStream<Upgraded>> {
    let response = state
        .http
        .get(format!("{}{}", state.backend_url, WaitForSignIn::PATH))
        .bearer_auth(key)
        .header(CONNECTION, "upgrade")
        .header(UPGRADE, "websocket")
        .header(SEC_WEBSOCKET_VERSION, "13")
        .header(SEC_WEBSOCKET_KEY, generate_key())
        .send()
        .await
        .ok()?;
    if response.status() != StatusCode::SWITCHING_PROTOCOLS {
        return None;
    }
    let upgraded = response.upgrade().await.ok()?;
    Some(WebSocketStream::from_raw_socket(upgraded, Role::Client, None).await)
}

/// Wait until the backend wakes `socket`, the socket drops, the code expires, or the owner asks
/// for a new code.
async fn wait(
    mut socket: WebSocketStream<Upgraded>,
    expires_at: i64,
    new_code: &Notify,
) {
    let expiry = tokio::time::sleep(Duration::from_secs(
        (expires_at - now()).max(0) as u64,
    ));
    tokio::pin!(expiry);
    loop {
        tokio::select! {
            message = socket.next() => match message {
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                _ => break,
            },
            () = tokio::time::sleep(PING) => {
                if socket.send(Message::Ping(Bytes::new())).await.is_err() {
                    break;
                }
            }
            () = &mut expiry => break,
            () = new_code.notified() => break,
        }
    }
    let _ = socket.close(None).await;
}

/// Whether this Core has an owner and a backend key.
pub async fn paired(db: &SqlitePool) -> sqlx::Result<bool> {
    sqlx::query_scalar(
        "SELECT owner_user_id IS NOT NULL AND backend_key IS NOT NULL FROM core WHERE id = 1",
    )
    .fetch_optional(db)
    .await
    .map(|paired| paired.unwrap_or(false))
}

/// Record the owner and the key, and the owner's name until their first ticket names them.
async fn set_owner(
    db: &SqlitePool,
    owner: &CoreOwner,
    key: &str,
) -> sqlx::Result<()> {
    let mut tx = db.begin().await?;
    sqlx::query(
        "UPDATE core SET owner_user_id = ?, backend_key = ? WHERE id = 1",
    )
    .bind(&owner.id)
    .bind(key)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO users (id, name, updated_at) VALUES (?, ?, unixepoch())          ON CONFLICT (id) DO NOTHING",
    )
    .bind(&owner.id)
    .bind(&owner.username)
    .execute(&mut *tx)
    .await?;
    super::activity::record(
        &mut tx,
        ActionUser::User {
            user_id: owner.id.clone(),
        },
        None,
        &Action::CorePaired,
    )
    .await?;
    tx.commit().await
}

/// The code this Core is already showing, if it has not expired.
async fn current_code(state: &Pairing<'_>) -> Option<Pending> {
    let pending: Option<Pending> = sqlx::query_as(
        "SELECT code, key, expires_at, poll_interval FROM pairing WHERE id = 1",
    )
    .fetch_optional(state.db)
    .await
    .ok()
    .flatten();
    pending.filter(|pending| pending.expires_at > now())
}

/// Forget the code being shown, unless another process has already replaced it.
async fn forget_code(state: &Pairing<'_>, code: &str) {
    let _ = sqlx::query("DELETE FROM pairing WHERE code = ?")
        .bind(code)
        .execute(state.db)
        .await;
}

/// Ask the backend for a new code and key, and remember them.
async fn request_code(state: &Pairing<'_>) -> Result<Pending, String> {
    let request = NewSignInCode {
        core_id: state.core_id.into(),
        name: core_name(),
        address: state.address.into(),
        cert_fingerprint: Some(state.cert_fingerprint.into()),
    };
    let issued = call::<RequestSignInCode>(
        &remote(state, None),
        &(),
        &(),
        Json(request),
    )
    .await
    .map_err(|error| match error {
        CallError::Api { status, error } => match error.error {
            ErrorCode::AlreadySignedIn => "this Core is still listed under an account. Remove it in the App under Settings, Cores.".into(),
            ErrorCode::InvalidAddress => format!(
                "this Core's address {} is not allowed. {}",
                state.address, error.description
            ),
            ErrorCode::RateLimited => "this Core asked for too many codes in a short time".into(),
            _ => format!("Amberite answered {status}. {}", error.description),
        },
        CallError::Decode { status, .. }
            if !StatusCode::from_u16(status)
                .is_ok_and(|status| status.is_success()) =>
        {
            format!("Amberite answered {status}.")
        }
        CallError::Http(error) => format!(
            "Amberite could not be reached at {} ({error})",
            state.backend_url
        ),
        error => format!("Amberite gave an unexpected answer ({error})"),
    })?;
    let pending = Pending {
        code: issued.code,
        key: issued.key,
        expires_at: now() + issued.expires_in,
        poll_interval: issued.poll_interval,
    };
    sqlx::query(
        "INSERT INTO pairing (id, code, key, expires_at, poll_interval) VALUES (1, ?, ?, ?, ?) \
         ON CONFLICT(id) DO UPDATE SET code = excluded.code, key = excluded.key, expires_at = excluded.expires_at, poll_interval = excluded.poll_interval",
    )
    .bind(&pending.code)
    .bind(&pending.key)
    .bind(pending.expires_at)
    .bind(pending.poll_interval)
    .execute(state.db)
    .await
    .map_err(|error| format!("the code could not be stored ({error})"))?;
    Ok(pending)
}

enum Poll {
    Pending,
    Approved(CoreOwner),
    /// The backend no longer knows the code: it expired or was replaced.
    Gone,
    Unavailable(String),
}

async fn poll(state: &Pairing<'_>, key: &str) -> Poll {
    match call::<PollSignIn>(&remote(state, Some(key)), &(), &(), Empty).await {
        Ok(SignInStatus::Approved { account }) => Poll::Approved(account),
        Ok(SignInStatus::Pending) => Poll::Pending,
        Err(CallError::Api { error, .. })
            if error.error == ErrorCode::CodeExpired =>
        {
            Poll::Gone
        }
        Err(
            CallError::Api { status, .. } | CallError::Decode { status, .. },
        ) if !StatusCode::from_u16(status)
            .is_ok_and(|status| status.is_success()) =>
        {
            Poll::Unavailable(format!("Amberite answered {status}"))
        }
        Err(CallError::Http(error)) => Poll::Unavailable(format!(
            "Amberite could not be reached ({error})"
        )),
        Err(error) => Poll::Unavailable(format!(
            "Amberite gave an unexpected answer ({error})"
        )),
    }
}

fn remote<'a>(state: &Pairing<'a>, key: Option<&'a str>) -> Remote<'a> {
    Remote {
        http: state.http,
        base: state.backend_url,
        bearer: key,
        ticket: None,
        timeout: None,
    }
}

/// `abcdefgh` as `ABCD-EFGH`, how the code is shown and typed.
fn display_code(code: &str) -> String {
    let upper = code.to_ascii_uppercase();
    match upper.len() {
        8 => format!("{}-{}", &upper[..4], &upper[4..]),
        _ => upper,
    }
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs() as i64)
}

/// Name shown for this Core in the App: the machine's name.
fn core_name() -> String {
    std::env::var("COMPUTERNAME")
        .ok()
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok())
        .map(|name| name.trim().chars().take(64).collect::<String>())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "Core".into())
}

#[cfg(test)]
mod tests {
    use super::display_code;

    #[test]
    fn codes_are_shown_in_two_groups() {
        assert_eq!(display_code("k7pm2xrq"), "K7PM-2XRQ");
    }
}
