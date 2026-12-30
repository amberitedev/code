//! Where the files every instance shares are kept.

use std::path::{Path, PathBuf};

use crate::meta::util::Sha1;

/// The folder that holds Minecraft, its libraries and its assets, once for every instance.
#[derive(Clone, Debug)]
pub struct Folders(PathBuf);

impl Folders {
    pub fn new(folder: impl Into<PathBuf>) -> Self {
        Self(folder.into())
    }

    pub fn root(&self) -> &Path {
        &self.0
    }

    pub fn version(&self, version: &str) -> PathBuf {
        self.0.join("versions").join(version)
    }

    pub fn client_jar(&self, version: &str) -> PathBuf {
        self.version(version).join(format!("{version}.jar"))
    }

    /// Mojang's server jar, which every loader on `game_version` shares.
    pub fn server_jar(&self, game_version: &str) -> PathBuf {
        self.version(game_version).join("server.jar")
    }

    pub fn paper_jar(&self, game_version: &str, build: &str) -> PathBuf {
        let name = format!("paper-{game_version}-{build}.jar");
        self.0.join("paper").join(name)
    }

    pub fn libraries(&self) -> PathBuf {
        self.0.join("libraries")
    }

    /// The native code `version` unpacks from its libraries.
    pub fn natives(&self, version: &str) -> PathBuf {
        self.0.join("natives").join(version)
    }

    pub fn asset_index(&self, id: &str) -> PathBuf {
        self.0.join("assets/indexes").join(format!("{id}.json"))
    }

    pub fn asset(&self, hash: Sha1) -> PathBuf {
        let hash = hash.to_string();
        self.0.join("assets/objects").join(&hash[..2]).join(&hash)
    }

    /// Where versions before 1.7 look for the asset `name`.
    pub fn legacy_asset(&self, name: &str) -> PathBuf {
        self.0.join("resources").join(name)
    }

    pub fn log_config(&self, id: &str) -> PathBuf {
        self.0.join("log_configs").join(id)
    }
}
