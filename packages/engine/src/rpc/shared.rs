//! Conversions of the engine's types that every part of the contract shares.

use std::fmt::Display;

use rsfx::import;
use rsfx::rpc::Failure;
use rsfx::schema::{self, Json, JsonCodec, Schema};
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::state;

import!({ ModLoader, ProjectType, ReleaseChannel } from "@amberite/contracts/engine");

pub(super) fn loader(loader: state::ModLoader) -> ModLoader {
    use state::ModLoader as Loader;
    match loader {
        Loader::Vanilla => ModLoader::Vanilla,
        Loader::Forge => ModLoader::Forge,
        Loader::Fabric => ModLoader::Fabric,
        Loader::Quilt => ModLoader::Quilt,
        Loader::NeoForge => ModLoader::Neoforge,
        Loader::Paper => ModLoader::Paper,
    }
}

pub(super) fn to_engine_loader(loader: ModLoader) -> state::ModLoader {
    use state::ModLoader as Loader;
    match loader {
        ModLoader::Vanilla => Loader::Vanilla,
        ModLoader::Forge => Loader::Forge,
        ModLoader::Fabric => Loader::Fabric,
        ModLoader::Quilt => Loader::Quilt,
        ModLoader::Neoforge => Loader::NeoForge,
        ModLoader::Paper => Loader::Paper,
    }
}

pub(super) fn release_channel(
    channel: state::ReleaseChannel,
) -> ReleaseChannel {
    use state::ReleaseChannel as Channel;
    match channel {
        Channel::Release => ReleaseChannel::Release,
        Channel::Beta => ReleaseChannel::Beta,
        Channel::Alpha => ReleaseChannel::Alpha,
    }
}

pub(super) fn to_engine_release_channel(
    channel: ReleaseChannel,
) -> state::ReleaseChannel {
    use state::ReleaseChannel as Channel;
    match channel {
        ReleaseChannel::Release => Channel::Release,
        ReleaseChannel::Beta => Channel::Beta,
        ReleaseChannel::Alpha => Channel::Alpha,
    }
}

pub(super) fn to_engine_project_type(kind: ProjectType) -> state::ProjectType {
    use state::ProjectType as Kind;
    match kind {
        ProjectType::Mod => Kind::Mod,
        ProjectType::Datapack => Kind::DataPack,
        ProjectType::Resourcepack => Kind::ResourcePack,
        ProjectType::Shaderpack => Kind::ShaderPack,
        ProjectType::Plugin => Kind::Plugin,
    }
}

/// Moves a value from a Modrinth crate's type to the copy `import!` generates of it, or back:
/// both have one schema. Goes away once `import!` reuses the Modrinth type itself.
pub(super) fn modrinth<T, U>(value: &T) -> U
where
    T: Schema + Serialize + 'static,
    U: Schema + DeserializeOwned + 'static,
{
    schema::encode(value)
        .and_then(schema::decode)
        .unwrap_or_else(|error| {
            rsfx::die(format!("a Modrinth type and its copy disagree: {error}"))
        })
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

/// The call's typed `error`.
pub(super) fn fail<E: From<T>, T>(error: T) -> Failure<E> {
    Failure::Fail(error.into())
}

/// What went wrong underneath a typed error, for its `cause`.
pub(super) fn cause(error: &impl Display) -> Json {
    Json(format!("{error:#}").into())
}

/// A failure the call has no typed error for.
pub(super) fn die<E>(error: impl Display) -> Failure<E> {
    let message = error.to_string();
    tracing::warn!("{message}");
    Failure::die(message)
}

/// The typed problem an engine call attached to its error, if it did.
pub(super) fn problem<P: Copy + std::error::Error + Send + Sync + 'static>(
    error: &crate::Error,
) -> Option<P> {
    error.downcast_ref::<P>().copied()
}
