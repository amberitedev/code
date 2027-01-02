use std::path::PathBuf;

/// The folders the parts of an instance work in.
#[derive(Clone, Debug)]
pub struct InstanceFolders {
    /// Holds each instance's folder.
    pub instances: PathBuf,
    pub store: PathBuf,
    pub synced_options: PathBuf,
    /// Files on their way into an instance.
    pub staging: PathBuf,
    /// Holds what [`private`](Self::private) returns.
    pub private: PathBuf,
    /// Holds what [`run`](Self::run) returns.
    pub runs: PathBuf,
}

impl InstanceFolders {
    pub fn content_store(&self) -> PathBuf {
        self.store.join("content")
    }

    /// An instance's own home, app data and temporary files, which no other instance reaches.
    ///
    /// This must not be used by the launcher, since anything in it can be tampered
    /// with by the game.
    pub fn private(&self, instance_id: &str) -> PathBuf {
        self.private.join(folder_name(instance_id))
    }

    /// Where copal-run keeps what it needs to find the instance's game again, and what it printed.
    pub fn run(&self, instance_id: &str) -> PathBuf {
        self.runs.join(folder_name(instance_id))
    }

    /// What the sandbox refused the instance's game. Beside the run folder, as the game gets parts of
    /// that.
    pub fn blocked_file(&self, instance_id: &str) -> PathBuf {
        self.run(instance_id).with_added_extension("blocked.json")
    }
}

/// An ID such as `local:<uuid>` can't be a folder name on Windows, and removing the instance deletes
/// this folder, so it is never the one above.
pub fn folder_name(instance_id: &str) -> String {
    let name = instance_id
        .replace(|letter: char| !letter.is_ascii_alphanumeric(), "-");
    format!("instance-{name}")
}
