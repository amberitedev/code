use crate::accounts::self_hosted::client;
use chrono::{DateTime, Duration, TimeZone, Utc};
use engine::self_hosted::accounts::api;
use engine::{FetchSemaphore, Sessions, fetch_advanced};
use reqwest::Method;
use rsfx::sql_sqlite::SqliteClient;
use serde::{Deserialize, Serialize};

rsfx::import!({ BackendRpcs } from "@amberite/contracts/backend");

rsfx::import!({ User } from "@amberite/contracts/modrinth");

#[derive(Serialize, Deserialize, Clone, Debug)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct ModrinthCredentials {
    pub session: String,
    pub expires: DateTime<Utc>,
    pub user_id: String,
    pub active: bool,
}

impl ModrinthCredentials {
    pub async fn get_and_refresh(
        db: &SqliteClient,
        semaphore: &FetchSemaphore,
        sessions: &Sessions,
    ) -> engine::Result<Option<Self>> {
        let creds = Self::get_active(db.pool()).await?;

        if let Some(mut creds) = creds {
            if creds.expires < Utc::now() {
                #[derive(Deserialize)]
                struct Session {
                    session: String,
                }

                let refreshed = match api(sessions) {
                    Some(api) => match client(api, &creds.session) {
                        Ok(backend) => backend
                            .call(backend_rpcs::RefreshSession)
                            .await
                            .ok()
                            .map(|answer| answer.session),
                        Err(_) => None,
                    },
                    None => fetch_advanced(
                        Method::POST,
                        concat!(env!("MODRINTH_API_URL"), "session/refresh"),
                        None,
                        None,
                        Some(("Authorization", &*creds.session)),
                        None,
                        None,
                        Some("/v2/session/refresh"),
                        semaphore,
                        sessions,
                    )
                    .await
                    .ok()
                    .and_then(|resp| {
                        serde_json::from_slice::<Session>(&resp).ok()
                    })
                    .map(|value| value.session),
                };

                if let Some(session) = refreshed {
                    creds.session = session;
                    creds.expires = Utc::now() + Duration::weeks(2);
                    creds.upsert(db).await?;
                    crate::accounts::self_hosted::set_sessions(
                        sessions,
                        Some(&creds),
                    );

                    Ok(Some(creds))
                } else {
                    Self::remove(&creds.user_id, db).await?;
                    crate::accounts::self_hosted::set_sessions(sessions, None);

                    Ok(None)
                }
            } else {
                Ok(Some(creds))
            }
        } else {
            Ok(None)
        }
    }

    pub async fn get_active(
        exec: impl sqlx::Executor<'_, Database = sqlx::Sqlite>,
    ) -> engine::Result<Option<Self>> {
        let res = sqlx::query!(
            "
            SELECT
                id, active, session_id, expires
            FROM modrinth_users
            WHERE active = TRUE
            "
        )
        .fetch_optional(exec)
        .await?;

        Ok(res.map(|x| Self {
            session: x.session_id,
            expires: Utc
                .timestamp_opt(x.expires, 0)
                .single()
                .unwrap_or_else(Utc::now),
            user_id: x.id,
            active: x.active == 1,
        }))
    }

    pub async fn get_all(
        exec: impl sqlx::Executor<'_, Database = sqlx::Sqlite>,
        sessions: &Sessions,
    ) -> engine::Result<Vec<Self>> {
        let res: Vec<(String, i64, String, i64)> = sqlx::query_as(
            "SELECT users.id, users.active, users.session_id, users.expires FROM modrinth_users users JOIN self_hosted_account_origins origins ON origins.user_id = users.id WHERE origins.origin = ? ORDER BY users.rowid",
        )
        .bind(engine::self_hosted::accounts::origin(sessions))
        .fetch_all(exec)
        .await?;

        Ok(res
            .into_iter()
            .map(|(user_id, active, session, expires)| Self {
                session,
                expires: Utc
                    .timestamp_opt(expires, 0)
                    .single()
                    .unwrap_or_else(Utc::now),
                user_id,
                active: active == 1,
            })
            .collect())
    }

    /// Saves the account. Every write here tells the account lists, whichever path made it.
    pub async fn upsert(&self, db: &SqliteClient) -> engine::Result<()> {
        let expires = self.expires.timestamp();

        if self.active {
            Self::deactivate_all(db).await?;
        }

        sqlx::query!(
            "
            INSERT INTO modrinth_users (id, active, session_id, expires)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (id) DO UPDATE SET
                active = $2,
                session_id = $3,
                expires = $4
            ",
            self.user_id,
            self.active,
            self.session,
            expires,
        )
        .execute(db.pool())
        .await?;
        changed(db);
        Ok(())
    }

    pub async fn deactivate_all(db: &SqliteClient) -> engine::Result<()> {
        sqlx::query!(
            "
                UPDATE modrinth_users
                SET active = FALSE
                "
        )
        .execute(db.pool())
        .await?;
        changed(db);
        Ok(())
    }

    pub async fn remove(
        user_id: &str,
        db: &SqliteClient,
    ) -> engine::Result<()> {
        sqlx::query!(
            "
            DELETE FROM modrinth_users WHERE id = $1
            ",
            user_id,
        )
        .execute(db.pool())
        .await?;
        changed(db);
        Ok(())
    }
}

fn changed(db: &SqliteClient) {
    db.reactivity()
        .invalidate([crate::accounts::keys::ACCOUNTS]);
}

pub const fn get_login_url() -> &'static str {
    concat!(env!("MODRINTH_URL"), "auth/sign-in")
}

pub const fn get_signup_url() -> &'static str {
    concat!(env!("MODRINTH_URL"), "auth/sign-up")
}

pub async fn finish_login_flow(
    code: &str,
    semaphore: &FetchSemaphore,
    sessions: &Sessions,
) -> engine::Result<ModrinthCredentials> {
    // The authorization code actually is the access token, since labrinth doesn't
    // issue separate authorization codes. Therefore, this is equivalent to an
    // implicit OAuth grant flow, and no additional exchanging or finalization is
    // needed. TODO not do this for the reasons outlined at
    // https://oauth.net/2/grant-types/implicit/

    let user_id = fetch_user_id(code, semaphore, sessions).await?;

    Ok(ModrinthCredentials {
        session: code.to_string(),
        expires: Utc::now() + Duration::weeks(2),
        user_id,
        active: true,
    })
}

async fn fetch_user_id(
    token: &str,
    semaphore: &FetchSemaphore,
    sessions: &Sessions,
) -> engine::Result<String> {
    if let Some(api) = api(sessions) {
        let user = client(api, token)?
            .call(backend_rpcs::GetCurrentUser)
            .await?;
        return Ok(user.id);
    }
    let result = fetch_advanced(
        Method::GET,
        concat!(env!("MODRINTH_API_URL"), "user"),
        None,
        None,
        Some(("Authorization", token)),
        None,
        None,
        Some("/v2/user"),
        semaphore,
        sessions,
    )
    .await?;
    let user: User = serde_json::from_slice(&result)?;

    Ok(user.id)
}
