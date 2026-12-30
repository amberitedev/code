use crate::accounts::state::ModrinthCredentials;
use crate::presence::Presence;
use crate::state::Desktop;
use anyhow::bail;

rsfx::import!({ AuthSession } from "@amberite/contracts/backend");

/// Saves a session the backend just made, as the signed-in account.
#[tracing::instrument(skip_all)]
pub async fn save_session(
    state: &Desktop,
    presence: &Presence,
    session: AuthSession,
) -> engine::Result<()> {
    let creds = ModrinthCredentials {
        session: session.session,
        expires: chrono::Utc::now() + chrono::Duration::weeks(2),
        user_id: session.user_id,
        active: true,
    };
    creds.upsert(state.accounts()).await?;
    // The account lists read the origin too, so they hear of this write as well.
    sqlx::query("INSERT INTO self_hosted_account_origins (user_id,origin) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET origin=excluded.origin")
        .bind(&creds.user_id).bind(engine::self_hosted::accounts::origin(&state.sessions)).execute(state.db()).await?;
    crate::accounts::self_hosted::set_sessions(&state.sessions, Some(&creds));
    crate::accounts::accounts_changed(state);

    reconnect_friends(state, presence).await
}

#[tracing::instrument(skip(state, presence))]
pub async fn logout(
    state: &Desktop,
    presence: &Presence,
) -> engine::Result<()> {
    sign_out(state, presence).await
}

async fn sign_out(state: &Desktop, presence: &Presence) -> engine::Result<()> {
    ModrinthCredentials::deactivate_all(state.accounts()).await?;
    crate::accounts::self_hosted::set_sessions(&state.sessions, None);
    presence.main_socket.disconnect().await?;

    Ok(())
}

#[tracing::instrument(skip(state, presence))]
pub async fn set_active(
    state: &Desktop,
    presence: &Presence,
    user_id: &str,
) -> engine::Result<()> {
    let users =
        ModrinthCredentials::get_all(state.accounts(), &state.sessions).await?;
    if !users.iter().any(|creds| creds.user_id == user_id) {
        bail!("tried to activate nonexistent Modrinth user with ID {user_id}");
    }

    let active =
        ModrinthCredentials::activate(user_id, state.accounts()).await?;
    crate::accounts::self_hosted::set_sessions(
        &state.sessions,
        active.as_ref(),
    );
    reconnect_friends(state, presence).await?;

    Ok(())
}

#[tracing::instrument(skip(state, presence))]
pub async fn remove_user(
    state: &Desktop,
    presence: &Presence,
    user_id: &str,
) -> engine::Result<()> {
    if let Some(creds) =
        ModrinthCredentials::get_all(state.accounts(), &state.sessions)
            .await?
            .into_iter()
            .find(|creds| creds.user_id == user_id)
        && let Err(error) =
            crate::accounts::self_hosted::revoke(&creds, &state.sessions).await
    {
        tracing::warn!("Could not revoke account session: {error}");
    }
    ModrinthCredentials::remove(user_id, state.accounts()).await?;

    if ModrinthCredentials::get_active(state.accounts())
        .await?
        .is_none()
    {
        crate::accounts::self_hosted::set_sessions(&state.sessions, None);
        presence.main_socket.disconnect().await?;
    }

    Ok(())
}

async fn reconnect_friends(
    state: &Desktop,
    presence: &Presence,
) -> engine::Result<()> {
    if let Err(error) = presence.main_socket.reconnect(state).await {
        tracing::warn!("Failed to reconnect main socket: {error}");
    }

    Ok(())
}

#[tracing::instrument(skip(state, presence))]
pub async fn get_credentials(
    state: &Desktop,
    presence: &Presence,
) -> engine::Result<Option<ModrinthCredentials>> {
    let current =
        ModrinthCredentials::get_and_refresh(state.accounts(), &state.sessions)
            .await?;
    if current.is_none() {
        presence.main_socket.disconnect().await?;
    }

    crate::accounts::self_hosted::set_sessions(
        &state.sessions,
        current.as_ref(),
    );
    Ok(current)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(flavor = "multi_thread")]
    async fn signing_out_clears_the_sessions() {
        engine::install_crypto_provider();
        let dir = tempfile::tempdir().unwrap();
        let accounts =
            engine::AccountEndpoints::new("https://accounts.example/").unwrap();
        let state = crate::data_dir::tests::open(dir.path(), Some(accounts))
            .await
            .unwrap();
        let presence = Presence::init().unwrap();
        let credentials = ModrinthCredentials {
            session: "session".into(),
            expires: chrono::Utc::now() + chrono::Duration::days(1),
            user_id: "user".into(),
            active: true,
        };
        credentials.upsert(state.accounts()).await.unwrap();
        crate::accounts::self_hosted::set_sessions(
            &state.sessions,
            Some(&credentials),
        );

        sign_out(&state, &presence).await.unwrap();

        assert!(
            state
                .sessions
                .modrinth_token("https://accounts.example/v2/user")
                .is_none()
        );
        assert!(state.sessions.backend().is_none());
    }
}
