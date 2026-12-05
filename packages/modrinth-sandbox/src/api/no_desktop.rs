//! Amberite: stands in for `desktop` in a build without `os-sandbox`. No sandboxed game can
//! run in such a build, so nothing calls these.

use std::path::PathBuf;

use url::Url;

use crate::SandboxHandle;

pub struct OpenFileDialogFilter {
    pub user_friendly_name: String,
    pub extension: String,
}

#[derive(Default)]
pub struct OpenFileDialogArgs {
    pub title: Option<String>,
    pub accept_label: Option<String>,
    pub save: bool,
    pub multiple: bool,
    pub directory: bool,
    pub filters: Vec<OpenFileDialogFilter>,
    pub default_location: Option<PathBuf>,
}

pub async fn open_url(_url: Url, _sandbox_handle: Option<SandboxHandle>) {}

pub async fn open_dir(_path: PathBuf) {}

pub async fn launch_file_safe(_path: PathBuf, _sandbox_handle: SandboxHandle) {}

pub async fn open_file_dialog(
    _args: OpenFileDialogArgs,
) -> anyhow::Result<Vec<PathBuf>> {
    anyhow::bail!("this build has no desktop dialogs")
}
