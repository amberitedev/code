//! An instance's types as the contract has them.

use crate::{ContentSourceKind as Source, ProjectType as Kind};

rsfx::import!({
    ContentSourceKind, InstanceKind, ProjectType
} from "@amberite/contracts/engine");

impl From<&crate::InstanceKind> for InstanceKind {
    fn from(kind: &crate::InstanceKind) -> Self {
        match kind {
            crate::InstanceKind::Client(_) => Self::Client {},
            crate::InstanceKind::Server(_) => Self::Server {},
        }
    }
}

impl From<Kind> for ProjectType {
    fn from(kind: Kind) -> Self {
        match kind {
            Kind::Mod => Self::Mod,
            Kind::DataPack => Self::Datapack,
            Kind::ResourcePack => Self::Resourcepack,
            Kind::ShaderPack => Self::Shaderpack,
            Kind::Plugin => Self::Plugin,
        }
    }
}

impl From<Source> for ContentSourceKind {
    fn from(kind: Source) -> Self {
        match kind {
            Source::Local => Self::Local,
            Source::ModrinthModpack => Self::ModrinthModpack,
            Source::ServerProject => Self::ServerProject,
            Source::ModrinthHosting => Self::ModrinthHosting,
            Source::ImportedModpack => Self::ImportedModpack,
            Source::SharedInstance => Self::SharedInstance,
        }
    }
}
