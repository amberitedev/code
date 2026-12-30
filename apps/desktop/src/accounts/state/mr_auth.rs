use crate::accounts::AccountDb;
use crate::accounts::self_hosted::{client, set_sessions};
use engine::Sessions;
use engine::self_hosted::accounts::api;
use serde::{Deserialize, Serialize};
use sharing::backend::BackendCallError;

rsfx::import!({ BackendError, BackendRpcs } from "@amberite/contracts/backend");

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ModrinthCredentials {
    pub session: String,
    pub user_id: String,
    pub active: bool,
}

impl ModrinthCredentials {
    /// Asks the backend whether the session is over, and if so the account leaves this computer.
    /// Whatever else goes wrong, such as no internet, changes nothing. Answers the account signed
    /// in afterwards.
    pub async fn check(
        self,
        db: &AccountDb,
        sessions: &Sessions,
    ) -> engine::Result<Option<Self>> {
        let Some(api) = api(sessions) else {
            return Ok(Some(self));
        };
        let asked = client(api, &self.session)?
            .call(backend_rpcs::GetCurrentUser)
            .await;
        if !matches!(
            asked,
            Err(BackendCallError::Refused(BackendError::InvalidCredentials(
                _
            )))
        ) {
            return Self::get_active(db).await;
        }
        // Someone may have signed in again meanwhile, so only the session that is over goes. It
        // looks different each time it is sealed, so it is compared unsealed.
        let sealed: Option<String> = sqlx::query_scalar(
            "SELECT session_id FROM modrinth_users WHERE id = ?",
        )
        .bind(&self.user_id)
        .fetch_optional(db.pool())
        .await?;
        if let Some(sealed) = sealed
            .filter(|sealed| db.unseal(sealed).as_ref() == Some(&self.session))
        {
            sqlx::query(
                "DELETE FROM modrinth_users WHERE id = ? AND session_id = ?",
            )
            .bind(&self.user_id)
            .bind(sealed)
            .execute(db.pool())
            .await?;
            changed(db);
        }
        let active = Self::get_active(db).await?;
        set_sessions(sessions, active.as_ref());
        Ok(active)
    }

    pub async fn get_active(db: &AccountDb) -> engine::Result<Option<Self>> {
        let res = sqlx::query!(
            "
            SELECT
                id, active, session_id
            FROM modrinth_users
            WHERE active = TRUE
            "
        )
        .fetch_optional(db.pool())
        .await?;

        Ok(res.and_then(|x| {
            Some(Self {
                session: db.unseal(&x.session_id)?,
                user_id: x.id,
                active: x.active == 1,
            })
        }))
    }

    pub async fn get_all(
        db: &AccountDb,
        sessions: &Sessions,
    ) -> engine::Result<Vec<Self>> {
        let res: Vec<(String, i64, String)> = sqlx::query_as(
            "SELECT users.id, users.active, users.session_id FROM modrinth_users users JOIN self_hosted_account_origins origins ON origins.user_id = users.id WHERE origins.origin = ? ORDER BY users.rowid",
        )
        .bind(engine::self_hosted::accounts::origin(sessions))
        .fetch_all(db.pool())
        .await?;

        Ok(res
            .into_iter()
            .filter_map(|(user_id, active, session)| {
                Some(Self {
                    session: db.unseal(&session)?,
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
        let session = db.seal(&self.session);

        if self.active {
            Self::deactivate_all(db).await?;
        }

        sqlx::query!(
            "
            INSERT INTO modrinth_users (id, active, session_id)
            VALUES ($1, $2, $3)
            ON CONFLICT (id) DO UPDATE SET
                active = $2,
                session_id = $3
            ",
            self.user_id,
            self.active,
            session,
        )
        .execute(db.pool())
        .await?;
        changed(db);
        Ok(())
    }

    /// Makes a saved account the signed-in one.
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
    use backend_rpcs::GetCurrentUser;
    use sharing::backend::fake::FakeBackend;
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

    rsfx::import!({ AccountLocked, InvalidCredentials } from "@amberite/contracts/backend");
    rsfx::rpc::rpc_group!(struct Users { GetCurrentUser });

    /// A backend whose socket and calls refuse the session with `error`.
    async fn refuses(error: BackendError) -> String {
        let fake = FakeBackend::default();
        fake.fail::<GetCurrentUser>(error);
        let server = fake
            .server::<Users>()
            .handle(fake.handler::<GetCurrentUser>())
            .build()
            .unwrap();
        fake.serve(server).await
    }

    /// Something that is not the backend, such as a proxy or a login page of a hotel.
    async fn answers(status: &'static str) -> String {
        let server =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", server.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = server.accept().await {
                let _ = stream.read(&mut [0; 4096]).await;
                let answer = format!(
                    "HTTP/1.1 {status}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
                );
                let _ = stream.write_all(answer.as_bytes()).await;
            }
        });
        url
    }

    #[tokio::test]
    async fn only_a_session_the_backend_ended_signs_the_account_out() {
        engine::install_crypto_provider();
        let message = String::from("no");
        let ended =
            refuses(BackendError::InvalidCredentials(InvalidCredentials {
                message: message.clone(),
            }))
            .await;
        let locked =
            refuses(BackendError::AccountLocked(AccountLocked { message }))
                .await;
        for (backend, stays) in [
            ("http://127.0.0.1:1/".to_owned(), true),
            (answers("503 Service Unavailable").await, true),
            (answers("401 Unauthorized").await, true),
            (locked, true),
            (ended, false),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let desktop = crate::data_dir::tests::open(
                dir.path(),
                Some(engine::AccountEndpoints::new(&backend).unwrap()),
            )
            .await
            .unwrap();
            let account = ModrinthCredentials {
                session: "session".into(),
                user_id: "user".into(),
                active: true,
            };
            account.upsert(desktop.accounts()).await.unwrap();
            set_sessions(&desktop.sessions, Some(&account));

            // Every backend but the last fails this.
            let _ = MainSocket::new().connect(&desktop).await;

            assert_eq!(
                desktop.sessions.backend().is_some(),
                stays,
                "{backend}"
            );
            let saved =
                ModrinthCredentials::get_active(desktop.accounts()).await;
            assert_eq!(saved.unwrap().is_some(), stays, "{backend}");
        }
    }
}
