//! What installing a modpack would make, read from a file on this desktop, so a Core never serves it.

use std::path::PathBuf;

use contracts::Json;
use engine::{
    data::{InstanceLink as CoreInstanceLink, ModLoader},
    pack::install_from::{CreatePackInstance, CreatePackLocation},
};
use serde::{Deserialize, Serialize};

contracts::endpoints! {
    group localInstalls;

    /// What installing the modpack would make, without installing it.
    PreviewModpack: Post "/app/install/modpack-preview", None, (), (), Json<CreatePackLocation> => Json<InstallModpackPreview>;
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
}
