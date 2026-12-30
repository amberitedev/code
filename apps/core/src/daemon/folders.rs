//! Creating the data folder with the owner and permissions `paths::FOLDERS` lists.
//!
//! Linux and macOS: `amberite-core` owns everything. Folders `amberite-servers` may use belong to
//! its group and carry the setgid bit, so what Core creates inside them belongs to that group too;
//! `amberite-core` is a member of the group, so it can read what servers write. Windows: each
//! folder gets its own permissions instead of inheriting them from `ProgramData`, and inheritable
//! entries carry them to everything inside.

use color_eyre::eyre::{Result, WrapErr};

use super::{
    accounts::Accounts,
    paths::{FOLDERS, Paths},
};

/// Create every folder that is missing. With `accounts` (`core-cli setup`), also set each
/// folder's owner and permissions; without (development), leave them as the OS makes them.
pub fn create(paths: &Paths, accounts: Option<&Accounts>) -> Result<()> {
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
    if let Some(accounts) = accounts {
        platform::set_root(paths.root(), accounts)?;
        for folder in &FOLDERS {
            let path = paths.root().join(folder.name);
            platform::set(&path, folder.servers, accounts).wrap_err_with(
                || {
                    format!(
                        "could not set the permissions of {}",
                        path.display()
                    )
                },
            )?;
        }
    }
    Ok(())
}

/// Create a folder inside `servers/`, where `amberite-servers` may write: a server's folder, or one
/// inside it such as `tmp`. Its parent must exist. A mod can plant a link where the folder should
/// be, so a link is refused rather than followed: Core never chmods or writes through one.
pub fn create_server_folder(path: &std::path::Path) -> std::io::Result<()> {
    match std::fs::create_dir(path) {
        Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => {
            return Err(error);
        }
        _ => {}
    }
    let refuse = || {
        std::io::Error::other(format!(
            "{} is a link or not a folder, so Core will not use it. Delete it and start again",
            path.display()
        ))
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        // O_NOFOLLOW fails on a link; the mode is then set through the handle, never the path.
        let folder = std::fs::File::options()
            .read(true)
            .custom_flags(nix::libc::O_NOFOLLOW | nix::libc::O_DIRECTORY)
            .open(path)
            .map_err(|_| refuse())?;
        folder.set_permissions(std::fs::Permissions::from_mode(0o2770))?;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        let meta = std::fs::symlink_metadata(path)?;
        if !meta.is_dir()
            || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        {
            return Err(refuse());
        }
    }
    Ok(())
}

/// Let `amberite-servers` read everything in `path`, a folder it may read such as `meta/`, and run
/// what its owner may run. The engine writes files only their owner can read. Links are left
/// alone. Nothing to do on Windows, where a new file inherits its folder's permissions.
pub fn open_to_servers(path: &std::path::Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::{io::ErrorKind, os::unix::fs::PermissionsExt};
        // Other servers' installs add, rename and remove entries while this walks.
        let vanished = |error: &walkdir::Error| {
            error
                .io_error()
                .is_some_and(|error| error.kind() == ErrorKind::NotFound)
        };
        for entry in walkdir::WalkDir::new(path).follow_links(false) {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) if vanished(&error) => continue,
                Err(error) => return Err(error.into()),
            };
            if entry.path_is_symlink() {
                continue;
            }
            let mode = match entry.metadata() {
                Ok(metadata) => metadata.permissions().mode() & 0o7777,
                Err(error) if vanished(&error) => continue,
                Err(error) => return Err(error.into()),
            };
            let wanted = if entry.file_type().is_dir() || mode & 0o100 != 0 {
                0o050
            } else {
                0o040
            };
            if mode & wanted != wanted
                && let Err(error) = std::fs::set_permissions(
                    entry.path(),
                    std::fs::Permissions::from_mode(mode | wanted),
                )
                && error.kind() != ErrorKind::NotFound
            {
                return Err(error);
            }
        }
    }
    #[cfg(windows)]
    let _ = path;
    Ok(())
}

/// Windows only, as `servers::java` uses them.
#[cfg(windows)]
pub use platform::{
    close_run_folder, open_java_folder, open_output, show_agent_folder,
};

#[cfg(unix)]
mod platform {
    use std::{
        os::unix::fs::{PermissionsExt, chown, lchown},
        path::Path,
    };

    use color_eyre::eyre::Result;

    use crate::daemon::{accounts::Accounts, paths::ServersAccess};

    pub fn set_root(root: &Path, accounts: &Accounts) -> Result<()> {
        chown(root, Some(accounts.core.uid), Some(accounts.core.gid))?;
        // Listable by everyone, so the owner can reach `core.sock`.
        std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o755))?;
        // `config.toml` and the socket; the folders are handled by `set`.
        for entry in std::fs::read_dir(root)? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() && !entry.file_type()?.is_symlink()
            {
                lchown(
                    entry.path(),
                    Some(accounts.core.uid),
                    Some(accounts.core.gid),
                )?;
            }
        }
        Ok(())
    }

    /// Give everything inside `path` to `amberite-core` and `group`. Data kept from an earlier
    /// install belongs to accounts that no longer exist. Links are skipped, never followed; install
    /// refuses to run while a server runs, so nothing swaps entries during the walk.
    ///
    /// With `group_writes` (`servers/`), the group also gets read and write on every entry.
    /// Minecraft writes files such as `level.dat` as 0600, so once `amberite-core` owns them the
    /// group is the only way `amberite-servers` can still open its own world.
    ///
    /// A file with more than one hard link is skipped too, and named in install's output. A
    /// mod can hard-link a file it may read, such as one in `meta/`, into its server
    /// folder (where the OS allows it, as on macOS); changing that inode here would change the
    /// shared file as well.
    fn chown_tree(
        path: &Path,
        uid: u32,
        group: u32,
        group_writes: bool,
    ) -> Result<()> {
        use std::os::unix::fs::MetadataExt;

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
            lchown(entry.path(), Some(uid), Some(group))?;
            if group_writes {
                let mode = metadata.permissions().mode() & 0o7777;
                let group_mode = if entry.file_type().is_dir() {
                    0o2070
                } else {
                    0o060
                };
                std::fs::set_permissions(
                    entry.path(),
                    std::fs::Permissions::from_mode(mode | group_mode),
                )?;
            }
        }
        Ok(())
    }

    pub fn set(
        path: &Path,
        servers: ServersAccess,
        accounts: &Accounts,
    ) -> Result<()> {
        let (group, mode) = match servers {
            ServersAccess::None => (accounts.core.gid, 0o700),
            // `servers/` itself is read only; each server's folder inside it is 2770.
            ServersAccess::ReadOnly | ServersAccess::ReadWrite => {
                (accounts.servers.gid, 0o2750)
            }
        };
        chown(path, Some(accounts.core.uid), Some(group))?;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))?;
        chown_tree(
            path,
            accounts.core.uid,
            group,
            servers == ServersAccess::ReadWrite,
        )
    }

    #[cfg(test)]
    mod tests {
        use std::os::unix::fs::PermissionsExt;

        use super::chown_tree;

        #[test]
        fn a_reinstall_leaves_server_files_open_to_the_group() {
            let dir = tempfile::tempdir().unwrap();
            let world = dir.path().join("world");
            std::fs::create_dir(&world).unwrap();
            let level = world.join("level.dat");
            std::fs::write(&level, "").unwrap();
            std::fs::set_permissions(
                &level,
                std::fs::Permissions::from_mode(0o600),
            )
            .unwrap();
            let mode = |path: &std::path::Path| {
                std::fs::metadata(path).unwrap().permissions().mode() & 0o7777
            };
            let (uid, gid) = (
                nix::unistd::getuid().as_raw(),
                nix::unistd::getgid().as_raw(),
            );
            chown_tree(dir.path(), uid, gid, false).unwrap();
            assert_eq!(mode(&level), 0o600);
            chown_tree(dir.path(), uid, gid, true).unwrap();
            assert_eq!(mode(&level), 0o660);
            assert_eq!(mode(&world) & 0o2070, 0o2070);
        }

        #[test]
        fn a_file_hard_linked_from_elsewhere_is_left_alone() {
            // `shared` stands for a file in `meta/` that a mod linked into its folder.
            let outside = tempfile::tempdir().unwrap();
            let shared = outside.path().join("shared");
            std::fs::write(&shared, "").unwrap();
            std::fs::set_permissions(
                &shared,
                std::fs::Permissions::from_mode(0o640),
            )
            .unwrap();
            let server = tempfile::tempdir().unwrap();
            std::fs::hard_link(&shared, server.path().join("linked")).unwrap();
            chown_tree(
                server.path(),
                nix::unistd::getuid().as_raw(),
                nix::unistd::getgid().as_raw(),
                true,
            )
            .unwrap();
            let mode = std::fs::metadata(&shared).unwrap().permissions().mode()
                & 0o7777;
            assert_eq!(mode, 0o640);
        }
    }
}

#[cfg(windows)]
mod platform {
    use std::{io, path::Path};

    use color_eyre::eyre::Result;

    use crate::daemon::{accounts::Accounts, paths::ServersAccess, win};

    /// Read, list, and run, for this folder and everything inside.
    const READ: &str = "0x1200a9";
    /// Read, write, and delete, without changing permissions.
    const MODIFY: &str = "0x1301bf";
    /// [`READ`] of a folder, and adding files to it.
    const ADD_FILES: &str = "0x1200ab";
    /// Read and write a file, without deleting it.
    const WRITE: &str = "0x12019f";

    /// SYSTEM, Administrators, and `amberite-core` have full control everywhere.
    fn base(accounts: &Accounts) -> String {
        format!(
            "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;{})",
            accounts.core.sid
        )
    }

    pub fn set_root(root: &Path, accounts: &Accounts) -> Result<()> {
        let sddl =
            format!("{}(A;;{READ};;;{})", base(accounts), accounts.servers.sid);
        Ok(win::set_path_permissions(root, &sddl)?)
    }

    pub fn set(
        path: &Path,
        servers: ServersAccess,
        accounts: &Accounts,
    ) -> Result<()> {
        let sid = &accounts.servers.sid;
        let extra = match servers {
            ServersAccess::None => String::new(),
            ServersAccess::ReadOnly => format!("(A;OICI;{READ};;;{sid})"),
            // List `servers/` itself; modify everything inside each server's folder.
            ServersAccess::ReadWrite => {
                format!("(A;;{READ};;;{sid})(A;OICIIO;{MODIFY};;;{sid})")
            }
        };
        Ok(win::set_path_permissions(
            path,
            &format!("{}{extra}", base(accounts)),
        )?)
    }

    fn accounts() -> io::Result<Accounts> {
        Accounts::find().map_err(io::Error::other)?.ok_or_else(|| {
            io::Error::other("the amberite-core accounts are gone")
        })
    }

    /// Let `amberite-servers` list `path`, a run folder, but not read what is in it. Whoever may read a
    /// file can also lock it.
    pub fn close_run_folder(path: &Path) -> io::Result<()> {
        let accounts = accounts()?;
        let sddl = format!(
            "{}(A;;{READ};;;{})",
            base(&accounts),
            accounts.servers.sid
        );
        win::set_path_permissions(path, &sddl)
    }

    /// Let `amberite-servers` read `path`, the folder in a run folder with what is for Java, and what is
    /// in there now or later.
    pub fn show_agent_folder(path: &Path) -> io::Result<()> {
        let accounts = accounts()?;
        let sddl = format!(
            "{}(A;OICI;{READ};;;{})",
            base(&accounts),
            accounts.servers.sid
        );
        win::set_path_permissions(path, &sddl)
    }

    /// Let `amberite-servers` add files to `path`, the folder in a run folder where Java writes. It may
    /// change its own files there and only read those of `amberite-core`.
    pub fn open_java_folder(path: &Path) -> io::Result<()> {
        let accounts = accounts()?;
        let sid = &accounts.servers.sid;
        // `CO` stands for whoever creates a file.
        let sddl = format!(
            "{}(A;;{ADD_FILES};;;{sid})(A;OIIO;{READ};;;{sid})(A;OIIO;{MODIFY};;;CO)",
            base(&accounts)
        );
        win::set_path_permissions(path, &sddl)
    }

    /// Let `amberite-servers` write `path`, a file of `amberite-core` in a run folder.
    pub fn open_output(path: &Path) -> io::Result<()> {
        let accounts = accounts()?;
        let sddl = format!(
            "{}(A;;{WRITE};;;{})",
            base(&accounts),
            accounts.servers.sid
        );
        win::set_path_permissions(path, &sddl)
    }
}
