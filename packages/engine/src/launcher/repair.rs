//! Windows only lets the owner of a file or an administrator change its permissions, and a sandboxed
//! game needs its own on every file it uses. One that this account may read, write and delete but
//! that belongs to someone else is replaced by a copy of ours, without asking for an administrator.

use std::{
    io,
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};

use copal_files::{Folder, TX_FOLDER, TxError, TxFileSystem};
use copal_sandbox::SandboxCommand;
use windows::Win32::Storage::FileSystem::{
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, WRITE_DAC,
};

use crate::{ErrorKind, state::DirectoryInfo};

/// The folders whose transactions replace files, the innermost first. An instance is inside one, so
/// that its own folder can be replaced too.
fn roots(directories: &DirectoryInfo) -> [PathBuf; 3] {
    [
        directories.instances_dir(),
        directories.metadata_dir(),
        directories.config_dir.clone(),
    ]
}

/// Call this with the instance's content locked and while nothing runs on it. Never add a folder that
/// the player chose: see [`SandboxCommand::must_reach`].
pub(crate) fn repair_for(
    command: &mut SandboxCommand,
    directories: &DirectoryInfo,
    instance_dir: PathBuf,
) {
    command.must_reach = vec![
        instance_dir,
        command.private_dir.clone(),
        directories.synced_options_dir(),
        directories.metadata_dir(),
    ];
    let roots = roots(directories);
    command.repair = Some(Box::new(move |paths| {
        let roots = roots.clone();
        Box::pin(async move { repair(roots, paths).await })
    }));
}

async fn repair(
    roots: [PathBuf; 3],
    mut paths: Vec<PathBuf>,
) -> crate::Result<()> {
    // A folder comes before what is in it.
    paths.sort_unstable();
    for root in roots {
        let Ok(root) = root.canonicalize() else {
            continue;
        };
        let root = dunce::simplified(&root);
        let (inside, others): (Vec<_>, Vec<_>) = paths
            .into_iter()
            .partition(|path| path.starts_with(root) && path != root);
        paths = others;
        if let Some(first) = inside.first() {
            renew(root, &inside)
                .await
                .map_err(|error| not_replaced(first, &error))?;
        }
    }
    match paths.first() {
        None => Ok(()),
        Some(path) => {
            Err(not_replaced(path, &"it is not inside a folder of ours"))
        }
    }
}

fn not_replaced(path: &Path, why: &dyn std::fmt::Display) -> crate::Error {
    ErrorKind::LauncherError(format!(
        "This game can't start in the sandbox, because files such as {} belong to another account, such as an administrator, and could not be replaced by copies: {why}",
        path.display()
    ))
    .into()
}

async fn renew(root: &Path, paths: &[PathBuf]) -> Result<(), TxError> {
    settled(root)
        .await?
        .with_transaction(async |tx| {
            for path in paths {
                // Another game that started just now may have replaced it.
                if !is_refused(path) {
                    continue;
                }
                let inside = path
                    .strip_prefix(root)
                    .unwrap_or(path)
                    .to_string_lossy()
                    .replace('\\', "/");
                tracing::info!(
                    "replacing {}, whose permissions belong to another account",
                    path.display()
                );
                tx.renew(&inside).await?;
            }
            Ok(())
        })
        .await
}

/// Whether this account may not change the permissions of what is at `path`.
fn is_refused(path: &Path) -> bool {
    std::fs::OpenOptions::new()
        .access_mode(WRITE_DAC.0)
        .custom_flags(
            (FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0,
        )
        .open(path)
        .is_err_and(|error| error.kind() == io::ErrorKind::PermissionDenied)
}

async fn settled(root: &Path) -> Result<TxFileSystem, TxError> {
    let folder = Folder::open(root).map_err(|error| {
        TxError::Platform(
            rsfx::PlatformError::from_io("Folder", "open", error)
                .with_path(root),
        )
    })?;
    TxFileSystem::builder(folder).make().await
}

/// Take back what a crash cut short. An error means that a file or a whole world may still be out of
/// its place, so no game may start.
pub(crate) async fn undo_unfinished(
    directories: &DirectoryInfo,
) -> crate::Result<()> {
    for root in roots(directories) {
        if !root.join(TX_FOLDER).exists() {
            continue;
        }
        match settled(&root).await {
            Ok(_) => {}
            // Settled, and what was changed since stays.
            Err(error @ TxError::Conflict { .. }) => {
                tracing::warn!("in {}: {error}", root.display());
            }
            Err(error) => {
                return Err(ErrorKind::LauncherError(format!(
                    "Files in {} are still being moved: {error}",
                    root.display()
                ))
                .into());
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::{fs, process::Command};

    use super::*;

    /// Leaves this account with everything but changing the permissions, as a file of an
    /// administrator on another drive does.
    fn refuse(path: &Path) {
        let user = std::env::var("USERNAME").unwrap();
        let inside = if path.is_dir() { "(OI)(CI)" } else { "" };
        // `S-1-3-4` stands for the owner, who could change them otherwise.
        let done = Command::new("icacls")
            .arg(path)
            .args(["/inheritance:r", "/grant:r", "*S-1-3-4:(M)"])
            .arg(format!("{user}:{inside}(M)"))
            .output()
            .unwrap();
        assert!(done.status.success(), "{done:?}");
        assert!(is_refused(path));
    }

    /// The folders of an App whose shared files are on another drive, say, with a world in one
    /// instance.
    fn folders() -> (tempfile::TempDir, [PathBuf; 3], PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let roots = ["app/instances", "meta", "app"].map(|at| root.join(at));
        let world = roots[0].join("mine/saves/world");
        fs::create_dir_all(world.join("region")).unwrap();
        fs::create_dir_all(&roots[1]).unwrap();
        fs::write(world.join("level.dat"), "level").unwrap();
        fs::write(world.join("region/r.0.0.mca"), "region").unwrap();
        (dir, roots, world)
    }

    #[tokio::test]
    async fn what_belongs_to_another_account_is_replaced_by_the_same() {
        let (_dir, roots, world) = folders();
        let shared = roots[1].join("client.jar");
        let synced = roots[2].join("options.txt");
        fs::write(&shared, "jar").unwrap();
        fs::write(&synced, "options").unwrap();
        let level = world.join("level.dat");
        let instance = roots[0].join("mine");
        let saves = instance.join("saves");
        let refused = [&shared, &synced, &level, &world, &saves, &instance];
        for path in refused {
            refuse(path);
        }
        repair(roots.clone(), refused.map(Clone::clone).into())
            .await
            .unwrap();
        for path in refused {
            assert!(!is_refused(path), "{}", path.display());
        }
        for (path, text) in [
            (shared, "jar"),
            (synced, "options"),
            (level, "level"),
            (world.join("region/r.0.0.mca"), "region"),
        ] {
            assert_eq!(fs::read_to_string(path).unwrap(), text);
        }
        assert!(roots.iter().all(|root| !root.join(TX_FOLDER).exists()));
    }

    #[tokio::test]
    async fn a_file_that_a_program_has_open_stops_the_start_and_is_named() {
        let (_dir, roots, world) = folders();
        let level = world.join("level.dat");
        let region = world.join("region/r.0.0.mca");
        for path in [&level, &region] {
            refuse(path);
        }
        let held = fs::OpenOptions::new()
            .read(true)
            // Others may read it too, but not move it.
            .share_mode(1)
            .open(&region)
            .unwrap();
        let error = repair(roots, vec![level.clone(), region.clone()])
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("r.0.0.mca"), "{error}");
        drop(held);
        for (path, text) in [(&level, "level"), (&region, "region")] {
            assert!(is_refused(path), "nothing was replaced");
            assert_eq!(fs::read_to_string(path).unwrap(), text);
        }
    }
}
