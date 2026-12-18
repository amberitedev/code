//! What the App does on its own desktop: shortcuts.

use std::path::PathBuf;

use contracts::Json;
use serde::{Deserialize, Serialize};

contracts::endpoints! {
    group desktop;

    /// Writes a desktop shortcut that launches an instance, and returns where it went: the path
    /// gains the platform's shortcut extension.
    CreateShortcut: Post "/app/shortcuts", None, (), (), Json<NewShortcut> => Json<PathBuf>;
}

/// Launches into `server` or `singleplayer_world` when one is given.
#[derive(Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct NewShortcut {
    pub instance_name: String,
    pub instance_id: String,
    pub output_path: PathBuf,
    pub server: Option<String>,
    pub singleplayer_world: Option<String>,
}
