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
        // An ID such as `local:<uuid>` can't be a folder name on Windows, and removing the instance
        // deletes this folder, so it is never the one above.
        let name = instance_id
            .replace(|letter: char| !letter.is_ascii_alphanumeric(), "-");
        self.private.join(format!("instance-{name}"))
    }
}
