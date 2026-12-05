//! Launch settings the App and instances share.

use serde::{Deserialize, Serialize};

/// Minecraft memory settings
#[derive(Serialize, Deserialize, Debug, Clone, Copy)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct MemorySettings {
    pub maximum: u32,
}

/// Game window size
#[derive(Serialize, Deserialize, Debug, Clone, Copy)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct WindowSize(pub u16, pub u16);

/// Game initialization hooks
#[derive(Serialize, Deserialize, Debug, Clone, Default)]
#[serde_with::serde_as]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct Hooks {
    #[serde_as(as = "serde_with::NoneAsEmptyString")]
    #[cfg_attr(feature = "export-ts", ts(as = "String"))]
    pub pre_launch: Option<String>,
    #[serde_as(as = "serde_with::NoneAsEmptyString")]
    #[cfg_attr(feature = "export-ts", ts(as = "String"))]
    pub wrapper: Option<String>,
    #[serde_as(as = "serde_with::NoneAsEmptyString")]
    #[cfg_attr(feature = "export-ts", ts(as = "String"))]
    pub post_exit: Option<String>,
}

/// When to run instances inside the sandbox
#[derive(
    Serialize, Deserialize, Debug, Clone, Copy, Default, PartialEq, Eq,
)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub enum SandboxMode {
    #[default]
    Never,
    Unrecognized,
    Always,
}

/// Sandbox mode and the extra access granted to sandboxed instances
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(default)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct SandboxSettings {
    pub mode: SandboxMode,
    pub allow_network: bool,
    pub allow_downloads: bool,
    pub allow_documents: bool,
    pub extra_paths: Vec<String>,
}

/// Per-instance sandbox overrides; [`None`] fields use the app defaults
#[derive(Serialize, Deserialize, Debug, Clone, Default, PartialEq, Eq)]
#[serde(default)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct SandboxOverrides {
    pub mode: Option<SandboxMode>,
    pub allow_network: Option<bool>,
    pub allow_downloads: Option<bool>,
    pub allow_documents: Option<bool>,
    pub extra_paths: Option<Vec<String>>,
}

impl SandboxOverrides {
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    pub fn apply(&self, defaults: SandboxSettings) -> SandboxSettings {
        SandboxSettings {
            mode: self.mode.unwrap_or(defaults.mode),
            allow_network: self.allow_network.unwrap_or(defaults.allow_network),
            allow_downloads: self
                .allow_downloads
                .unwrap_or(defaults.allow_downloads),
            allow_documents: self
                .allow_documents
                .unwrap_or(defaults.allow_documents),
            extra_paths: self
                .extra_paths
                .clone()
                .unwrap_or(defaults.extra_paths),
        }
    }
}

impl Default for SandboxSettings {
    fn default() -> Self {
        Self {
            mode: SandboxMode::default(),
            allow_network: true,
            allow_downloads: true,
            allow_documents: false,
            extra_paths: Vec::new(),
        }
    }
}
