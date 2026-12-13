use crate::api::pack::import::ImportLauncherType;
use crate::api::pack::install_from::CreatePackInstance;
use crate::state::{IconConfig, InstanceLink, ModLoader, SharedInstanceRole};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub type InstallModpackPreview = CreatePackInstance;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct ContentUpdateSelection {
    pub project_path: String,
    pub version_id: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct InstallPostInstallEdit {
    pub name: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "serde_with::rust::double_option"
    )]
    pub icon_path: Option<Option<String>>,
    pub link: Option<InstanceLink>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SharedInstanceLinkedServer {
    pub domain: String,
    pub region: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SharedInstanceInstallData {
    #[serde(default)]
    pub linked_server: Option<SharedInstanceLinkedServer>,
    pub shared_instance_id: String,
    #[serde(default)]
    pub role: SharedInstanceRole,
    #[serde(default)]
    pub restored_from_remote: bool,
    pub manager_id: Option<String>,
    #[serde(default)]
    pub server_manager_name: Option<String>,
    #[serde(default)]
    pub server_manager_icon_url: Option<String>,
    #[serde(default)]
    pub instance_icon_url: Option<String>,
    #[serde(default)]
    pub instance_icon_config: Option<IconConfig>,
    #[serde(default)]
    pub linked_user_id: Option<String>,
    pub name: String,
    pub version: i32,
    pub modrinth_ids: Vec<String>,
    #[serde(default)]
    pub removed_files: Vec<RemovedFile>,
    #[serde(default)]
    pub external_files: Vec<SharedInstanceExternalFileData>,
    /// Config files the applied version shared that this one no longer does.
    #[serde(default)]
    pub removed_config_files: Vec<SharedInstanceRemovedConfig>,
    pub modpack: Option<SharedInstanceInstallModpack>,
    pub game_version: String,
    pub loader: ModLoader,
    pub loader_version: Option<String>,
    /// The version's whole manifest, which a member keeps once it applied the version.
    #[serde(default)]
    pub applied_files: Vec<ExternalFile>,
    /// An owner's restore: what the share carried at the last push or carries in the restored
    /// version, which the restore may replace (`sharing_client::history::restore`). `None` for a
    /// member's install or update.
    #[serde(default)]
    pub restore: Option<
        sharing_client::history::restore::Carried<(
            crate::state::ProjectType,
            String,
        )>,
    >,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SharedInstanceExternalFileData {
    pub file_name: String,
    pub file_type: String,
    pub url: String,
    pub file_size: u64,
    #[serde(default)]
    pub sha1: Option<String>,
    /// Set when the file lives in the shared file pool, which replaces `url`.
    #[serde(default)]
    pub(crate) pool: Option<crate::self_hosted::pool::PoolFile>,
    /// Set when an owner restores the file from their history: its saved copy, which replaces
    /// `pool`.
    #[serde(default)]
    pub(crate) local: Option<PathBuf>,
}

/// A config file that left the share, as the member's applied version sent it. The update
/// deletes the member's copy while it is still exactly this file, and keeps one they edited.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SharedInstanceRemovedConfig {
    pub file_name: String,
    pub file_size: u64,
    pub sha1: String,
}

rsfx::import!({ ExternalFile, RemovedFile } from "@amberite/contracts/backend");

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SharedInstanceInstallModpack {
    pub project_id: String,
    pub version_id: String,
    pub title: String,
    pub icon_url: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum InstallPhaseId {
    PreparingInstance,
    ResolvingPack,
    DownloadingPackFile,
    ReadingPackManifest,
    DownloadingContent,
    ExtractingOverrides,
    ResolvingMinecraft,
    ResolvingLoader,
    PreparingJava,
    DownloadingMinecraft,
    RunningLoaderProcessors,
    Finalizing,
    RollingBack,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct InstallProgress {
    pub current: u64,
    pub total: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "export-ts", ts(optional))]
    pub secondary: Option<InstallProgressSecondary>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct InstallProgressSecondary {
    pub current: u64,
    pub total: u64,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum InstallJavaStep {
    Resolving,
    FetchingMetadata,
    Downloading,
    Extracting,
    Validating,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(tag = "type", rename_all = "snake_case")]
#[cfg_attr(feature = "export-ts", ts(tag = "type", rename_all = "snake_case"))]
pub enum InstallPhaseDetails {
    Empty,
    Instance {
        name: String,
    },
    Minecraft {
        game_version: String,
        loader: ModLoader,
    },
    Java {
        major_version: u32,
        step: InstallJavaStep,
    },
    Modpack {
        project_id: Option<String>,
        version_id: Option<String>,
        title: Option<String>,
    },
    Import {
        launcher_type: ImportLauncherType,
        instance_folder: String,
    },
}
