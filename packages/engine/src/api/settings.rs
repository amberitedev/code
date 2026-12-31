//! Theseus settings management interface

use crate::feeds::Feeds;
use crate::launcher::SANDBOX_NAME;
use crate::state::DirectoryInfo;
use crate::state::content_store::ContentStore;
pub use crate::state::content_store::StoreUsage;
pub use crate::{
    Engine,
    state::{Hooks, MemorySettings, SandboxMode, SandboxSettings, WindowSize},
};
use rsfx::sql_sqlite::SqliteClient;
use std::path::{Path, PathBuf};

/// Why sandboxing can't be set up on this system, or [`None`] if it's available.
pub fn sandbox_unavailable_reason(state: &Engine) -> Option<String> {
    state.sandbox_env.as_ref().err().cloned()
}

/// Whether an administrator still has to let sandboxed games connect to other programs on this
/// computer.
pub fn this_computer_needs_allowing(state: &Engine) -> crate::Result<bool> {
    Ok(match &state.sandbox_env {
        Ok(env) => !env.this_computer_is_allowed(SANDBOX_NAME)?,
        Err(_) => false,
    })
}

/// Asks an administrator for that, with a prompt on Windows.
pub async fn allow_this_computer(state: &Engine) -> crate::Result<()> {
    if let Ok(env) = &state.sandbox_env {
        env.allow_this_computer(SANDBOX_NAME, "Sandbox for Minecraft")
            .await?;
    }
    Ok(())
}

pub async fn store_usage(state: &Engine) -> crate::Result<StoreUsage> {
    Ok(state.content_store.usage(state).await?)
}

pub async fn store_cleanup(state: &Engine) -> crate::Result<u64> {
    Ok(state.content_store.cleanup(state, true).await?)
}

pub async fn store_set_cache_limit(
    state: &Engine,
    bytes: u64,
) -> crate::Result<()> {
    Ok(state.content_store.set_cache_limit(bytes).await?)
}

/// Finishes a pending data-directory move before `Engine::new`, and returns the data directory:
/// `custom_dir`, else `settings_dir`. `commit` records it in the host's settings as both the
/// custom and the previous directory.
#[tracing::instrument(skip(sql, feeds, commit))]
pub async fn prepare_data_dir(
    settings_dir: &Path,
    custom_dir: Option<&Path>,
    prev_custom_dir: Option<&Path>,
    sql: &SqliteClient,
    feeds: &Feeds,
    commit: impl AsyncFnOnce(&Path) -> crate::Result<()>,
) -> crate::Result<PathBuf> {
    let _lock = ContentStore::lock_process(settings_dir).await?;
    let data_dir = custom_dir.unwrap_or(settings_dir);
    DirectoryInfo::move_launcher_directory(
        prev_custom_dir,
        data_dir,
        settings_dir,
        sql,
        feeds,
        commit,
    )
    .await?;
    Ok(data_dir.to_path_buf())
}

/// Drops a pending data-directory move, so the next start opens the previous directory again.
/// Called when a move fails, so there may be no engine yet.
#[tracing::instrument(skip(sql))]
pub async fn cancel_directory_change(
    sql: &SqliteClient,
    prev_custom_dir: Option<&Path>,
) -> crate::Result<()> {
    crate::state::move_app_directory::cancel_move(sql, prev_custom_dir).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::tests::link_dir;

    #[tokio::test(flavor = "multi_thread")]
    async fn preparing_finishes_a_pending_directory_move() {
        let tmp = tempfile::tempdir().unwrap();
        let settings_dir = tmp.path().join("settings");
        let (old, new) = (tmp.path().join("old"), tmp.path().join("new"));
        let options = std::path::Path::new("profiles/Survival/options.txt");
        std::fs::create_dir_all(old.join(options).parent().unwrap()).unwrap();
        std::fs::write(old.join(options), "fov:90").unwrap();
        // A game made this link itself, so its target is not the App's to move or delete.
        let home = std::path::Path::new("instance-data").join("a").join("home");
        let outside = tmp.path().join("outside");
        std::fs::create_dir_all(old.join(&home)).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(old.join(&home).join("saved.txt"), "saved").unwrap();
        std::fs::write(outside.join("file.txt"), "private").unwrap();
        link_dir(&outside, &old.join(&home).join("link"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(
                old.join(&home),
                std::fs::Permissions::from_mode(0o555),
            )
            .unwrap();
        }
        let sql = crate::state::db::open_in(&settings_dir).await;

        let mut committed = None;
        let data_dir = prepare_data_dir(
            &settings_dir,
            Some(&new),
            Some(&old),
            &sql,
            &Feeds::new(),
            async |dir: &Path| {
                committed = Some(dir.to_path_buf());
                Ok(())
            },
        )
        .await
        .unwrap();

        assert_eq!(data_dir, new);
        assert_eq!(committed, Some(new.clone()));
        assert_eq!(
            std::fs::read_to_string(new.join(options)).unwrap(),
            "fov:90"
        );
        assert!(!old.join("profiles").exists());
        assert_eq!(
            std::fs::read_to_string(new.join(&home).join("saved.txt")).unwrap(),
            "saved"
        );
        assert!(
            std::fs::symlink_metadata(new.join(&home).join("link")).is_err()
        );
        assert_eq!(
            std::fs::read_to_string(outside.join("file.txt")).unwrap(),
            "private"
        );
        assert!(!old.join("instance-data").exists());
    }
}
