//! Installs that read a file on this desktop, a modpack or an icon, so a Core never serves them.

use std::path::PathBuf;

use anyhow::Context;
use contracts::Json;
use engine::{
    ErrorKind,
    data::{IconConfig, InstanceLink as CoreInstanceLink, ModLoader},
    install::InstallJobSnapshot,
    pack::install_from::{CreatePackInstance, CreatePackLocation},
};
use serde::{Deserialize, Serialize};

use super::IdParams;

contracts::endpoints! {
    group localInstalls;

    /// What installing the modpack would make, without installing it.
    PreviewModpack: Post "/app/install/modpack-preview", None, (), (), Json<CreatePackLocation> => Json<InstallModpackPreview>;
    CreateInstance: Post "/app/install/instances", None, (), (), Json<InstallCreateInstanceRequest> => Json<InstallJobSnapshot>;
    CreateModpackInstance: Post "/app/install/modpack-instances", None, (), (), Json<PackInstall> => Json<InstallJobSnapshot>;
    /// Replaces the instance's loader and content with the modpack's.
    InstallPackToInstance: Post "/app/install/instances/{id}/pack", None, IdParams, (), Json<PackInstall> => Json<InstallJobSnapshot>;
}

#[derive(Serialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct InstallModpackPreview {
    pub name: String,
    pub game_version: String,
    pub modloader: ModLoader,
    pub loader_version: Option<String>,
    pub icon: Option<PathBuf>,
    pub icon_url: Option<String>,
    pub link: Option<InstanceLink>,
    /// Modrinth does not know the file.
    pub unknown_file: bool,
    pub external_files_in_modpack: Vec<String>,
}

impl From<CreatePackInstance> for InstallModpackPreview {
    fn from(pack: CreatePackInstance) -> Self {
        Self {
            name: pack.name,
            game_version: pack.game_version,
            modloader: pack.modloader,
            loader_version: pack.loader_version,
            icon: pack.icon,
            icon_url: pack.icon_url,
            link: pack.link.and_then(InstanceLink::from_core),
            unknown_file: pack.unknown_file,
            external_files_in_modpack: pack.external_files_in_modpack,
        }
    }
}

#[derive(Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct InstallCreateInstanceRequest {
    pub name: String,
    pub game_version: String,
    pub loader: ModLoader,
    pub loader_version: Option<String>,
    pub icon_path: Option<String>,
    #[cfg_attr(feature = "export-ts", ts(optional = nullable))]
    pub icon_config: Option<IconConfig>,
    #[cfg_attr(feature = "export-ts", ts(optional = nullable))]
    pub link: Option<InstanceLink>,
}

#[derive(Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PackInstall {
    pub location: CreatePackLocation,
    #[cfg_attr(feature = "export-ts", ts(optional = nullable))]
    pub post_install_edit: Option<InstallPostInstallEdit>,
}

/// Applied to the instance once the modpack is installed.
#[derive(Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct InstallPostInstallEdit {
    #[cfg_attr(feature = "export-ts", ts(optional = nullable))]
    pub name: Option<String>,
    /// Absent keeps the pack's icon; `null` removes it.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "serde_with::rust::double_option"
    )]
    #[cfg_attr(
        feature = "export-ts",
        ts(as = "Option<Option<String>>", optional)
    )]
    pub icon_path: Option<Option<String>>,
    #[cfg_attr(feature = "export-ts", ts(optional = nullable))]
    pub link: Option<InstanceLink>,
}

impl InstallPostInstallEdit {
    pub fn into_core(
        self,
    ) -> engine::Result<engine::install::InstallPostInstallEdit> {
        Ok(engine::install::InstallPostInstallEdit {
            name: self.name,
            icon_path: self.icon_path,
            link: self.link.map(InstanceLink::into_core).transpose()?,
        })
    }
}

/// How the old local API spelled an instance's link.
#[derive(Serialize, Deserialize, Debug, Clone)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum InstanceLink {
    ModrinthModpack {
        project_id: String,
        version_id: String,
    },
    ServerProject {
        project_id: String,
    },
    ServerProjectModpack {
        server_project_id: String,
        content_project_id: Option<String>,
        content_version_id: String,
        project_id: Option<String>,
        version_id: Option<String>,
    },
    ImportedModpack {
        project_id: Option<String>,
        version_id: Option<String>,
        name: Option<String>,
        version_number: Option<String>,
        filename: Option<String>,
    },
    ModrinthHosting {
        server_id: String,
        instance_ids: Vec<String>,
        active_instance_id: Option<String>,
    },
    SharedInstance {
        modpack_project_id: Option<String>,
        modpack_version_id: Option<String>,
    },
}

impl InstanceLink {
    pub fn from_core(link: CoreInstanceLink) -> Option<Self> {
        match link {
            CoreInstanceLink::Unmanaged => None,
            CoreInstanceLink::ModrinthModpack {
                project_id,
                version_id,
            } => Some(Self::ModrinthModpack {
                project_id,
                version_id,
            }),
            CoreInstanceLink::ServerProject { project_id } => {
                Some(Self::ServerProject { project_id })
            }
            CoreInstanceLink::ServerProjectModpack {
                server_project_id,
                content_project_id,
                content_version_id,
            } => Some(Self::ServerProjectModpack {
                project_id: Some(server_project_id.clone()),
                version_id: Some(content_version_id.clone()),
                server_project_id,
                content_project_id: Some(content_project_id),
                content_version_id,
            }),
            CoreInstanceLink::ImportedModpack {
                project_id,
                version_id,
                name,
                version_number,
                filename,
            } => Some(Self::ImportedModpack {
                project_id,
                version_id,
                name,
                version_number,
                filename,
            }),
            CoreInstanceLink::ModrinthHosting {
                server_id,
                instance_ids,
                active_instance_id,
            } => Some(Self::ModrinthHosting {
                server_id: server_id.to_string(),
                instance_ids: instance_ids
                    .into_iter()
                    .map(|id| id.to_string())
                    .collect(),
                active_instance_id: active_instance_id.map(|id| id.to_string()),
            }),
            CoreInstanceLink::SharedInstance {
                modpack_project_id,
                modpack_version_id,
            } => Some(Self::SharedInstance {
                modpack_project_id,
                modpack_version_id,
            }),
        }
    }

    pub fn into_core(self) -> engine::Result<CoreInstanceLink> {
        match self {
            Self::ModrinthModpack {
                project_id,
                version_id,
            } => Ok(CoreInstanceLink::ModrinthModpack {
                project_id,
                version_id,
            }),
            Self::ServerProject { project_id } => {
                Ok(CoreInstanceLink::ServerProject { project_id })
            }
            Self::ServerProjectModpack {
                server_project_id,
                content_project_id,
                content_version_id,
                ..
            } => Ok(CoreInstanceLink::ServerProjectModpack {
                server_project_id,
                content_project_id: content_project_id.unwrap_or_default(),
                content_version_id,
            }),
            Self::ImportedModpack {
                project_id,
                version_id,
                name,
                version_number,
                filename,
            } => Ok(CoreInstanceLink::ImportedModpack {
                project_id,
                version_id,
                name,
                version_number,
                filename,
            }),
            Self::ModrinthHosting {
                server_id,
                instance_ids,
                active_instance_id,
            } => Ok(CoreInstanceLink::ModrinthHosting {
                server_id: server_id.parse().context(ErrorKind::InputError(
                    "invalid server id".to_string(),
                ))?,
                instance_ids: instance_ids
                    .into_iter()
                    .map(|id| {
                        id.parse().context(ErrorKind::InputError(
                            "invalid hosted instance id".to_string(),
                        ))
                    })
                    .collect::<anyhow::Result<Vec<_>>>()?,
                active_instance_id: active_instance_id
                    .map(|id| {
                        id.parse().context(ErrorKind::InputError(
                            "invalid active instance id".to_string(),
                        ))
                    })
                    .transpose()?,
            }),
            Self::SharedInstance {
                modpack_project_id,
                modpack_version_id,
            } => Ok(CoreInstanceLink::SharedInstance {
                modpack_project_id,
                modpack_version_id,
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::PackInstall;

    #[test]
    fn a_pack_install_keeps_or_clears_the_icon() {
        for (edit, icon_path) in [
            (json!({}), None),
            (json!({ "iconPath": null }), Some(None)),
            (
                json!({ "iconPath": "icon.png" }),
                Some(Some("icon.png".into())),
            ),
        ] {
            let install: PackInstall = serde_json::from_value(json!({
                "location": { "type": "fromFile", "path": "pack.mrpack" },
                "postInstallEdit": edit,
            }))
            .unwrap();
            assert_eq!(install.post_install_edit.unwrap().icon_path, icon_path);
        }
    }
}
