//! Conversions of the engine's types that every part of the contract shares.

use rsfx::import;
use rsfx::schema::JsonCodec;
use serde::Serialize;
use serde::de::DeserializeOwned;

pub(super) use crate::failure::{cause, die, fail};

import!({ ModLoader, ProjectType, ReleaseChannel } from "@amberite/contracts/engine");

pub fn loader(loader: ::instances::ModLoader) -> ModLoader {
    use ::instances::ModLoader as Loader;
    match loader {
        Loader::Vanilla => ModLoader::Vanilla,
        Loader::Forge => ModLoader::Forge,
        Loader::Fabric => ModLoader::Fabric,
        Loader::Quilt => ModLoader::Quilt,
        Loader::NeoForge => ModLoader::Neoforge,
        Loader::Paper => ModLoader::Paper,
    }
}

pub fn to_engine_loader(loader: ModLoader) -> ::instances::ModLoader {
    use ::instances::ModLoader as Loader;
    match loader {
        ModLoader::Vanilla => Loader::Vanilla,
        ModLoader::Forge => Loader::Forge,
        ModLoader::Fabric => Loader::Fabric,
        ModLoader::Quilt => Loader::Quilt,
        ModLoader::Neoforge => Loader::NeoForge,
        ModLoader::Paper => Loader::Paper,
    }
}

pub fn release_channel(channel: ::instances::ReleaseChannel) -> ReleaseChannel {
    use ::instances::ReleaseChannel as Channel;
    match channel {
        Channel::Release => ReleaseChannel::Release,
        Channel::Beta => ReleaseChannel::Beta,
        Channel::Alpha => ReleaseChannel::Alpha,
    }
}

pub fn to_engine_release_channel(
    channel: ReleaseChannel,
) -> ::instances::ReleaseChannel {
    use ::instances::ReleaseChannel as Channel;
    match channel {
        ReleaseChannel::Release => Channel::Release,
        ReleaseChannel::Beta => Channel::Beta,
        ReleaseChannel::Alpha => Channel::Alpha,
    }
}

pub(super) fn to_engine_project_type(
    kind: ProjectType,
) -> ::instances::ProjectType {
    use ::instances::ProjectType as Kind;
    match kind {
        ProjectType::Mod => Kind::Mod,
        ProjectType::Datapack => Kind::DataPack,
        ProjectType::Resourcepack => Kind::ResourcePack,
        ProjectType::Shaderpack => Kind::ShaderPack,
        ProjectType::Plugin => Kind::Plugin,
    }
}

/// Moves an engine value into the contract's copy of the same JSON shape, such as a Modrinth API
/// type the engine caches as Modrinth sends it.
pub(super) fn to_wire<T: Serialize, U: JsonCodec>(
    value: &T,
) -> Result<U, super::EngineError> {
    let json = serde_json::to_value(value)
        .map_err(|error| super::failed(error.into()))?;
    U::from_json(json).map_err(|error| super::failed(error.into()))
}

/// [`to_wire`]'s way back.
pub(super) fn from_wire<T: JsonCodec, U: DeserializeOwned>(
    value: &T,
) -> Result<U, super::EngineError> {
    serde_json::from_value(value.to_json())
        .map_err(|error| super::failed(error.into()))
}

/// The typed problem an engine call attached to its error, if it did.
pub(super) fn problem<P: Copy + std::error::Error + Send + Sync + 'static>(
    error: &crate::Error,
) -> Option<P> {
    error.downcast_ref::<P>().copied()
}
