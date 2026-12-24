use engine::self_hosted::accounts::{api, enabled, origin};
use engine::sharing::backend::Backend;
use engine::{
    BackendSession, BackendSessionKind, ErrorKind, ModrinthSession, Sessions,
};
use reqwest::Url;

use crate::accounts::state::ModrinthCredentials;

rsfx::import!({ BackendRpcs } from "@amberite/contracts/backend");

/// The backend at `base`, called as `bearer`.
pub(crate) fn client(base: &Url, bearer: &str) -> engine::Result<Backend> {
    let backend =
        Backend::new(base.as_str(), Some(bearer), &crate::user_agent())?;
    Ok(backend.timeout(std::time::Duration::from_secs(30)))
}

/// The signed-in account's backend session, or `None` when accounts go to Modrinth.
pub(crate) fn backend(
    sessions: &Sessions,
) -> engine::Result<Option<BackendSession>> {
    if !enabled(sessions) {
        return Ok(None);
    }
    Ok(Some(sessions.backend().ok_or(ErrorKind::NotLoggedIn)?))
}

/// Signs the engine in as `credentials`, the account now active in the database, or out.
pub(crate) fn set_sessions(
    sessions: &Sessions,
    credentials: Option<&ModrinthCredentials>,
) {
    sessions.set_modrinth_session(credentials.map(|credentials| {
        ModrinthSession {
            token: credentials.session.clone(),
        }
    }));
    sessions.set_backend_session(api(sessions).zip(credentials).map(
        |(api, credentials)| BackendSession {
            base_url: api.clone(),
            bearer: credentials.session.clone(),
            kind: BackendSessionKind::User {
                user_id: credentials.user_id.clone(),
            },
        },
    ));
}

/// Copied development data may contain credentials for a different service.
/// Deactivate them before any requests; preserve the rows for the original app.
pub(crate) async fn bind_origin(
    pool: &sqlx::SqlitePool,
    sessions: &Sessions,
) -> engine::Result<()> {
    let origin = origin(sessions);
    let previous: Option<String> = sqlx::query_scalar(
        "SELECT value FROM app_metadata WHERE key = 'account_origin'",
    )
    .fetch_optional(pool)
    .await?;
    sqlx::query("CREATE TABLE IF NOT EXISTS self_hosted_account_origins (user_id TEXT PRIMARY KEY REFERENCES modrinth_users(id) ON DELETE CASCADE, origin TEXT NOT NULL)")
        .execute(pool).await?;
    // Existing saved accounts belong to the service recorded before this startup.
    sqlx::query("INSERT OR IGNORE INTO self_hosted_account_origins (user_id,origin) SELECT id,? FROM modrinth_users")
        .bind(previous.as_deref().unwrap_or(env!("MODRINTH_API_URL")))
        .execute(pool).await?;
    if previous.as_deref().unwrap_or(env!("MODRINTH_API_URL")) != origin {
        sqlx::query("UPDATE modrinth_users SET active = FALSE")
            .execute(pool)
            .await?;
    }
    sqlx::query("INSERT INTO app_metadata (key,value,updated_at) VALUES ('account_origin',?,unixepoch()) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(origin).execute(pool).await?;
    set_sessions(
        sessions,
        ModrinthCredentials::get_active(pool).await?.as_ref(),
    );
    Ok(())
}

pub(crate) async fn revoke(
    credentials: &ModrinthCredentials,
    sessions: &Sessions,
) -> engine::Result<()> {
    let Some(api) = api(sessions) else {
        return Ok(());
    };
    let backend = client(api, &credentials.session)?;
    backend.call(backend_rpcs::LogOut).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn credentials() -> ModrinthCredentials {
        ModrinthCredentials {
            session: "imported-session".into(),
            expires: chrono::Utc::now() + chrono::Duration::days(1),
            user_id: "imported-user".into(),
            active: true,
        }
    }

    #[tokio::test]
    async fn account_calls_go_to_the_backend_with_the_session() {
        use backend_rpcs::GetAccount;
        use engine::sharing::backend::fake::FakeBackend;
        rsfx::import!({ AccountState } from "@amberite/contracts/desktop");
        rsfx::rpc::rpc_group!(struct Account { GetAccount });

        engine::install_crypto_provider();
        let fake = FakeBackend::default();
        fake.succeed::<GetAccount>(serde_json::json!({
            "user": {
                "id": "imported-user",
                "username": "steve",
                "avatarUrl": null,
                "bio": null,
                "created": "2026-01-01T00:00:00Z",
                "role": "developer",
                "email": null,
                "emailVerified": null,
                "hasPassword": null,
                "hasTotp": null,
                "allowFriendRequests": null,
            },
            "preferences": {},
            "friends": [],
            "blocked": [],
            "notifications": [],
            "cores": [],
            "shares": [],
        }));
        let server = fake
            .server::<Account>()
            .handle(fake.handler::<GetAccount>())
            .build()
            .unwrap();
        let api = fake.serve(server).await;
        let dir = tempfile::tempdir().unwrap();
        let engine = crate::data_dir::tests::open(
            dir.path(),
            Some(engine::AccountEndpoints::new(&api, None).unwrap()),
        )
        .await
        .unwrap();
        set_sessions(&engine.sessions, Some(&credentials()));

        let social = crate::friends::state::Social::default();
        social.connecting("imported-user");
        assert!(social.account().get().is_none(), "nothing is known yet");
        social.refresh(&engine.sessions).await.unwrap();

        let friends = social.friends().get().unwrap();
        assert!(friends.user_id.is_some() && friends.friends.is_empty());
        assert!(matches!(
            social.account().get(),
            Some(AccountState::Known { user, .. })
                if user.username == "steve"
        ));
        assert_eq!(fake.tags(), ["GetAccount"]);
        assert!(fake.calls().iter().all(|call| {
            call.authorization.as_deref() == Some("Bearer imported-session")
        }));
        assert_eq!(
            engine
                .sessions
                .modrinth_token(concat!(env!("MODRINTH_API_URL"), "project/x")),
            None
        );
    }

    #[tokio::test]
    async fn imported_accounts_cannot_be_reactivated_on_another_service() {
        engine::install_crypto_provider();
        let dir = tempfile::tempdir().unwrap();
        let engine = crate::data_dir::tests::open(
            dir.path(),
            Some(
                engine::AccountEndpoints::new(
                    "https://accounts.example/",
                    None,
                )
                .unwrap(),
            ),
        )
        .await
        .unwrap();
        let (pool, sessions) = (engine.db(), &engine.sessions);
        credentials().upsert(engine.pool()).await.unwrap();
        sqlx::query("INSERT INTO app_metadata(key,value,updated_at) VALUES ('account_origin','https://another-service.example/',unixepoch())")
            .execute(pool).await.unwrap();
        set_sessions(sessions, Some(&credentials()));
        assert!(sessions.backend().is_some());
        bind_origin(pool, sessions).await.unwrap();
        assert!(
            sessions
                .modrinth_token("https://accounts.example/v2/user")
                .is_none()
        );
        assert!(sessions.backend().is_none());
        assert!(
            ModrinthCredentials::get_active(pool)
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            ModrinthCredentials::get_all(pool, sessions)
                .await
                .unwrap()
                .is_empty()
        );
        let count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM modrinth_users")
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(count, 1);
        // A restart must not relabel foreign credentials as belonging to this service.
        bind_origin(pool, sessions).await.unwrap();
        assert!(
            ModrinthCredentials::get_all(pool, sessions)
                .await
                .unwrap()
                .is_empty()
        );
    }
}
