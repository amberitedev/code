//! Creating the data folder, which only the Core's account and admins may use. Servers run as that
//! account too: their sandbox decides what each gets (see `daemon::sandbox`).

use color_eyre::eyre::{Result, WrapErr};

use super::{
    account::Account,
    paths::{FOLDERS, Paths},
};

/// Create every folder that is missing. With `account` (`core-cli setup`), also give each to it, and
/// close them to everybody else; without (development), leave them as the OS makes them.
pub fn create(paths: &Paths, account: Option<&Account>) -> Result<()> {
    let create = |path: &std::path::Path| {
        std::fs::create_dir_all(path).wrap_err_with(|| {
            format!(
                "could not create {}. Set CORE_DATA_DIR to use another data folder",
                path.display()
            )
        })
    };
    create(paths.root())?;
    for folder in &FOLDERS {
        create(&paths.root().join(folder.name))?;
    }
    if let Some(account) = account {
        platform::set_root(paths.root(), account)?;
        for folder in &FOLDERS {
            let path = paths.root().join(folder.name);
            platform::set(&path, account).wrap_err_with(|| {
                format!("could not set the permissions of {}", path.display())
            })?;
        }
    }
    Ok(())
}

#[cfg(unix)]
mod platform {
    use std::{
        os::unix::fs::{MetadataExt, PermissionsExt, chown, lchown},
        path::Path,
    };

    use color_eyre::eyre::Result;

    use crate::daemon::account::Account;

    pub fn set_root(root: &Path, account: &Account) -> Result<()> {
        chown(root, Some(account.uid), Some(account.gid))?;
        // Listable by everyone, so the owner can reach `core.sock`.
        std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o755))?;
        // `config.toml` and the socket; the folders are handled by `set`.
        for entry in std::fs::read_dir(root)? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() && !entry.file_type()?.is_symlink()
            {
                lchown(entry.path(), Some(account.uid), Some(account.gid))?;
            }
        }
        Ok(())
    }

    pub fn set(path: &Path, account: &Account) -> Result<()> {
        chown(path, Some(account.uid), Some(account.gid))?;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))?;
        chown_tree(path, account)
    }

    /// Give everything inside `path` to the account. Data kept from an earlier install belongs to one
    /// that no longer exists. Links are skipped, never followed; install refuses to run while a
    /// server runs, so nothing swaps entries during the walk.
    ///
    /// A file with more than one hard link is skipped too, and named in install's output. In a folder
    /// kept from elsewhere it can be a file outside the data folder as well.
    fn chown_tree(path: &Path, account: &Account) -> Result<()> {
        for entry in
            walkdir::WalkDir::new(path).min_depth(1).follow_links(false)
        {
            let entry = entry?;
            if entry.path_is_symlink() {
                continue;
            }
            let metadata = entry.metadata()?;
            if metadata.is_file() && metadata.nlink() > 1 {
                println!(
                    "Data folder: left {} as it was, because it has other hard links",
                    entry.path().display()
                );
                continue;
            }
            lchown(entry.path(), Some(account.uid), Some(account.gid))?;
        }
        Ok(())
    }
}

#[cfg(windows)]
mod platform {
    use std::path::Path;

    use color_eyre::eyre::Result;

    use crate::daemon::{account::Account, win};

    /// Instead of what `ProgramData` passes on, and for everything inside.
    pub fn set(path: &Path, account: &Account) -> Result<()> {
        let only_us = format!(
            "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;{})",
            account.sid
        );
        Ok(win::set_path_permissions(path, &only_us)?)
    }

    pub use self::set as set_root;
}
