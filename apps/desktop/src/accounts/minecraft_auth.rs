//! Authentication flow interface

use crate::state::Desktop;
use anyhow::Context;
use reqwest::StatusCode;

pub use crate::accounts::state::MinecraftAccountSummary;
use crate::accounts::state::{
    Credentials, MicrosoftPrompt, MinecraftLoginFlow,
};
use engine::INSECURE_REQWEST_CLIENT;

#[tracing::instrument]
pub async fn check_reachable() -> engine::Result<()> {
    let resp = INSECURE_REQWEST_CLIENT
        .get("https://sessionserver.mojang.com/session/minecraft/hasJoined")
        .send()
        .await?;
    if resp.status() == StatusCode::NO_CONTENT {
        return Ok(());
    }
    resp.error_for_status()?;
    Ok(())
}

#[tracing::instrument(skip(state))]
pub async fn begin_login(
    state: &Desktop,
    prompt: MicrosoftPrompt,
) -> engine::Result<MinecraftLoginFlow> {
    crate::accounts::state::login_begin(prompt, state.accounts()).await
}

/// The account signed in to, not in the launcher until it is [`save`]d.
#[tracing::instrument(skip_all)]
pub async fn finish_login(
    state: &Desktop,
    code: &str,
    flow: MinecraftLoginFlow,
) -> engine::Result<Credentials> {
    crate::accounts::state::login_finish(code, flow, state.accounts()).await
}

#[tracing::instrument(skip_all)]
pub async fn save(
    state: &Desktop,
    account: &Credentials,
) -> engine::Result<()> {
    #[cfg(debug_assertions)]
    if let Some(login) = state.accounts().dev_login()
        && let Err(error) = login.keep(account).await
    {
        tracing::warn!("Could not keep the Minecraft login: {error:#}");
    }
    account.upsert(state.accounts()).await?;
    mark_logged_into_minecraft(state).await;
    Ok(())
}

async fn mark_logged_into_minecraft(state: &Desktop) {
    if let Err(error) =
        crate::onboarding::mark_logged_into_minecraft(state).await
    {
        tracing::warn!(
            "Failed to mark Minecraft login in onboarding checklist: {error}"
        );
    }
}

#[tracing::instrument(skip(state))]
pub async fn set_default_user(
    state: &Desktop,
    user: uuid::Uuid,
) -> engine::Result<()> {
    let users = Credentials::get_all(state.accounts()).await?;
    let (_, mut user) = users
        .remove(&user)
        .context(format!("tried to get nonexistent user with ID {user}"))?;

    user.active = true;
    user.upsert(state.accounts()).await?;
    Ok(())
}

/// Remove a user account from the database
#[tracing::instrument(skip(state))]
pub async fn remove_user(
    state: &Desktop,
    uuid: uuid::Uuid,
) -> engine::Result<()> {
    let users = Credentials::get_all(state.accounts()).await?;

    if let Some((uuid, user)) = users.remove(&uuid) {
        Credentials::remove(uuid, state.accounts()).await?;

        if user.active
            && let Some((_, mut user)) = users.into_iter().next()
        {
            user.active = true;
            user.upsert(state.accounts()).await?;
        }
    }

    Ok(())
}

/// Get a copy of the list of all user credentials
#[tracing::instrument(skip(state))]
pub async fn users(
    state: &Desktop,
) -> engine::Result<Vec<MinecraftAccountSummary>> {
    let users = Credentials::get_all(state.accounts()).await?;
    let mut summaries = Vec::with_capacity(users.len());
    for (_, credentials) in users {
        summaries.push(credentials.account_summary().await);
    }
    Ok(summaries)
}

/// Get the active/default Minecraft credentials, refreshing them if needed.
#[tracing::instrument(skip(state))]
pub async fn default_credential(
    state: &Desktop,
) -> engine::Result<Option<Credentials>> {
    Credentials::get_default_credential(state.accounts()).await
}
