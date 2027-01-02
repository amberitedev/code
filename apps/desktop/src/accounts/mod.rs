mod account_db;
pub mod amberite;
#[cfg(debug_assertions)]
pub mod dev_login;
pub mod minecraft_auth;
pub mod mr_auth;
pub mod rpc;
pub mod self_hosted;
pub mod state;

pub use account_db::AccountDb;
use state::{MinecraftAuthenticationError, ModrinthCredentials};

use crate::state::Desktop;

/// The Reactivity keys the account lists read on.
pub mod keys {
    /// The saved Amberite accounts and who is signed in.
    pub const ACCOUNTS: &str = "accounts";
    /// The Minecraft accounts.
    pub const MINECRAFT: &str = "accounts/minecraft";
}

/// The saved Amberite accounts or the signed-in one changed.
pub fn accounts_changed(desktop: &Desktop) {
    desktop.pool().reactivity().invalidate([keys::ACCOUNTS]);
}

/// The engine's code for `error`, or the Minecraft sign-in failure it carries.
pub fn error_code(error: &engine::Error) -> &'static str {
    match engine::error_code(error) {
        "internal_error" => error
            .downcast_ref::<MinecraftAuthenticationError>()
            .map_or("internal_error", MinecraftAuthenticationError::code),
        code => code,
    }
}

/// The signed-in Modrinth user.
pub async fn active_modrinth_user_id(
    db: &AccountDb,
) -> engine::Result<Option<String>> {
    let active = ModrinthCredentials::get_active(db).await?;
    Ok(active.map(|account| account.user_id))
}

/// The saved accounts that game logs and support details hide: every Minecraft account, and the
/// Modrinth sessions saved for this engine's account service.
pub async fn saved_secrets(
    db: &AccountDb,
    sessions: &engine::Sessions,
) -> engine::Result<engine::SavedSecrets> {
    let modrinth_sessions = ModrinthCredentials::get_all(db, sessions)
        .await?
        .into_iter()
        .map(|account| account.session)
        .collect();
    let minecraft: Vec<(String, String, String, String)> = sqlx::query_as(
        "SELECT uuid, username, access_token, refresh_token FROM minecraft_users",
    )
    .fetch_all(db.pool())
    .await?;
    Ok(engine::SavedSecrets {
        minecraft: minecraft
            .into_iter()
            // One whose tokens cannot be read still has a name to hide.
            .map(|(id, name, access_token, refresh_token)| {
                let id = uuid::Uuid::parse_str(&id).unwrap_or_default();
                #[cfg(debug_assertions)]
                if let Some(login) =
                    db.dev_login().and_then(|login| login.read_as(id))
                {
                    return engine::SavedMinecraftAccount {
                        access_token: login.access_token,
                        refresh_token: login.refresh_token,
                        name,
                        id,
                    };
                }
                engine::SavedMinecraftAccount {
                    access_token: db.unseal(&access_token).unwrap_or_default(),
                    refresh_token: db
                        .unseal(&refresh_token)
                        .unwrap_or_default(),
                    name,
                    id,
                }
            })
            .collect(),
        modrinth_sessions,
    })
}
