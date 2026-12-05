use std::path::PathBuf;

use contracts::{Empty, Json};

use crate::settings::Settings;

contracts::endpoints! {
    group settings;

    GetSettings: Get "/app/settings", None, (), (), Empty => Json<Settings>;
    /// Replaces every setting.
    SetSettings: Put "/app/settings", None, (), (), Json<Settings> => Empty;
    /// Keeps the previous data folder after a move failed. It answers while the engine cannot start.
    CancelDirectoryChange: Delete "/app/settings/directory-change", None, (), (), Empty => Empty;
    /// The data folder the App uses when settings name no other. It answers while the engine cannot start.
    GetDefaultAppDirectory: Get "/app/settings/default-directory", None, (), (), Empty => Json<PathBuf>;
    /// Why instances cannot run sandboxed on this computer, or `null` when they can.
    GetSandboxUnavailableReason: Get "/app/settings/sandbox-unavailable-reason", None, (), (), Empty => Json<Option<String>>;
}
