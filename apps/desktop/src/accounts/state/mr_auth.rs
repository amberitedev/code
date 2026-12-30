use crate::accounts::AccountDb;
use crate::accounts::self_hosted::{client, set_sessions};
use chrono::{DateTime, Duration, TimeZone, Utc};
use engine::Sessions;
use engine::self_hosted::accounts::api;
use serde::{Deserialize, Serialize};
use sharing::backend::BackendCallError;

rsfx::import!({ BackendError, BackendRpcs } from "@amberite/contracts/backend");

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ModrinthCredentials {
    pub session: String,
    pub expires: DateTime<Utc>,
    pub user_id: String,
    pub active: bool,
}

impl ModrinthCredentials {
    pub async fn get_and_refresh(
        db: &AccountDb,
        sessions: &Sessions,
    ) -> engine::Result<Option<Self>> {
        match Self::get_active(db).await? {
            Some(account) if account.expires < Utc::now() => {
                account.renew(db, sessions).await
            }
            account => Ok(account),
        }
    }

    /// Trades the session for a new one, and answers with the account signed in afterwards. When
    /// the backend says it ended, the account leaves this computer. When the backend cannot answer,
    /// the account stays as it is.
    pub async fn renew(
        self,
        db: &AccountDb,
        sessions: &Sessions,
    ) -> engine::Result<Option<Self>> {
        let Some(api) = api(sessions) else {
            return Ok(Some(self));
        };
        let _turn = db.renewing.lock().await;
        // The session that was sent is dead once the backend answers, so a page that closes must
        // not stop this before the new one is saved.
        rsfx::uninterruptible(self.send(db, sessions, api)).await
    }

    async fn send(
        self,
        db: &AccountDb,
        sessions: &Sessions,
        api: &url::Url,
    ) -> engine::Result<Option<Self>> {
        // A session looks different each time it is sealed, so it is compared unsealed.
        let sealed: Option<String> = sqlx::query_scalar(
            "SELECT session_id FROM modrinth_users WHERE id = ?",
        )
        .bind(&self.user_id)
        .fetch_optional(db.pool())
        .await?;
        let Some(sealed) = sealed
            .filter(|sealed| db.unseal(sealed).as_ref() == Some(&self.session))
        else {
            // Another renewal was first, or the account left.
            return Self::get_active(db).await;
        };
        let renewed = client(api, &self.session)?
            .call(backend_rpcs::RefreshSession)
            .await;
        // Someone may have signed in, out or to another account meanwhile, so only the session that
        // was sent is written over.
        let write = match renewed {
            Ok(answer) => sqlx::query(
                "UPDATE modrinth_users SET session_id = ?, expires = ? WHERE id = ? AND session_id = ?",
            )
            .bind(db.seal(&answer.session))
            .bind((Utc::now() + Duration::weeks(2)).timestamp()),
            Err(BackendCallError::Refused(
                BackendError::InvalidCredentials(_),
            )) => sqlx::query(
                "DELETE FROM modrinth_users WHERE id = ? AND session_id = ?",
            ),
            Err(error) => {
                tracing::warn!("Could not renew the session: {error}");
                return Self::get_active(db).await;
            }
        };
        write
            .bind(&self.user_id)
            .bind(sealed)
            .execute(db.pool())
            .await?;
        changed(db);
        let active = Self::get_active(db).await?;
        set_sessions(sessions, active.as_ref());
        Ok(active)
    }

    pub async fn get_active(db: &AccountDb) -> engine::Result<Option<Self>> {
        let res = sqlx::query!(
            "
            SELECT
                id, active, session_id, expires
            FROM modrinth_users
            WHERE active = TRUE
            "
        )
        .fetch_optional(db.pool())
        .await?;

        Ok(res.and_then(|x| {
            Some(Self {
                session: db.unseal(&x.session_id)?,
                expires: Utc
                    .timestamp_opt(x.expires, 0)
                    .single()
                    .unwrap_or_else(Utc::now),
                user_id: x.id,
                active: x.active == 1,
            })
        }))
    }

    pub async fn get_all(
        db: &AccountDb,
        sessions: &Sessions,
    ) -> engine::Result<Vec<Self>> {
        let res: Vec<(String, i64, String, i64)> = sqlx::query_as(
            "SELECT users.id, users.active, users.session_id, users.expires FROM modrinth_users users JOIN self_hosted_account_origins origins ON origins.user_id = users.id WHERE origins.origin = ? ORDER BY users.rowid",
        )
        .bind(engine::self_hosted::accounts::origin(sessions))
        .fetch_all(db.pool())
        .await?;

        Ok(res
            .into_iter()
            .filter_map(|(user_id, active, session, expires)| {
                Some(Self {
                    session: db.unseal(&session)?,
                    expires: Utc
                        .timestamp_opt(expires, 0)
                        .single()
                        .unwrap_or_else(Utc::now),
                    user_id,
                    active: active == 1,
                })
            })
            .collect())
    }

    /// Whether an account is saved here, also one that cannot be read now.
    pub async fn any_saved(
        db: &AccountDb,
        sessions: &Sessions,
    ) -> engine::Result<bool> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM modrinth_users users JOIN self_hosted_account_origins origins ON origins.user_id = users.id WHERE origins.origin = ?)",
        )
        .bind(engine::self_hosted::accounts::origin(sessions))
        .fetch_one(db.pool())
        .await?)
    }

    /// Saves the account. Every write here tells the account lists, whichever path made it.
    pub async fn upsert(&self, db: &AccountDb) -> engine::Result<()> {
        let expires = self.expires.timestamp();
        let session = db.seal(&self.session);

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
            session,
            expires,
        )
        .execute(db.pool())
        .await?;
        changed(db);
        Ok(())
    }

    /// Makes a saved account the signed-in one. It leaves the sessions alone: a renewal may be
    /// about to write over the one it sent.
    pub async fn activate(
        user_id: &str,
        db: &AccountDb,
    ) -> engine::Result<Option<Self>> {
        sqlx::query(
            "UPDATE modrinth_users SET active = (id = ?1) WHERE EXISTS (SELECT 1 FROM modrinth_users WHERE id = ?1)",
        )
        .bind(user_id)
        .execute(db.pool())
        .await?;
        changed(db);
        Self::get_active(db).await
    }

    pub async fn deactivate_all(db: &AccountDb) -> engine::Result<()> {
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

    pub async fn remove(user_id: &str, db: &AccountDb) -> engine::Result<()> {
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

fn changed(db: &AccountDb) {
    db.reactivity()
        .invalidate([crate::accounts::keys::ACCOUNTS]);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::live::MainSocket;
    use backend_rpcs::RefreshSession;
    use sharing::backend::fake::FakeBackend;

    rsfx::import!({ InvalidCredentials } from "@amberite/contracts/backend");
    rsfx::rpc::rpc_group!(struct Refresh { RefreshSession });

    #[tokio::test]
    async fn only_a_session_the_backend_ended_signs_the_account_out() {
        engine::install_crypto_provider();
        let fake = FakeBackend::default();
        let refused = BackendError::InvalidCredentials(InvalidCredentials {
            message: "ended".into(),
        });
        fake.fail::<RefreshSession>(refused.clone())
            .fail::<RefreshSession>(refused);
        let server = fake
            .server::<Refresh>()
            .handle(fake.handler::<RefreshSession>())
            .build()
            .unwrap();
        let ended = fake.serve(server).await;

        let (past, future) = (-Duration::days(1), Duration::days(1));
        for (backend, expires, stays) in [
            ("http://127.0.0.1:1/", past, true),
            (ended.as_str(), past, false),
            // Ended before it expires, as by unlinking the Minecraft account it is of.
            (ended.as_str(), future, false),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let desktop = crate::data_dir::tests::open(
                dir.path(),
                Some(engine::AccountEndpoints::new(backend).unwrap()),
            )
            .await
            .unwrap();
            let account = ModrinthCredentials {
                session: "session".into(),
                expires: Utc::now() + expires,
                user_id: "user".into(),
                active: true,
            };
            account.upsert(desktop.accounts()).await.unwrap();
            set_sessions(&desktop.sessions, Some(&account));

            // The backend that is off fails this.
            let _ = MainSocket::new().connect(&desktop).await;

            assert_eq!(desktop.sessions.backend().is_some(), stays);
            let saved =
                ModrinthCredentials::get_active(desktop.accounts()).await;
            assert_eq!(saved.unwrap().is_some(), stays);
        }
    }

    /// A desktop with an account whose session `old` ran out.
    async fn ran_out(
        dir: &std::path::Path,
        backend: &str,
    ) -> (crate::state::Desktop, ModrinthCredentials) {
        let desktop = crate::data_dir::tests::open(
            dir,
            Some(engine::AccountEndpoints::new(backend).unwrap()),
        )
        .await
        .unwrap();
        let account = ModrinthCredentials {
            session: "old".into(),
            expires: Utc::now() - Duration::days(1),
            user_id: "user".into(),
            active: true,
        };
        account.upsert(desktop.accounts()).await.unwrap();
        (desktop, account)
    }

    /// A backend that gives a new session once, and then knows none.
    fn renews_once() -> FakeBackend {
        let fake = FakeBackend::default();
        fake.succeed::<RefreshSession>(serde_json::json!({
            "id": "session", "userId": "user", "session": "new",
            "created": "", "lastLogin": "", "expires": "", "refreshExpires": "",
            "userAgent": "", "ip": "", "current": true,
        }))
        .fail::<RefreshSession>(BackendError::InvalidCredentials(
            InvalidCredentials {
                message: "replaced".into(),
            },
        ));
        fake
    }

    #[tokio::test]
    async fn two_renewals_at_once_send_the_session_once() {
        engine::install_crypto_provider();
        let fake = renews_once();
        let server = fake
            .server::<Refresh>()
            .handle(fake.handler::<RefreshSession>())
            .build()
            .unwrap();
        let backend = fake.serve(server).await;
        let dir = tempfile::tempdir().unwrap();
        let (desktop, account) = ran_out(dir.path(), &backend).await;
        let (db, sessions) = (desktop.accounts(), &desktop.sessions);

        let both = tokio::join!(
            account.clone().renew(db, sessions),
            account.renew(db, sessions),
        );
        for renewed in [both.0, both.1] {
            assert_eq!(renewed.unwrap().unwrap().session, "new");
        }
        assert_eq!(fake.tags().len(), 1);
    }

    /// As when the page that asked for it closes.
    #[tokio::test]
    async fn a_renewal_stopped_while_the_backend_answers_keeps_the_new_session()
    {
        engine::install_crypto_provider();
        let fake = renews_once();
        let renewal = std::sync::Arc::new(std::sync::OnceLock::new());
        let answer = fake.handler::<RefreshSession>();
        let server = fake
            .server::<Refresh>()
            .handle({
                let renewal = renewal.clone();
                move |call: RefreshSession, context: rsfx::rpc::RpcContext| {
                    let renewal: &rsfx::InterruptHandle =
                        renewal.get().unwrap();
                    renewal.interrupt();
                    answer(call, context)
                }
            })
            .build()
            .unwrap();
        let backend = fake.serve(server).await;
        let dir = tempfile::tempdir().unwrap();
        let (desktop, account) = ran_out(dir.path(), &backend).await;
        let desktop = std::sync::Arc::new(desktop);

        let fiber = rsfx::Fiber::spawn({
            let desktop = desktop.clone();
            async move { account.renew(desktop.accounts(), &desktop.sessions).await }
        });
        renewal.set(fiber.handle()).ok().unwrap();
        fiber.join().await;

        let saved = ModrinthCredentials::get_active(desktop.accounts()).await;
        assert_eq!(saved.unwrap().unwrap().session, "new");
        assert_eq!(desktop.sessions.backend().unwrap().bearer, "new");
    }
}
