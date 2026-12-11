//! Conversions of the engine's types that every part of the contract shares.

use chrono::{DateTime, TimeZone, Utc};
use rsfx::import;
use rsfx::schema::{self, DateTimeUtc, JsonCodec, Schema};
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::state;

import!({ ModLoader, ProjectType, ReleaseChannel } from "@amberite/contracts/engine");

/// Times outside JavaScript's `Date` range, some 270,000 years either way, never reach here.
pub(super) fn date_time(time: DateTime<Utc>) -> DateTimeUtc {
    DateTimeUtc::from_epoch_millis(time.timestamp_millis()).unwrap_or_else(
        || rsfx::die(format!("{time} is outside JavaScript's dates")),
    )
}

pub(super) fn maybe_date_time(
    time: Option<DateTime<Utc>>,
) -> Option<DateTimeUtc> {
    time.map(date_time)
}

pub(super) fn to_engine_date_time(time: DateTimeUtc) -> DateTime<Utc> {
    Utc.timestamp_millis_opt(time.epoch_millis())
        .single()
        .unwrap_or_default()
}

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

pub(super) fn project_type(kind: state::ProjectType) -> ProjectType {
    use state::ProjectType as Kind;
    match kind {
        Kind::Mod => ProjectType::Mod,
        Kind::DataPack => ProjectType::Datapack,
        Kind::ResourcePack => ProjectType::Resourcepack,
        Kind::ShaderPack => ProjectType::Shaderpack,
        Kind::Plugin => ProjectType::Plugin,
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
