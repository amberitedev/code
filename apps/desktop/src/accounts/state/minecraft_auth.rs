use crate::accounts::AccountDb;
#[cfg(debug_assertions)]
use crate::accounts::dev_login;
use anyhow::Context;
use base64::Engine;
use base64::prelude::{BASE64_STANDARD, BASE64_URL_SAFE_NO_PAD};
use chrono::{DateTime, Duration, TimeZone, Utc};
use dashmap::DashMap;
use engine::ErrorKind;
use engine::INSECURE_REQWEST_CLIENT;
use heck::ToTitleCase;
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey, VerifyingKey};
use p256::elliptic_curve::Generate;
use p256::pkcs8::{DecodePrivateKey, EncodePrivateKey, LineEnding};
use rand::RngExt;
use reqwest::header::HeaderMap;
use reqwest::{Response, StatusCode};
use serde::de::DeserializeOwned;
use serde::ser::SerializeStruct;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::json;
use sha2::Digest;
use std::borrow::Cow;
use std::collections::HashMap;
use std::error::Error;
use std::future::Future;
use std::hash::{BuildHasherDefault, DefaultHasher};
use std::ops::Deref;
use std::sync::Arc;
use std::time::Instant;
use std::{io, iter};
use tokio::runtime::{Handle, RuntimeFlavor};
use tokio::sync::Mutex;
use tokio::task;
use url::Url;
use uuid::Uuid;

#[derive(Debug, Clone, Copy)]
pub enum MinecraftAuthStep {
    GetDeviceToken,
    SisuAuthenticate,
    GetOAuthToken,
    RefreshOAuthToken,
    SisuAuthorize,
    XstsAuthorize,
    MinecraftToken,
    MinecraftEntitlements,
    MinecraftProfile,
    PlayerCertificate,
    SignedProfile,
}

#[derive(thiserror::Error, Debug)]
pub enum MinecraftAuthenticationError {
    #[error("Error reading public key during generation")]
    ReadingPublicKey,
    #[error("Failed to serialize private key to PEM: {0}")]
    PEMSerialize(#[from] p256::pkcs8::Error),
    #[error("Failed to serialize body to JSON during step {step:?}: {source}")]
    SerializeBody {
        step: MinecraftAuthStep,
        #[source]
        source: serde_json::Error,
    },
    #[error(
        "Failed to deserialize response to JSON during step {step:?}: {source}. Status Code: {status_code} Body: {raw}"
    )]
    DeserializeResponse {
        step: MinecraftAuthStep,
        raw: String,
        #[source]
        source: serde_json::Error,
        status_code: StatusCode,
    },
    #[error("Request failed during step {step:?}: {source}")]
    Request {
        step: MinecraftAuthStep,
        #[source]
        source: reqwest::Error,
    },
    #[error("Error reading XBOX Session ID header")]
    NoSessionId,
    #[error("Error reading user hash")]
    NoUserHash,
    #[error("Error reading what Mojang signed for the account")]
    UnreadableKey,
}

#[derive(Deserialize)]
struct OAuthErrorResponse {
    error: String,
}

#[derive(Deserialize)]
struct XboxErrorResponse {
    #[serde(rename = "XErr")]
    xerr: u64,
}

impl MinecraftAuthenticationError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::DeserializeResponse {
                step: MinecraftAuthStep::RefreshOAuthToken,
                ..
            } => "minecraft_auth_token_expired",
            Self::DeserializeResponse {
                step: MinecraftAuthStep::SisuAuthenticate,
                ..
            } => "minecraft_auth_clock_out_of_sync",
            Self::DeserializeResponse {
                step:
                    MinecraftAuthStep::MinecraftToken
                    | MinecraftAuthStep::PlayerCertificate
                    | MinecraftAuthStep::SignedProfile,
                status_code: StatusCode::TOO_MANY_REQUESTS,
                ..
            } => "minecraft_auth_rate_limited",
            Self::DeserializeResponse {
                step:
                    MinecraftAuthStep::MinecraftToken
                    | MinecraftAuthStep::PlayerCertificate
                    | MinecraftAuthStep::SignedProfile,
                status_code,
                ..
            } if status_code.is_server_error() => {
                "minecraft_auth_service_unavailable"
            }
            Self::Request { source, .. } if source.is_request() => {
                let connection_refused = iter::successors(
                    Some(source as &(dyn Error + 'static)),
                    |&error| error.source(),
                )
                .any(|error| {
                    error.downcast_ref::<io::Error>().is_some_and(|error| {
                        error.kind() == io::ErrorKind::ConnectionRefused
                    })
                });

                if connection_refused {
                    "minecraft_auth_connection_refused"
                } else {
                    "minecraft_auth_network"
                }
            }
            Self::DeserializeResponse { step, raw, .. } => {
                match serde_json::from_str::<XboxErrorResponse>(raw)
                    .map(|response| response.xerr)
                {
                    Ok(2148916222) => "minecraft_auth_age_verification",
                    Ok(2148916227) => "minecraft_auth_banned",
                    Ok(2148916229) => "minecraft_auth_restricted",
                    Ok(2148916233) => "minecraft_auth_no_xbox_profile",
                    Ok(2148916234) => "minecraft_auth_terms_not_accepted",
                    Ok(2148916235) => "minecraft_auth_region_unavailable",
                    Ok(2148916236 | 2148916237) => {
                        "minecraft_auth_adult_verification"
                    }
                    Ok(2148916238) => "minecraft_auth_underage",
                    _ if matches!(step, MinecraftAuthStep::XstsAuthorize) => {
                        "minecraft_auth_xsts_rejected"
                    }
                    _ => "minecraft_auth_error",
                }
            }
            _ => "minecraft_auth_error",
        }
    }

    fn is_invalid_grant(&self) -> bool {
        matches!(
            self,
            Self::DeserializeResponse {
                step: MinecraftAuthStep::RefreshOAuthToken,
                raw,
                status_code: StatusCode::BAD_REQUEST,
                ..
            } if serde_json::from_str::<OAuthErrorResponse>(raw)
                .is_ok_and(|response| response.error == "invalid_grant")
        )
    }
}

/// What Microsoft's sign-in window asks for.
#[derive(Clone, Copy, Debug)]
pub enum MicrosoftPrompt {
    /// Which account. One the window remembers needs no new sign-in.
    SelectAccount,
    /// A new sign-in, whatever the window remembers.
    Login,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct MinecraftLoginFlow {
    pub verifier: String,
    pub challenge: String,
    pub session_id: String,
    pub auth_request_uri: String,
}

#[tracing::instrument(skip(db))]
pub async fn login_begin(
    prompt: MicrosoftPrompt,
    db: &AccountDb,
) -> engine::Result<MinecraftLoginFlow> {
    let (pair, current_date) =
        DeviceTokenPair::refresh_and_get_device_token(Utc::now(), db, true)
            .await?;

    let verifier = generate_oauth_challenge();
    let result = sha2::Sha256::digest(&verifier);
    let challenge = BASE64_URL_SAFE_NO_PAD.encode(result);

    match sisu_authenticate(
        &pair.token.token,
        &challenge,
        &pair.key,
        current_date,
        prompt,
    )
    .await
    {
        Ok((session_id, redirect_uri)) => Ok(MinecraftLoginFlow {
            verifier,
            challenge,
            session_id,
            auth_request_uri: redirect_uri.value.msa_oauth_redirect,
        }),
        Err(err) => Err(err.into()),
    }
}

#[tracing::instrument(skip_all)]
pub async fn login_finish(
    code: &str,
    flow: MinecraftLoginFlow,
    db: &AccountDb,
) -> engine::Result<Credentials> {
    let (pair, _) =
        DeviceTokenPair::refresh_and_get_device_token(Utc::now(), db, true)
            .await?;

    let oauth_token = oauth_token(code, &flow.verifier).await?;
    let sisu_authorize = sisu_authorize(
        Some(&flow.session_id),
        &oauth_token.value.access_token,
        &pair.token.token,
        &pair.key,
        oauth_token.date,
    )
    .await?;

    let xbox_token = xsts_authorize(
        sisu_authorize.value,
        &pair.token.token,
        &pair.key,
        sisu_authorize.date,
    )
    .await?;
    let minecraft_token = minecraft_token(xbox_token.value).await?;

    minecraft_entitlements(&minecraft_token.access_token).await?;

    let mut credentials = Credentials {
        offline_profile: MinecraftProfile::default(),
        access_token: minecraft_token.access_token,
        refresh_token: oauth_token.value.refresh_token,
        expires: oauth_token.date
            + Duration::seconds(oauth_token.value.expires_in as i64),
        active: true,
    };

    // During login, we need to fetch the online profile at least once to get the
    // player UUID and name to use for the offline profile, in order for that offline
    // profile to make sense. It's also important to modify the returned credentials
    // object, as otherwise continued usage of it will skip the profile cache due to
    // the dummy UUID
    let online_profile = credentials
        .online_profile()
        .await
        .ok_or(ErrorKind::NoMinecraftProfile)?;
    credentials.offline_profile = MinecraftProfile {
        id: online_profile.id,
        name: online_profile.name.clone(),
        ..credentials.offline_profile
    };

    Ok(credentials)
}

#[derive(Deserialize, Debug)]
pub struct Credentials {
    /// The offline profile of the user these credentials are for.
    ///
    /// Such a profile can only be relied upon to have a proper player UUID, which is
    /// never changed. A potentially stale username may be available, but no other data
    /// such as skins or capes is available.
    #[serde(rename = "profile")]
    pub offline_profile: MinecraftProfile,
    pub access_token: String,
    pub refresh_token: String,
    pub expires: DateTime<Utc>,
    pub active: bool,
}

struct SavedAccount {
    uuid: String,
    active: i64,
    username: String,
    access_token: String,
    refresh_token: String,
    expires: i64,
}

impl SavedAccount {
    /// None when its tokens cannot be read, which makes it signed out.
    fn unseal(self, db: &AccountDb) -> Option<Credentials> {
        let id = Uuid::parse_str(&self.uuid).unwrap_or_default();
        #[cfg(debug_assertions)]
        {
            if self.access_token == dev_login::SAVED_ELSEWHERE {
                return Some(Credentials {
                    active: self.active == 1,
                    ..db.dev_login()?.read_as(id)?
                });
            }
            // Agents use a hidden App, so it does not play as someone who signed in on this data.
            if crate::dev::window_hidden()
                && db.dev_login().is_none()
                && !self.access_token.starts_with("dev:")
            {
                return None;
            }
        }
        Some(Credentials {
            offline_profile: MinecraftProfile {
                id,
                name: self.username,
                ..MinecraftProfile::default()
            },
            access_token: db.unseal(&self.access_token)?,
            refresh_token: db.unseal(&self.refresh_token)?,
            expires: Utc
                .timestamp_opt(self.expires, 0)
                .single()
                .unwrap_or_else(Utc::now),
            active: self.active == 1,
        })
    }
}

#[derive(Serialize, Debug, Clone)]
pub struct MinecraftAccountSummary {
    pub profile: MinecraftProfile,
    pub expires: DateTime<Utc>,
    pub active: bool,
}

/// An entry in the player profile cache, keyed by player UUID.
pub(crate) enum ProfileCacheEntry {
    /// A cached profile that is valid, even though it may be stale.
    Hit(Arc<MinecraftProfile>),
    /// A negative profile fetch result due to an authentication error,
    /// from which we're recovering by holding off from repeatedly
    /// attempting to fetch the profile until the token is refreshed
    /// or some time has passed.
    AuthErrorBackoff {
        likely_expired_token: String,
        last_attempt: Instant,
    },
}

/// A thread-safe cache of online profiles, used to avoid fetching the
/// same profile multiple times as long as they don't get too stale.
///
/// The cache has to be static because credential objects are short lived
/// and disposable, and in the future several threads may be interested in
/// profile data.
pub(crate) static PROFILE_CACHE: Mutex<
    HashMap<Uuid, ProfileCacheEntry, BuildHasherDefault<DefaultHasher>>,
> = Mutex::const_new(HashMap::with_hasher(BuildHasherDefault::new()));

const ONLINE_PROFILE_CACHE_MAX_AGE: std::time::Duration =
    std::time::Duration::from_secs(60);
const ONLINE_PROFILE_LIVE_STATE_MAX_AGE: std::time::Duration =
    std::time::Duration::from_secs(5);
const ONLINE_PROFILE_AUTH_ERROR_BACKOFF: std::time::Duration =
    std::time::Duration::from_secs(60);

#[derive(Debug, Clone, Copy)]
enum OnlineProfileCacheIntent {
    NormalRead,
    LiveStateRead,
    RefreshFromMojang,
}

impl OnlineProfileCacheIntent {
    fn max_age(self) -> std::time::Duration {
        match self {
            Self::NormalRead => ONLINE_PROFILE_CACHE_MAX_AGE,
            Self::LiveStateRead => ONLINE_PROFILE_LIVE_STATE_MAX_AGE,
            Self::RefreshFromMojang => std::time::Duration::ZERO,
        }
    }

    fn can_use_stale_on_fetch_error(self) -> bool {
        matches!(self, Self::LiveStateRead)
    }
}

impl Credentials {
    pub async fn account_summary(&self) -> MinecraftAccountSummary {
        MinecraftAccountSummary {
            profile: self.maybe_online_profile().await.deref().clone(),
            expires: self.expires,
            active: self.active,
        }
    }

    /// Refreshes the authentication tokens for this user if they are expired, or
    /// very close to expiration.
    async fn refresh(&mut self, db: &AccountDb) -> engine::Result<()> {
        // Use a margin of 5 minutes to give e.g. Minecraft and potentially
        // other operations that depend on a fresh token 5 minutes to complete
        // from now, and deal with some classes of clock skew
        let fresh = |expires| expires > Utc::now() + Duration::minutes(5);
        if fresh(self.expires) {
            return Ok(());
        }

        // Another checkout may have renewed it since this was read.
        #[cfg(debug_assertions)]
        let dev_login = match db.dev_login() {
            Some(login) if login.read_as(self.offline_profile.id).is_some() => {
                let turn = login.turn().await?;
                let latest = login
                    .read_as(self.offline_profile.id)
                    .ok_or(ErrorKind::NotLoggedIn)?;
                *self = Self {
                    active: self.active,
                    ..latest
                };
                if fresh(self.expires) {
                    return Ok(());
                }
                Some((login, turn))
            }
            _ => None,
        };

        let oauth_token = oauth_refresh(&self.refresh_token).await?;
        self.refresh_token
            .clone_from(&oauth_token.value.refresh_token);
        // At once: a later step can fail, and the old token may not work a second time.
        #[cfg(debug_assertions)]
        if let Some((login, _)) = &dev_login {
            login.write(self).await?;
        }
        let (pair, current_date) =
            DeviceTokenPair::refresh_and_get_device_token(
                oauth_token.date,
                db,
                true,
            )
            .await?;

        let sisu_authorize = sisu_authorize(
            None,
            &oauth_token.value.access_token,
            &pair.token.token,
            &pair.key,
            current_date,
        )
        .await?;

        let xbox_token = xsts_authorize(
            sisu_authorize.value,
            &pair.token.token,
            &pair.key,
            sisu_authorize.date,
        )
        .await?;

        let minecraft_token = minecraft_token(xbox_token.value).await?;

        self.access_token = minecraft_token.access_token;
        self.expires = oauth_token.date
            + Duration::seconds(oauth_token.value.expires_in as i64);

        #[cfg(debug_assertions)]
        if let Some((login, _turn)) = dev_login {
            login.write(self).await?;
        }
        self.upsert(db).await?;

        Ok(())
    }

    /// Adds the developer's saved login to this App's accounts and plays as it. Answers
    /// whose it is.
    #[cfg(debug_assertions)]
    pub async fn play_as_dev_login(
        db: &AccountDb,
    ) -> engine::Result<Option<Uuid>> {
        let Some(mut login) = db.dev_login().and_then(|login| login.read())
        else {
            return Ok(None);
        };
        if let Err(error) = login.refresh(db).await {
            tracing::warn!("Could not renew the Minecraft login: {error:#}");
        }
        login.upsert(db).await?;
        Ok(Some(login.offline_profile.id))
    }

    /// Returns online profile data when the cached copy is still recent enough.
    #[tracing::instrument(skip_all)]
    pub async fn online_profile(&self) -> Option<Arc<MinecraftProfile>> {
        self.online_profile_with_cache_intent(
            OnlineProfileCacheIntent::NormalRead,
        )
        .await
    }

    /// Returns profile data recent enough for skin and cape state.
    ///
    /// Reuses a profile read from the last few seconds so opening the skins page
    /// does not send several identical Mojang requests.
    #[tracing::instrument(skip_all)]
    pub async fn online_profile_fresh(&self) -> Option<Arc<MinecraftProfile>> {
        self.online_profile_with_cache_intent(
            OnlineProfileCacheIntent::LiveStateRead,
        )
        .await
    }

    /// Fetches the online profile from Mojang after a skin or cape change.
    #[tracing::instrument(skip_all)]
    pub async fn refresh_online_profile(
        &self,
    ) -> Option<Arc<MinecraftProfile>> {
        self.online_profile_with_cache_intent(
            OnlineProfileCacheIntent::RefreshFromMojang,
        )
        .await
    }

    async fn online_profile_with_cache_intent(
        &self,
        cache_intent: OnlineProfileCacheIntent,
    ) -> Option<Arc<MinecraftProfile>> {
        let max_age = cache_intent.max_age();
        let stale_profile = {
            let mut profile_cache = PROFILE_CACHE.lock().await;
            let mut remove_cached_entry = false;

            let stale_profile = if let Some(cache_entry) =
                profile_cache.get(&self.offline_profile.id)
            {
                match cache_entry {
                    ProfileCacheEntry::Hit(profile)
                        if profile.is_fresh(max_age) =>
                    {
                        return Some(Arc::clone(profile));
                    }
                    ProfileCacheEntry::Hit(profile) => {
                        Some(Arc::clone(profile))
                    }
                    // Auth errors must be handled with a backoff strategy because it
                    // has been experimentally found that Mojang quickly rate limits
                    // the profile data endpoint on repeated attempts with bad auth
                    ProfileCacheEntry::AuthErrorBackoff {
                        likely_expired_token,
                        last_attempt,
                    } if &self.access_token != likely_expired_token
                        || Instant::now()
                            .saturating_duration_since(*last_attempt)
                            > ONLINE_PROFILE_AUTH_ERROR_BACKOFF =>
                    {
                        remove_cached_entry = true;
                        None
                    }
                    ProfileCacheEntry::AuthErrorBackoff { .. } => {
                        return None;
                    }
                }
            } else {
                None
            };

            if remove_cached_entry {
                profile_cache.remove(&self.offline_profile.id);
            }

            stale_profile
        };

        match minecraft_profile(&self.access_token).await {
            Ok(profile) => {
                let profile = Arc::new(profile);
                let cache_entry = ProfileCacheEntry::Hit(Arc::clone(&profile));

                let mut profile_cache = PROFILE_CACHE.lock().await;
                if self.offline_profile.id != profile.id {
                    profile_cache.remove(&self.offline_profile.id);
                }
                profile_cache.insert(profile.id, cache_entry);

                Some(profile)
            }
            Err(
                err @ MinecraftAuthenticationError::DeserializeResponse {
                    status_code: StatusCode::UNAUTHORIZED,
                    ..
                },
            ) => {
                tracing::warn!(
                    "Failed to fetch online profile for UUID {} likely due to stale credentials, backing off: {err}",
                    self.offline_profile.id
                );

                let mut profile_cache = PROFILE_CACHE.lock().await;
                profile_cache.insert(
                    self.offline_profile.id,
                    ProfileCacheEntry::AuthErrorBackoff {
                        likely_expired_token: self.access_token.clone(),
                        last_attempt: Instant::now(),
                    },
                );

                None
            }
            Err(err) => {
                tracing::warn!(
                    "Failed to fetch online profile for UUID {}: {err}",
                    self.offline_profile.id
                );

                if cache_intent.can_use_stale_on_fetch_error() {
                    stale_profile
                } else {
                    None
                }
            }
        }
    }

    /// Attempts to fetch the online profile for this user if possible, and if that fails
    /// falls back to the known offline profile data.
    ///
    /// See also the [`online_profile`](Self::online_profile) method.
    pub async fn maybe_online_profile(
        &self,
    ) -> MaybeOnlineMinecraftProfile<'_> {
        let online_profile = self.online_profile().await;
        online_profile.map_or_else(
            || MaybeOnlineMinecraftProfile::Offline(&self.offline_profile),
            MaybeOnlineMinecraftProfile::Online,
        )
    }

    /// Like [`get_active`](Self::get_active), but enforces credentials to be
    /// successfully refreshed unless the network is unreachable or times out.
    #[tracing::instrument(skip(db))]
    pub async fn get_default_credential(
        db: &AccountDb,
    ) -> engine::Result<Option<Credentials>> {
        let credentials = Self::get_active(db).await?;

        if let Some(mut creds) = credentials {
            let res = creds.refresh(db).await;

            match res {
                Ok(_) => Ok(Some(creds)),
                Err(err) => {
                    let auth_error =
                        err.downcast_ref::<MinecraftAuthenticationError>();

                    if let Some(MinecraftAuthenticationError::Request {
                        source,
                        ..
                    }) = auth_error
                        && (source.is_connect() || source.is_timeout())
                    {
                        return Ok(Some(creds));
                    }

                    if auth_error.is_some_and(|error| error.is_invalid_grant())
                    {
                        Self::remove(creds.offline_profile.id, db).await?;

                        if let Some((_, mut user)) =
                            Self::get_all(db).await?.into_iter().next()
                        {
                            user.active = true;
                            user.upsert(db).await?;
                        }

                        return Ok(None);
                    }

                    Err(err)
                }
            }
        } else {
            Ok(None)
        }
    }

    /// Fetches the currently selected credentials from the database, attempting
    /// to refresh them if they are expired.
    pub async fn get_active(db: &AccountDb) -> engine::Result<Option<Self>> {
        let res = sqlx::query_as!(
            SavedAccount,
            "
            SELECT
                uuid, active, username, access_token, refresh_token, expires
            FROM minecraft_users
            WHERE active = TRUE
            "
        )
        .fetch_optional(db.pool())
        .await?;

        Ok(match res.and_then(|saved| saved.unseal(db)) {
            Some(mut credentials) => {
                credentials.refresh(db).await.ok();
                Some(credentials)
            }
            None => None,
        })
    }

    /// The saved account, signed in again when its login ran out. Unlike the other reads, it fails
    /// when that does.
    pub async fn renewed(
        id: Uuid,
        db: &AccountDb,
    ) -> engine::Result<Option<Self>> {
        let id = id.as_hyphenated().to_string();
        let saved = sqlx::query_as!(
            SavedAccount,
            "
            SELECT
                uuid, active, username, access_token, refresh_token, expires
            FROM minecraft_users
            WHERE uuid = $1
            ",
            id
        )
        .fetch_optional(db.pool())
        .await?;
        let Some(mut credentials) = saved.and_then(|saved| saved.unseal(db))
        else {
            return Ok(None);
        };
        credentials.refresh(db).await?;
        Ok(Some(credentials))
    }

    /// Records the name the Amberite backend now knows the account by. None once it is not linked.
    pub async fn set_proven_name(
        id: Uuid,
        name: Option<&str>,
        db: &AccountDb,
    ) -> engine::Result<()> {
        let id = id.as_hyphenated().to_string();
        sqlx::query!(
            "
            UPDATE minecraft_users SET proven_name = $1 WHERE uuid = $2
            ",
            name,
            id,
        )
        .execute(db.pool())
        .await?;
        Ok(())
    }

    /// The accounts whose Minecraft name is not the one the Amberite backend knows.
    pub async fn renamed(db: &AccountDb) -> engine::Result<Vec<Uuid>> {
        let proven = sqlx::query!(
            r#"
            SELECT uuid, proven_name AS "proven_name!"
            FROM minecraft_users
            WHERE proven_name IS NOT NULL
            "#
        )
        .fetch_all(db.pool())
        .await?;
        if proven.is_empty() {
            return Ok(Vec::new());
        }
        let accounts = Self::get_all(db).await?;
        let mut renamed = Vec::new();
        for row in proven {
            let id = Uuid::parse_str(&row.uuid).unwrap_or_default();
            if let Some((_, account)) = accounts.remove(&id)
                && let Some(profile) = account.online_profile().await
                && profile.name != row.proven_name
            {
                renamed.push(id);
            }
        }
        Ok(renamed)
    }

    pub async fn get_all(
        db: &AccountDb,
    ) -> engine::Result<DashMap<Uuid, Self>> {
        let rows = sqlx::query_as!(
            SavedAccount,
            "
            SELECT
                uuid, active, username, access_token, refresh_token, expires
            FROM minecraft_users
            "
        )
        .fetch_all(db.pool())
        .await?;

        // Refreshing reads and writes the pool, so the rows are read first.
        let all = DashMap::new();
        for mut credentials in rows.into_iter().filter_map(|x| x.unseal(db)) {
            credentials.refresh(db).await.ok();
            all.insert(credentials.offline_profile.id, credentials);
        }

        Ok(all)
    }

    pub async fn upsert(&self, db: &AccountDb) -> engine::Result<()> {
        let profile = self.maybe_online_profile().await;
        let expires = self.expires.timestamp();
        let uuid = profile.id.as_hyphenated().to_string();
        let access_token = db.seal(&self.access_token);
        let refresh_token = db.seal(&self.refresh_token);
        #[cfg(debug_assertions)]
        let (access_token, refresh_token) = match db.dev_login() {
            Some(login) if login.read_as(profile.id).is_some() => {
                let note = || dev_login::SAVED_ELSEWHERE.to_owned();
                (note(), note())
            }
            _ => (access_token, refresh_token),
        };

        if self.active {
            sqlx::query!(
                "
                UPDATE minecraft_users
                SET active = FALSE
                ",
            )
            .execute(db.pool())
            .await?;
        }

        sqlx::query!(
            "
            INSERT INTO minecraft_users (uuid, active, username, access_token, refresh_token, expires)
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (uuid) DO UPDATE SET
                active = $2,
                username = $3,
                access_token = $4,
                refresh_token = $5,
                expires = $6
            ",
            uuid,
            self.active,
            profile.name,
            access_token,
            refresh_token,
            expires,
        )
            .execute(db.pool())
            .await?;
        changed(db);
        Ok(())
    }

    pub async fn remove(uuid: Uuid, db: &AccountDb) -> engine::Result<()> {
        let uuid = uuid.as_hyphenated().to_string();

        sqlx::query!(
            "
            DELETE FROM minecraft_users WHERE uuid = $1
            ",
            uuid,
        )
        .execute(db.pool())
        .await?;
        changed(db);
        Ok(())
    }
}

/// Every write of an account tells the account list, whichever path made it.
fn changed(db: &AccountDb) {
    db.reactivity()
        .invalidate([crate::accounts::keys::MINECRAFT]);
}

impl Serialize for Credentials {
    fn serialize<S: Serializer>(
        &self,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        // Opportunistically hydrate the profile with its online data if possible for frontend
        // consumption, transparently handling all the possible Tokio runtime states the current
        // thread may be in the most efficient way
        let profile = match Handle::try_current().ok() {
            Some(runtime)
                if runtime.runtime_flavor() == RuntimeFlavor::CurrentThread =>
            {
                runtime.block_on(self.maybe_online_profile())
            }
            Some(runtime) => task::block_in_place(|| {
                runtime.block_on(self.maybe_online_profile())
            }),
            None => tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_or_else(
                    |_| {
                        MaybeOnlineMinecraftProfile::Offline(
                            &self.offline_profile,
                        )
                    },
                    |runtime| runtime.block_on(self.maybe_online_profile()),
                ),
        };

        let mut ser = serializer.serialize_struct("Credentials", 3)?;
        ser.serialize_field("profile", &*profile)?;
        ser.serialize_field("expires", &self.expires)?;
        ser.serialize_field("active", &self.active)?;
        ser.end()
    }
}

pub struct DeviceTokenPair {
    pub token: DeviceToken,
    pub key: DeviceTokenKey,
}

impl DeviceTokenPair {
    #[tracing::instrument(skip(db))]
    async fn refresh_and_get_device_token(
        current_date: DateTime<Utc>,
        db: &AccountDb,
        persist: bool,
    ) -> engine::Result<(Self, DateTime<Utc>)> {
        let pair = Self::get(db).await?;

        if let Some(mut pair) = pair {
            if pair.token.not_after > current_date {
                Ok((pair, current_date))
            } else {
                let res = device_token(&pair.key, current_date).await?;

                pair.token = res.value;
                if persist {
                    pair.upsert(db).await?;
                }

                Ok((pair, res.date))
            }
        } else {
            let key = generate_key()?;
            let res = device_token(&key, current_date).await?;

            let pair = Self {
                key,
                token: res.value,
            };

            if persist {
                pair.upsert(db).await?;
            }

            Ok((pair, res.date))
        }
    }

    async fn get(db: &AccountDb) -> engine::Result<Option<Self>> {
        let res = sqlx::query!(
            r#"
            SELECT
                uuid, private_key, x, y, issue_instant, not_after, token, json(display_claims) as "display_claims!: serde_json::Value"
            FROM minecraft_device_tokens
            "#
        )
            .fetch_optional(db.pool())
            .await?;

        if let Some(x) = res
            && let Ok(uuid) = Uuid::parse_str(&x.uuid)
            && let Some(token) = db.unseal(&x.token)
            && let Some(private_key) = db.unseal(&x.private_key)
            && let Ok(private_key) = SigningKey::from_pkcs8_pem(&private_key)
        {
            return Ok(Some(Self {
                token: DeviceToken {
                    issue_instant: Utc
                        .timestamp_opt(x.issue_instant, 0)
                        .single()
                        .unwrap_or_else(Utc::now),
                    not_after: Utc
                        .timestamp_opt(x.not_after, 0)
                        .single()
                        .unwrap_or_else(Utc::now),
                    token,
                    display_claims: serde_json::from_value(x.display_claims)
                        .unwrap_or_default(),
                },
                key: DeviceTokenKey {
                    id: uuid,
                    key: private_key,
                    x: x.x,
                    y: x.y,
                },
            }));
        }

        Ok(None)
    }

    pub async fn upsert(&self, db: &AccountDb) -> engine::Result<()> {
        let uuid = self.key.id.as_hyphenated().to_string();
        let issue_instant = self.token.issue_instant.timestamp();
        let not_after = self.token.not_after.timestamp();
        let key = self
            .key
            .key
            .to_pkcs8_pem(LineEnding::default())
            .map_err(MinecraftAuthenticationError::PEMSerialize)?;
        let key = db.seal(&key);
        let token = db.seal(&self.token.token);
        let display_claims = serde_json::to_string(&self.token.display_claims)?;

        sqlx::query!(
            "
            INSERT INTO minecraft_device_tokens (id, uuid, private_key, x, y, issue_instant, not_after, token, display_claims)
            VALUES (0, $1, $2, $3, $4, $5, $6, $7, $8)
            ON CONFLICT (id) DO UPDATE SET
                uuid = $1,
                private_key = $2,
                x = $3,
                y = $4,
                issue_instant = $5,
                not_after = $6,
                token = $7,
                display_claims = jsonb($8)
            ",
            uuid,
            key,
            self.key.x,
            self.key.y,
            issue_instant,
            not_after,
            token,
            display_claims,
        )
            .execute(db.pool())
            .await?;

        Ok(())
    }
}

const MICROSOFT_CLIENT_ID: &str = "00000000402b5328";
const AUTH_REPLY_URL: &str = "https://login.live.com/oauth20_desktop.srf";
const REQUESTED_SCOPE: &str = "service::user.auth.xboxlive.com::MBI_SSL";
pub const MINECRAFT_SERVICES_USER_AGENT: &str =
    "Modrinth App (support@modrinth.com; https://modrinth.com/app)";

pub struct RequestWithDate<T> {
    pub date: DateTime<Utc>,
    pub value: T,
}

// flow steps
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "PascalCase")]
pub struct DeviceToken {
    pub issue_instant: DateTime<Utc>,
    pub not_after: DateTime<Utc>,
    pub token: String,
    pub display_claims: HashMap<String, serde_json::Value>,
}

#[tracing::instrument(skip_all)]
pub async fn device_token(
    key: &DeviceTokenKey,
    current_date: DateTime<Utc>,
) -> Result<RequestWithDate<DeviceToken>, MinecraftAuthenticationError> {
    let res = send_signed_request(
        None,
        "https://device.auth.xboxlive.com/device/authenticate",
        "/device/authenticate",
        json!({
            "Properties": {
                "AuthMethod": "ProofOfPossession",
                "Id": format!("{{{}}}", key.id.to_string().to_uppercase()),
                "DeviceType": "Win32",
                "Version": "10.16.0",
                "ProofKey": {
                    "kty": "EC",
                    "x": key.x,
                    "y": key.y,
                    "crv": "P-256",
                    "alg": "ES256",
                    "use": "sig"
                }
            },
            "RelyingParty": "http://auth.xboxlive.com",
            "TokenType": "JWT"

        }),
        key,
        MinecraftAuthStep::GetDeviceToken,
        current_date,
    )
    .await?;

    Ok(RequestWithDate {
        date: res.current_date,
        value: res.body,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RedirectUri {
    pub msa_oauth_redirect: String,
}

#[tracing::instrument(skip_all)]
async fn sisu_authenticate(
    token: &str,
    challenge: &str,
    key: &DeviceTokenKey,
    current_date: DateTime<Utc>,
    prompt: MicrosoftPrompt,
) -> Result<(String, RequestWithDate<RedirectUri>), MinecraftAuthenticationError>
{
    let prompt = match prompt {
        MicrosoftPrompt::SelectAccount => "select_account",
        MicrosoftPrompt::Login => "login",
    };
    let res = send_signed_request::<RedirectUri>(
        None,
        "https://sisu.xboxlive.com/authenticate",
        "/authenticate",
        json!({
          "AppId": MICROSOFT_CLIENT_ID,
          "DeviceToken": token,
          "Offers": [
            REQUESTED_SCOPE
          ],
          "Query": {
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "state": generate_oauth_challenge(),
            "prompt": prompt
          },
          "RedirectUri": AUTH_REPLY_URL,
          "Sandbox": "RETAIL",
          "TokenType": "code",
          "TitleId": "1794566092",
        }),
        key,
        MinecraftAuthStep::SisuAuthenticate,
        current_date,
    )
    .await?;

    let session_id = res
        .headers
        .get("X-SessionId")
        .and_then(|x| x.to_str().ok())
        .ok_or(MinecraftAuthenticationError::NoSessionId)?
        .to_string();

    Ok((
        session_id,
        RequestWithDate {
            date: res.current_date,
            value: res.body,
        },
    ))
}

#[derive(Deserialize)]
struct OAuthToken {
    // pub token_type: String,
    pub expires_in: u64,
    // pub scope: String,
    pub access_token: String,
    pub refresh_token: String,
    // pub user_id: String,
    // pub foci: String,
}

#[tracing::instrument(skip_all)]
async fn oauth_token(
    code: &str,
    verifier: &str,
) -> Result<RequestWithDate<OAuthToken>, MinecraftAuthenticationError> {
    let mut query = HashMap::new();
    query.insert("client_id", MICROSOFT_CLIENT_ID);
    query.insert("code", code);
    query.insert("code_verifier", verifier);
    query.insert("grant_type", "authorization_code");
    query.insert("redirect_uri", AUTH_REPLY_URL);
    query.insert("scope", REQUESTED_SCOPE);

    let res = auth_retry(|| {
        INSECURE_REQWEST_CLIENT
            .post("https://login.live.com/oauth20_token.srf")
            .header("Accept", "application/json")
            .form(&query)
            .send()
    })
    .await
    .map_err(|source| MinecraftAuthenticationError::Request {
        source,
        step: MinecraftAuthStep::GetOAuthToken,
    })?;

    let status = res.status();
    let current_date = get_date_header(res.headers());
    let text = res.text().await.map_err(|source| {
        MinecraftAuthenticationError::Request {
            source,
            step: MinecraftAuthStep::GetOAuthToken,
        }
    })?;

    let body = read_json(MinecraftAuthStep::GetOAuthToken, status, &text)?;

    Ok(RequestWithDate {
        date: current_date,
        value: body,
    })
}

#[tracing::instrument(skip_all)]
async fn oauth_refresh(
    refresh_token: &str,
) -> Result<RequestWithDate<OAuthToken>, MinecraftAuthenticationError> {
    let mut query = HashMap::new();
    query.insert("client_id", MICROSOFT_CLIENT_ID);
    query.insert("refresh_token", refresh_token);
    query.insert("grant_type", "refresh_token");
    query.insert("redirect_uri", AUTH_REPLY_URL);
    query.insert("scope", REQUESTED_SCOPE);

    let res = auth_retry(|| {
        INSECURE_REQWEST_CLIENT
            .post("https://login.live.com/oauth20_token.srf")
            .header("Accept", "application/json")
            .form(&query)
            .send()
    })
    .await
    .map_err(|source| MinecraftAuthenticationError::Request {
        source,
        step: MinecraftAuthStep::RefreshOAuthToken,
    })?;

    let status = res.status();
    let current_date = get_date_header(res.headers());
    let text = res.text().await.map_err(|source| {
        MinecraftAuthenticationError::Request {
            source,
            step: MinecraftAuthStep::RefreshOAuthToken,
        }
    })?;

    let body = read_json(MinecraftAuthStep::RefreshOAuthToken, status, &text)?;

    Ok(RequestWithDate {
        date: current_date,
        value: body,
    })
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "PascalCase")]
struct SisuAuthorize {
    // pub authorization_token: DeviceToken,
    // pub device_token: String,
    // pub sandbox: String,
    pub title_token: DeviceToken,
    pub user_token: DeviceToken,
    // pub web_page: String,
}

#[tracing::instrument(skip_all)]
async fn sisu_authorize(
    session_id: Option<&str>,
    access_token: &str,
    device_token: &str,
    key: &DeviceTokenKey,
    current_date: DateTime<Utc>,
) -> Result<RequestWithDate<SisuAuthorize>, MinecraftAuthenticationError> {
    let res = send_signed_request(
        None,
        "https://sisu.xboxlive.com/authorize",
        "/authorize",
        json!({
            "AccessToken": format!("t={access_token}"),
            "AppId": MICROSOFT_CLIENT_ID,
            "DeviceToken": device_token,
            "ProofKey": {
                "kty": "EC",
                "x": key.x,
                "y": key.y,
                "crv": "P-256",
                "alg": "ES256",
                "use": "sig"
            },
            "Sandbox": "RETAIL",
            "SessionId": session_id,
            "SiteName": "user.auth.xboxlive.com",
            "RelyingParty": "http://xboxlive.com",
            "UseModernGamertag": true
        }),
        key,
        MinecraftAuthStep::SisuAuthorize,
        current_date,
    )
    .await?;

    Ok(RequestWithDate {
        date: res.current_date,
        value: res.body,
    })
}

#[tracing::instrument(skip_all)]
async fn xsts_authorize(
    authorize: SisuAuthorize,
    device_token: &str,
    key: &DeviceTokenKey,
    current_date: DateTime<Utc>,
) -> Result<RequestWithDate<DeviceToken>, MinecraftAuthenticationError> {
    let res = send_signed_request(
        None,
        "https://xsts.auth.xboxlive.com/xsts/authorize",
        "/xsts/authorize",
        json!({
            "RelyingParty": "rp://api.minecraftservices.com/",
            "TokenType": "JWT",
            "Properties": {
                "SandboxId": "RETAIL",
                "UserTokens": [authorize.user_token.token],
                "DeviceToken": device_token,
                "TitleToken": authorize.title_token.token,
            },
        }),
        key,
        MinecraftAuthStep::XstsAuthorize,
        current_date,
    )
    .await?;

    Ok(RequestWithDate {
        date: res.current_date,
        value: res.body,
    })
}

#[derive(Deserialize)]
struct MinecraftToken {
    // pub username: String,
    pub access_token: String,
    // pub token_type: String,
    // pub expires_in: u64,
}

#[tracing::instrument(skip_all)]
async fn minecraft_token(
    token: DeviceToken,
) -> Result<MinecraftToken, MinecraftAuthenticationError> {
    let uhs = token
        .display_claims
        .get("xui")
        .and_then(|x| x.get(0))
        .and_then(|x| x.get("uhs"))
        .and_then(|x| x.as_str().map(String::from))
        .ok_or(MinecraftAuthenticationError::NoUserHash)?;

    let token = token.token;

    let res = auth_retry(|| {
        INSECURE_REQWEST_CLIENT
            .post("https://api.minecraftservices.com/launcher/login")
            .header("Accept", "application/json")
            .header("User-Agent", MINECRAFT_SERVICES_USER_AGENT)
            .json(&json!({
                "platform": "PC_LAUNCHER",
                "xtoken": format!("XBL3.0 x={uhs};{token}"),
            }))
            .send()
    })
    .await
    .map_err(|source| MinecraftAuthenticationError::Request {
        source,
        step: MinecraftAuthStep::MinecraftToken,
    })?;

    let status = res.status();
    let text = res.text().await.map_err(|source| {
        MinecraftAuthenticationError::Request {
            source,
            step: MinecraftAuthStep::MinecraftToken,
        }
    })?;

    read_json(MinecraftAuthStep::MinecraftToken, status, &text)
}

#[derive(
    sqlx::Type, Deserialize, Serialize, Debug, Copy, Clone, PartialEq, Eq,
)]
#[serde(rename_all = "UPPERCASE")]
#[sqlx(rename_all = "UPPERCASE")]
pub enum MinecraftSkinVariant {
    /// The classic player model, with arms that are 4 pixels wide.
    Classic,
    /// The slim player model, with arms that are 3 pixels wide.
    Slim,
    /// The player model is unknown.
    #[serde(other)]
    Unknown, // Defensive handling of unexpected Mojang API return values to
             // prevent breaking the entire profile parsing
}

#[derive(Deserialize, Serialize, Debug, Copy, Clone, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
pub enum MinecraftCharacterExpressionState {
    /// This expression is selected for being displayed ingame.
    ///
    /// At the moment, at most one expression can be selected at a time.
    Active,
    /// This expression is not selected for being displayed ingame.
    Inactive,
    /// The expression selection status is unknown.
    #[serde(other)]
    Unknown, // Defensive handling of unexpected Mojang API return values to
             // prevent breaking the entire profile parsing
}

#[derive(Deserialize, Serialize, Debug, Clone)]
pub struct MinecraftSkin {
    /// The UUID of this skin object.
    ///
    /// As of 2025-04-08, in the production Mojang profile endpoint this UUID
    /// changes every time the player changes their skin, even if the skin
    /// texture is the same as before.
    pub id: Uuid,
    /// The selection state of the skin.
    ///
    /// As of 2025-04-08, in the production Mojang profile endpoint this
    /// is always `ACTIVE`, as only a single skin representing the current
    /// skin is returned.
    pub state: MinecraftCharacterExpressionState,
    /// The URL to the skin texture.
    ///
    /// As of 2025-04-08, in the production Mojang profile endpoint the file
    /// name for this URL is a hash of the skin texture, so that different
    /// players using the same skin texture will share a texture URL.
    pub url: Arc<Url>,
    /// A hash of the skin texture.
    ///
    /// As of 2025-04-08, in the production Mojang profile endpoint this
    /// is always set and the same as the file name of the skin texture URL.
    #[serde(
        default, // Defensive handling of unexpected Mojang API return values to
                 // prevent breaking the entire profile parsing
        rename = "textureKey"
    )]
    pub texture_key: Option<Arc<str>>,
    /// The player model variant this skin is for.
    pub variant: MinecraftSkinVariant,
    /// User-friendly name for the skin.
    ///
    /// As of 2025-04-08, in the production Mojang profile endpoint this is
    /// only set if the player has not set a custom skin, and this skin object
    /// is therefore the default skin for the player's UUID.
    #[serde(
        default,
        rename = "alias",
        deserialize_with = "normalize_skin_alias_case"
    )]
    pub name: Option<String>,
}

impl MinecraftSkin {
    /// Robustly computes the texture key for this skin, falling back to its
    /// URL file name and finally to the skin UUID when necessary.
    pub fn texture_key(&self) -> Arc<str> {
        self.texture_key.as_ref().cloned().unwrap_or_else(|| {
            self.url
                .path_segments()
                .and_then(|mut path_segments| {
                    path_segments.next_back().map(String::from)
                })
                .unwrap_or_else(|| self.id.as_simple().to_string())
                .into()
        })
    }
}

fn normalize_skin_alias_case<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    // Skin aliases have been spotted to be returned in all caps, so make sure
    // they are normalized to a prettier title case
    Ok(<Option<Cow<'_, str>>>::deserialize(deserializer)?
        .map(|alias| alias.to_title_case()))
}

#[derive(Deserialize, Serialize, Debug, Clone)]
pub struct MinecraftCape {
    /// The UUID of the cape.
    pub id: Uuid,
    /// The selection state of the cape.
    pub state: MinecraftCharacterExpressionState,
    /// The URL to the cape texture.
    pub url: Arc<Url>,
    /// The user-friendly name for the cape.
    #[serde(rename = "alias")]
    pub name: Arc<str>,
}

#[derive(Deserialize, Serialize, Debug, Default, Clone)]
pub struct MinecraftProfile {
    /// The UUID of the player.
    #[serde(default)]
    pub id: Uuid,
    /// The username of the player.
    pub name: String,
    /// The skins the player is known to have.
    ///
    /// As of 2025-04-08, in the production Mojang profile endpoint every
    /// player has a single skin.
    pub skins: Vec<MinecraftSkin>,
    /// The capes the player is known to have.
    pub capes: Vec<MinecraftCape>,
    /// The instant when the profile was fetched. See also [Self::is_fresh].
    #[serde(skip)]
    pub fetch_time: Option<Instant>,
}

impl MinecraftProfile {
    /// Checks whether the profile data is fresh (i.e., highly likely to be
    /// up-to-date because it was fetched recently) or stale. If it is not
    /// known when this profile data has been fetched from Mojang servers (i.e.,
    /// `fetch_time` is `None`), the profile is considered stale.
    ///
    /// This can be used to determine if the profile data should be fetched again
    /// from the Mojang API: the vanilla launcher was seen refreshing profile
    /// data every 60 seconds when re-entering the skin selection screen, and
    /// external applications may change this data at any time.
    fn is_fresh(&self, max_age: std::time::Duration) -> bool {
        self.fetch_time.is_some_and(|last_profile_fetch_time| {
            Instant::now().saturating_duration_since(last_profile_fetch_time)
                < max_age
        })
    }

    /// Returns the currently selected skin for this profile.
    pub fn current_skin(&self) -> engine::Result<&MinecraftSkin> {
        self.skins
            .iter()
            .find(|skin| {
                skin.state == MinecraftCharacterExpressionState::Active
            })
            // There should always be one active skin, even when the player uses their default skin
            .context("no active skin found")
    }

    /// Returns the currently selected cape for this profile.
    pub fn current_cape(&self) -> Option<&MinecraftCape> {
        self.capes.iter().find(|cape| {
            cape.state == MinecraftCharacterExpressionState::Active
        })
    }
}

pub enum MaybeOnlineMinecraftProfile<'profile> {
    /// An online profile, fetched from the Mojang API.
    Online(Arc<MinecraftProfile>),
    /// An offline profile, which has not been fetched from the Mojang API.
    Offline(&'profile MinecraftProfile),
}

impl Deref for MaybeOnlineMinecraftProfile<'_> {
    type Target = MinecraftProfile;

    fn deref(&self) -> &Self::Target {
        match self {
            Self::Online(profile) => profile,
            Self::Offline(profile) => profile,
        }
    }
}

#[tracing::instrument(skip_all)]
async fn minecraft_profile(
    token: &str,
) -> Result<MinecraftProfile, MinecraftAuthenticationError> {
    let res = auth_retry(|| {
        INSECURE_REQWEST_CLIENT
            .get("https://api.minecraftservices.com/minecraft/profile")
            .header("Accept", "application/json")
            .header("User-Agent", MINECRAFT_SERVICES_USER_AGENT)
            .bearer_auth(token)
            // Profiles may be refreshed periodically in response to user actions,
            // so we want each refresh to be fast
            .timeout(std::time::Duration::from_secs(10))
            .send()
    })
    .await
    .map_err(|source| MinecraftAuthenticationError::Request {
        source,
        step: MinecraftAuthStep::MinecraftProfile,
    })?;

    let status = res.status();
    let text = res.text().await.map_err(|source| {
        MinecraftAuthenticationError::Request {
            source,
            step: MinecraftAuthStep::MinecraftProfile,
        }
    })?;

    let mut profile = read_json::<MinecraftProfile>(
        MinecraftAuthStep::MinecraftProfile,
        status,
        &text,
    )?;
    profile.fetch_time = Some(Instant::now());

    tracing::debug!(
        "Successfully fetched Minecraft profile for {}",
        profile.name
    );

    Ok(profile)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MinecraftEntitlements {}

#[tracing::instrument(skip_all)]
async fn minecraft_entitlements(
    token: &str,
) -> Result<MinecraftEntitlements, MinecraftAuthenticationError> {
    let res = auth_retry(|| {
		INSECURE_REQWEST_CLIENT
			.get(format!("https://api.minecraftservices.com/entitlements/license?requestId={}", Uuid::new_v4()))
			.header("Accept", "application/json")
			.header("User-Agent", MINECRAFT_SERVICES_USER_AGENT)
			.bearer_auth(token)
			.send()
	})
    .await.map_err(|source| MinecraftAuthenticationError::Request { source, step: MinecraftAuthStep::MinecraftEntitlements })?;

    let status = res.status();
    let text = res.text().await.map_err(|source| {
        MinecraftAuthenticationError::Request {
            source,
            step: MinecraftAuthStep::MinecraftEntitlements,
        }
    })?;

    read_json(MinecraftAuthStep::MinecraftEntitlements, status, &text)
}

/// One of Mojang's answers, with its clock.
pub(super) async fn read_mojang<T: DeserializeOwned>(
    step: MinecraftAuthStep,
    request: impl Fn(&reqwest::Client) -> reqwest::RequestBuilder,
) -> Result<RequestWithDate<T>, MinecraftAuthenticationError> {
    let failed =
        |source| MinecraftAuthenticationError::Request { source, step };
    let response = auth_retry(|| {
        request(&INSECURE_REQWEST_CLIENT)
            .header("Accept", "application/json")
            .header("User-Agent", MINECRAFT_SERVICES_USER_AGENT)
            .timeout(std::time::Duration::from_secs(20))
            .send()
    })
    .await
    .map_err(failed)?;
    let status = response.status();
    let date = get_date_header(response.headers());
    let text = response.text().await.map_err(failed)?;
    let value = read_json(step, status, &text)?;
    Ok(RequestWithDate { date, value })
}

/// An answer's body. The error keeps the body only when the request was refused: the body of an
/// answer that went through can hold tokens or keys, and errors are logged.
fn read_json<T: DeserializeOwned>(
    step: MinecraftAuthStep,
    status_code: StatusCode,
    text: &str,
) -> Result<T, MinecraftAuthenticationError> {
    serde_json::from_str(text).map_err(|source| {
        MinecraftAuthenticationError::DeserializeResponse {
            step,
            raw: if status_code.is_success() {
                String::new()
            } else {
                text.to_owned()
            },
            source,
            status_code,
        }
    })
}

// auth utils
#[tracing::instrument(skip(reqwest_request))]
async fn auth_retry<F>(
    reqwest_request: impl Fn() -> F,
) -> Result<reqwest::Response, reqwest::Error>
where
    F: Future<Output = Result<Response, reqwest::Error>>,
{
    const MAX_ATTEMPTS: usize = 5;
    const RETRY_WAIT: std::time::Duration =
        std::time::Duration::from_millis(250);

    let mut resp = reqwest_request().await;
    for _ in 1..MAX_ATTEMPTS {
        let should_retry = match &resp {
            Ok(response) => should_retry_auth_status(response.status()),
            Err(error) => error.is_connect() || error.is_timeout(),
        };
        if !should_retry {
            break;
        }

        tracing::debug!(
            "Minecraft auth request failed transiently, retrying..."
        );
        tokio::time::sleep(RETRY_WAIT).await;
        resp = reqwest_request().await;
    }

    resp
}

fn should_retry_auth_status(status: StatusCode) -> bool {
    status.is_server_error()
}

pub struct DeviceTokenKey {
    pub id: Uuid,
    pub key: SigningKey,
    pub x: String,
    pub y: String,
}

#[tracing::instrument]
fn generate_key() -> Result<DeviceTokenKey, MinecraftAuthenticationError> {
    let uuid = Uuid::new_v4();

    let signing_key = SigningKey::generate_from_rng(&mut rand::rng());
    let public_key = VerifyingKey::from(&signing_key);

    let encoded_point = public_key.to_sec1_point(false);

    Ok(DeviceTokenKey {
        id: uuid,
        key: signing_key,
        x: BASE64_URL_SAFE_NO_PAD.encode(
            encoded_point
                .x()
                .ok_or(MinecraftAuthenticationError::ReadingPublicKey)?,
        ),
        y: BASE64_URL_SAFE_NO_PAD.encode(
            encoded_point
                .y()
                .ok_or(MinecraftAuthenticationError::ReadingPublicKey)?,
        ),
    })
}

struct SignedRequestResponse<T> {
    pub headers: HeaderMap,
    pub current_date: DateTime<Utc>,
    pub body: T,
}

#[tracing::instrument(skip_all)]
async fn send_signed_request<T: DeserializeOwned>(
    authorization: Option<&str>,
    url: &str,
    url_path: &str,
    raw_body: serde_json::Value,
    key: &DeviceTokenKey,
    step: MinecraftAuthStep,
    current_date: DateTime<Utc>,
) -> Result<SignedRequestResponse<T>, MinecraftAuthenticationError> {
    let auth = authorization.map_or(Vec::new(), |v| v.as_bytes().to_vec());

    let body = serde_json::to_vec(&raw_body).map_err(|source| {
        MinecraftAuthenticationError::SerializeBody { source, step }
    })?;
    let time: u128 =
        { ((current_date.timestamp() as u128) + 11644473600) * 10000000 };

    let mut buffer = Vec::new();
    buffer.extend_from_slice(&1_u32.to_be_bytes()[..]);
    buffer.push(0_u8);
    buffer.extend_from_slice(&(time as u64).to_be_bytes()[..]);
    buffer.push(0_u8);
    buffer.extend_from_slice("POST".as_bytes());
    buffer.push(0_u8);
    buffer.extend_from_slice(url_path.as_bytes());
    buffer.push(0_u8);
    buffer.extend_from_slice(&auth);
    buffer.push(0_u8);
    buffer.extend_from_slice(&body);
    buffer.push(0_u8);

    let ecdsa_sig: Signature = key.key.sign(&buffer);

    let mut sig_buffer = Vec::new();
    sig_buffer.extend_from_slice(&1_i32.to_be_bytes()[..]);
    sig_buffer.extend_from_slice(&(time as u64).to_be_bytes()[..]);
    sig_buffer.extend_from_slice(&ecdsa_sig.to_bytes());

    let signature = BASE64_STANDARD.encode(&sig_buffer);

    let res = auth_retry(|| {
        let mut request = INSECURE_REQWEST_CLIENT
            .post(url)
            .header("Content-Type", "application/json; charset=utf-8")
            .header("Accept", "application/json")
            .header("Signature", &signature);

        if url != "https://sisu.xboxlive.com/authorize" {
            request = request.header("x-xbl-contract-version", "1");
        }

        if let Some(auth) = authorization {
            request = request.header("Authorization", auth);
        }

        request.body(body.clone()).send()
    })
    .await
    .map_err(|source| MinecraftAuthenticationError::Request { source, step })?;

    let status = res.status();
    let headers = res.headers().clone();

    let current_date = get_date_header(&headers);

    let body = res.text().await.map_err(|source| {
        MinecraftAuthenticationError::Request { source, step }
    })?;

    let body = read_json(step, status, &body)?;
    Ok(SignedRequestResponse {
        headers,
        current_date,
        body,
    })
}

fn get_date_header(headers: &HeaderMap) -> DateTime<Utc> {
    headers
        .get(reqwest::header::DATE)
        .and_then(|x| x.to_str().ok())
        .and_then(|x| DateTime::parse_from_rfc2822(x).ok())
        .map_or(Utc::now(), |x| x.with_timezone(&Utc))
}

#[tracing::instrument]
fn generate_oauth_challenge() -> String {
    let mut rng = rand::rng();

    let bytes: Vec<u8> = (0..64).map(|_| rng.random::<u8>()).collect();
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod persistence_tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn pool() -> AccountDb {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE minecraft_users (uuid TEXT PRIMARY KEY NOT NULL, active INTEGER NOT NULL, username TEXT NOT NULL, access_token TEXT NOT NULL, refresh_token TEXT NOT NULL, expires INTEGER NOT NULL, proven_name TEXT)",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "CREATE TABLE minecraft_device_tokens (id INTEGER PRIMARY KEY CHECK (id = 0), uuid TEXT NOT NULL, private_key TEXT NOT NULL, x TEXT NOT NULL, y TEXT NOT NULL, issue_instant INTEGER NOT NULL, not_after INTEGER NOT NULL, token TEXT NOT NULL, display_claims TEXT NOT NULL)",
        )
        .execute(&pool)
        .await
        .unwrap();
        AccountDb::with_new_key(rsfx::sql_sqlite::sqlite_client::from_pool(
            pool,
        ))
    }

    /// Seeds the profile cache, so `upsert` never asks Mojang for the profile.
    async fn credentials(uuid: Uuid, name: &str, active: bool) -> Credentials {
        let profile = MinecraftProfile {
            id: uuid,
            name: name.to_string(),
            fetch_time: Some(Instant::now()),
            ..MinecraftProfile::default()
        };
        PROFILE_CACHE
            .lock()
            .await
            .insert(uuid, ProfileCacheEntry::Hit(Arc::new(profile.clone())));
        Credentials {
            offline_profile: profile,
            access_token: format!("access-{name}"),
            refresh_token: format!("refresh-{name}"),
            expires: Utc::now() + Duration::hours(1),
            active,
        }
    }

    fn device_token_pair() -> DeviceTokenPair {
        DeviceTokenPair {
            key: generate_key().unwrap(),
            token: DeviceToken {
                issue_instant: Utc::now(),
                not_after: Utc::now() + Duration::days(1),
                token: "device-token".to_string(),
                display_claims: HashMap::from([(
                    "xdi".to_string(),
                    json!([{ "did": "device" }]),
                )]),
            },
        }
    }

    #[tokio::test]
    async fn credentials_round_trip_and_selection_use_sqlite() {
        let pool = pool().await;
        let first_uuid = Uuid::new_v4();
        let second_uuid = Uuid::new_v4();
        credentials(first_uuid, "Alex", true)
            .await
            .upsert(&pool)
            .await
            .unwrap();
        credentials(second_uuid, "Steve", true)
            .await
            .upsert(&pool)
            .await
            .unwrap();

        let active = Credentials::get_active(&pool).await.unwrap().unwrap();
        assert_eq!(active.offline_profile.id, second_uuid);
        assert_eq!(active.access_token, "access-Steve");
        assert_eq!(active.refresh_token, "refresh-Steve");

        let all = Credentials::get_all(&pool).await.unwrap();
        assert_eq!(all.len(), 2);
        assert!(!all.get(&first_uuid).unwrap().active);
        Credentials::remove(second_uuid, &pool).await.unwrap();
        assert_eq!(Credentials::get_all(&pool).await.unwrap().len(), 1);
    }

    /// Two checkouts' Apps on one computer, as the dev runner starts them.
    #[tokio::test]
    async fn checkouts_share_the_saved_login_and_keep_no_token_of_it() {
        use crate::accounts::dev_login::DevLogin;

        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("minecraft-login");
        let app = async || {
            pool()
                .await
                .with_dev_login(DevLogin::with_key(&file, [1; 32]))
        };
        let (one, other) = (app().await, app().await);
        let id = Uuid::new_v4();
        let login = async |tokens: &str, expires| Credentials {
            access_token: format!("access-{tokens}"),
            refresh_token: format!("refresh-{tokens}"),
            expires: Utc::now() + expires,
            ..credentials(id, "Steve", true).await
        };
        let saved = one.dev_login().unwrap();
        let first = login("first", Duration::minutes(1)).await;
        saved.keep(&first).await.unwrap();
        assert!(!std::fs::read_to_string(&file).unwrap().contains("first"));
        first.upsert(&one).await.unwrap();

        // The other checkout renews it, which can end the login the first one has in hand.
        saved
            .write(&login("second", Duration::hours(1)).await)
            .await
            .unwrap();
        let mut in_hand = first;
        in_hand.refresh(&one).await.unwrap();
        assert_eq!(in_hand.access_token, "access-second");
        // Selecting the account writes what was read before, and must not bring that back.
        login("first", Duration::minutes(1))
            .await
            .upsert(&one)
            .await
            .unwrap();
        assert_eq!(
            Credentials::play_as_dev_login(&other).await.unwrap(),
            Some(id)
        );
        for db in [&one, &other] {
            let active = Credentials::get_active(db).await.unwrap().unwrap();
            assert_eq!(active.refresh_token, "refresh-second");
            let tokens: (String, String) = sqlx::query_as(
                "SELECT access_token, refresh_token FROM minecraft_users",
            )
            .fetch_one(db.pool())
            .await
            .unwrap();
            let note = dev_login::SAVED_ELSEWHERE.to_owned();
            assert_eq!(tokens, (note.clone(), note));
        }

        // Signing out of one checkout, or in to another account, leaves it for the rest.
        Credentials::remove(id, &one).await.unwrap();
        saved
            .keep(&credentials(Uuid::new_v4(), "Alex", true).await)
            .await
            .unwrap();
        assert!(Credentials::get_active(&other).await.unwrap().is_some());

        std::fs::remove_file(&file).unwrap();
        assert!(Credentials::get_active(&other).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn removing_an_account_tells_the_account_list() {
        use futures::StreamExt as _;

        let pool = Arc::new(pool().await);
        let uuid = Uuid::new_v4();
        credentials(uuid, "Alex", true)
            .await
            .upsert(&pool)
            .await
            .unwrap();
        let reader = pool.clone();
        let mut list =
            pool.reactivity().stream(
                [crate::accounts::keys::MINECRAFT],
                move || {
                    let pool = reader.clone();
                    async move {
                        Credentials::get_all(&pool).await.map(|all| all.len())
                    }
                },
            );
        assert_eq!(list.next().await.unwrap().unwrap(), 1);

        Credentials::remove(uuid, &pool).await.unwrap();

        let after = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            list.next(),
        )
        .await
        .expect("the list heard of the removal");
        assert_eq!(after.unwrap().unwrap(), 0);
    }

    #[tokio::test]
    async fn device_token_and_private_key_round_trip_through_sqlite() {
        let pool = pool().await;
        let pair = device_token_pair();
        pair.upsert(&pool).await.unwrap();

        let loaded = DeviceTokenPair::get(&pool).await.unwrap().unwrap();
        assert_eq!(loaded.token.token, pair.token.token);
        assert_eq!(loaded.token.display_claims, pair.token.display_claims);
        assert_eq!(loaded.key.id, pair.key.id);
        assert_eq!(loaded.key.key.to_bytes(), pair.key.key.to_bytes());
    }

    #[tokio::test]
    async fn a_database_without_its_key_holds_no_token_and_signs_nobody_in() {
        use crate::accounts::state::ModrinthCredentials;

        let [here, elsewhere] = [(); 2].map(|()| tempfile::tempdir().unwrap());
        let api = engine::AccountEndpoints::new("https://accounts.example/");
        let steve = credentials(Uuid::new_v4(), "Steve", true).await;
        let amberite = ModrinthCredentials {
            session: "amberite-session".into(),
            user_id: "user".into(),
            active: true,
        };

        let desktop =
            crate::data_dir::tests::open(here.path(), Some(api.unwrap()))
                .await
                .unwrap();
        let db = desktop.accounts();
        crate::accounts::self_hosted::bind_origin(db, &desktop.sessions)
            .await
            .unwrap();
        steve.upsert(db).await.unwrap();
        amberite.upsert(db).await.unwrap();
        device_token_pair().upsert(db).await.unwrap();
        let read = ModrinthCredentials::get_active(db).await.unwrap();
        assert_eq!(read.unwrap().session, "amberite-session");

        sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
            .execute(desktop.db())
            .await
            .unwrap();
        let file = std::fs::read(here.path().join("app.db")).unwrap();
        let holds = |text: &str| {
            file.windows(text.len()).any(|part| part == text.as_bytes())
        };
        assert!(holds("Steve"), "the account is in the file");
        for secret in [
            "access-Steve",
            "refresh-Steve",
            "amberite-session",
            "device-token",
            "PRIVATE KEY",
        ] {
            assert!(!holds(secret), "{secret} is readable");
        }

        // As on another computer, which has a key of its own.
        let db = &AccountDb::open(desktop.pool().clone(), elsewhere.path())
            .await
            .unwrap();
        crate::accounts::self_hosted::bind_origin(db, &desktop.sessions)
            .await
            .unwrap();
        assert!(desktop.sessions.backend().is_none());
        assert!(
            Credentials::get_default_credential(db)
                .await
                .unwrap()
                .is_none()
        );
        assert!(Credentials::get_all(db).await.unwrap().is_empty());
        assert!(DeviceTokenPair::get(db).await.unwrap().is_none());
        assert!(
            ModrinthCredentials::any_saved(db, &desktop.sessions)
                .await
                .unwrap()
        );
        let secrets = crate::accounts::saved_secrets(db, &desktop.sessions)
            .await
            .unwrap();
        assert_eq!(secrets.minecraft[0].name, "Steve", "logs still hide it");
        assert_eq!(secrets.minecraft[0].access_token, "");

        steve.upsert(db).await.unwrap();
        let again = Credentials::get_active(db).await.unwrap().unwrap();
        assert_eq!(again.access_token, "access-Steve");
        assert_eq!(Credentials::get_all(db).await.unwrap().len(), 1);
    }

    #[test]
    fn webview_summary_contains_no_secrets() {
        let summary = MinecraftAccountSummary {
            profile: MinecraftProfile {
                id: Uuid::new_v4(),
                name: "Alex".to_string(),
                ..MinecraftProfile::default()
            },
            expires: Utc::now() + Duration::hours(1),
            active: true,
        };
        let value = serde_json::to_value(summary).unwrap();
        for secret in [
            "access_token",
            "refresh_token",
            "device_token",
            "private_key",
        ] {
            assert!(value.get(secret).is_none());
        }
    }

    #[test]
    fn retries_transient_server_errors_only() {
        assert!(should_retry_auth_status(StatusCode::INTERNAL_SERVER_ERROR));
        assert!(should_retry_auth_status(StatusCode::SERVICE_UNAVAILABLE));
        assert!(!should_retry_auth_status(StatusCode::BAD_REQUEST));
        assert!(!should_retry_auth_status(StatusCode::TOO_MANY_REQUESTS));
    }
}
