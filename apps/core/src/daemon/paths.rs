//! The data folder. Its layout is the isolation story: Core runs as the `amberite-core` OS account
//! and every server and custom Java runs as `amberite-servers`, which may touch only what
//! [`FOLDERS`] grants it. `core-cli setup` creates the folders with these permissions (see
//! `daemon::folders`); nothing else may put a file Core trusts somewhere `amberite-servers` can
//! write.
//!
//! The data folder itself is owned by `amberite-core` and only listable by others. Besides the
//! folders it holds `config.toml` and, on Linux and macOS, `core.sock`, the local socket, and on
//! Linux `bwrap` (see `daemon::sandbox`).

use std::path::{Path, PathBuf};

/// What the `amberite-servers` account may do with a folder. The `amberite-core` account owns every
/// folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServersAccess {
    None,
    ReadOnly,
    ReadWrite,
}

/// One top-level folder of the data folder.
pub struct Folder {
    pub name: &'static str,
    pub servers: ServersAccess,
    #[allow(dead_code)] // Documents the table; nothing reads it.
    pub holds: &'static str,
}

/// Every top-level folder. `runs/` and `servers/` hold one folder per server, which inherits the
/// access of its parent.
pub const FOLDERS: [Folder; 10] = [
    Folder {
        name: "db",
        servers: ServersAccess::None,
        holds: "database, sessions, Core's backend key, TLS key",
    },
    Folder {
        name: "backups",
        servers: ServersAccess::None,
        holds: "every backup",
    },
    Folder {
        name: "versions",
        servers: ServersAccess::None,
        holds: "installed Core versions",
    },
    Folder {
        name: "runs",
        servers: ServersAccess::ReadOnly,
        holds: "per server: what copal-run keeps about its last run, its output included, and staged packs",
    },
    Folder {
        name: "store",
        servers: ServersAccess::None,
        holds: "encrypted shared files of the pool. See `store`",
    },
    Folder {
        name: "engine",
        servers: ServersAccess::None,
        holds: "the engine's database, store and caches",
    },
    Folder {
        name: "logs",
        servers: ServersAccess::None,
        holds: "Core's own rotating log",
    },
    Folder {
        name: "servers",
        servers: ServersAccess::ReadWrite,
        holds: "per server: world, mods, config. A mod can write here, and in the `java` folder of its own run folder",
    },
    Folder {
        name: "meta",
        servers: ServersAccess::ReadOnly,
        holds: "the engine's game files: server jars, libraries, loaders, Java runtimes",
    },
    Folder {
        name: "sandbox",
        servers: ServersAccess::None,
        holds: "Windows, per sandbox: its home and temporary files",
    },
];

/// Paths inside one data folder. Build every path through here so the layout stays in one place.
#[derive(Debug, Clone)]
pub struct Paths {
    root: PathBuf,
}

impl Paths {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The optional settings file. See `daemon::config`.
    pub fn config_file(&self) -> PathBuf {
        self.root.join("config.toml")
    }

    pub fn database(&self) -> PathBuf {
        self.root.join("db").join("core.db")
    }

    /// The self-signed certificate the App pins, and its key.
    pub fn tls_cert(&self) -> PathBuf {
        self.root.join("db").join("tls-cert.der")
    }

    pub fn tls_key(&self) -> PathBuf {
        self.root.join("db").join("tls-key.der")
    }

    pub fn backups(&self) -> PathBuf {
        self.root.join("backups")
    }

    /// One backup's zip.
    pub fn backup(&self, server_id: &str, backup_id: &str) -> PathBuf {
        self.backups()
            .join(server_id)
            .join(format!("{backup_id}.zip"))
    }

    /// Installed Core versions, one folder each. See `update::versions`.
    pub fn versions(&self) -> PathBuf {
        self.root.join("versions")
    }

    /// Which version the launcher runs. See `update::versions::State`.
    pub fn version_state(&self) -> PathBuf {
        self.versions().join("state.json")
    }

    /// Held by the launcher for as long as it runs. See `update::launcher`.
    pub fn launcher_lock(&self) -> PathBuf {
        self.versions().join("launcher.lock")
    }

    /// One installed version's folder. `version` is a parsed semver version, so it is a plain
    /// folder name.
    pub fn version(&self, version: &str) -> PathBuf {
        self.versions().join(version)
    }

    /// The database as it was before the last update migrated it, kept for a rollback.
    pub fn database_before_update(&self) -> PathBuf {
        self.root.join("db").join("before-update")
    }

    /// Holds the lock that keeps a second Core off this data folder.
    pub fn core_lock(&self) -> PathBuf {
        self.root.join("db").join("core.lock")
    }

    /// What `core-cli setup` recorded. See `daemon::install::InstallRecord`.
    pub fn install_record(&self) -> PathBuf {
        self.root.join("db").join("install.toml")
    }

    /// Where the CLI reaches Core: a Unix socket in the data folder, or on Windows a named pipe
    /// whose name comes from the data folder, so Cores on different data folders never collide.
    pub fn local_socket(&self) -> PathBuf {
        if !cfg!(windows) {
            return self.root.join("core.sock");
        }
        use sha2::{Digest, Sha256};
        let root = std::path::absolute(&self.root)
            .unwrap_or_else(|_| self.root.clone());
        let hash =
            Sha256::digest(root.to_string_lossy().to_lowercase().as_bytes());
        PathBuf::from(format!(
            r"\\.\pipe\amberite-core-{}",
            hex::encode(&hash[..6])
        ))
    }

    /// What Core keeps about one server's runs and changes. The server can only read it.
    pub fn run(&self, server_id: &str) -> PathBuf {
        self.root.join("runs").join(server_id)
    }

    /// The run folder copal-run uses for one server: how to reach it while it runs, what it prints,
    /// and how it ended. The server only writes in the `java` folder in it.
    pub fn minecraft(&self, server_id: &str) -> PathBuf {
        self.run(server_id).join("minecraft")
    }

    /// What the server ran before the version it is changing to. See `servers::platform`.
    pub fn platform_before(&self, server_id: &str) -> PathBuf {
        self.run(server_id).join("platform-before.json")
    }

    /// Downloads for a pack install, kept out of the server folder until all of them arrived.
    pub fn staging(&self, server_id: &str) -> PathBuf {
        self.run(server_id).join("staging")
    }

    pub fn logs(&self) -> PathBuf {
        self.root.join("logs")
    }

    /// The store's own folder. See `sharing_storage`.
    pub fn store(&self) -> PathBuf {
        self.root.join("store")
    }

    /// The engine's own data. Its instances are the [`Self::servers`].
    pub fn engine(&self) -> PathBuf {
        self.root.join("engine")
    }

    pub fn servers(&self) -> PathBuf {
        self.root.join("servers")
    }

    /// One server's folder, where `amberite-servers` can write anything.
    pub fn server(&self, server_id: &str) -> PathBuf {
        self.servers().join(server_id)
    }

    /// The engine's game files, which every server runs from.
    pub fn meta(&self) -> PathBuf {
        self.root.join("meta")
    }

    /// What one sandbox keeps outside the folders it is given. See `daemon::sandbox`.
    pub fn sandbox(&self, label: &str) -> PathBuf {
        self.root.join("sandbox").join(label)
    }

    /// The Bubblewrap this Core brings. An AppArmor profile names this path.
    pub fn bubblewrap(&self) -> PathBuf {
        self.root.join("bwrap")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_path_is_inside_a_listed_folder() {
        let paths = Paths::new("data");
        let used = [
            paths.database(),
            paths.tls_cert(),
            paths.tls_key(),
            paths.backups(),
            paths.backup("a", "b"),
            paths.versions(),
            paths.version_state(),
            paths.launcher_lock(),
            paths.version("1.0.0"),
            paths.database_before_update(),
            paths.core_lock(),
            paths.install_record(),
            paths.run("a"),
            paths.minecraft("a"),
            paths.staging("a"),
            paths.logs(),
            paths.store(),
            paths.engine(),
            paths.server("a"),
            paths.meta(),
            paths.sandbox("a"),
        ];
        for path in used {
            let top = path.strip_prefix("data").unwrap().components().next();
            let top = top.unwrap().as_os_str().to_str().unwrap();
            assert!(
                FOLDERS.iter().any(|folder| folder.name == top),
                "{} is not in a listed folder",
                path.display()
            );
        }
    }

    #[test]
    fn sockets_differ_per_data_folder() {
        let one = Paths::new("one");
        let two = Paths::new("two");
        assert_ne!(one.local_socket(), two.local_socket());
    }
}
