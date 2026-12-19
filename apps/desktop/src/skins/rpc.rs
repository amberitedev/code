//! Serves `SkinRpcs` over [`crate::skins::minecraft_skins`].

use std::sync::Arc;

use futures::{Stream, StreamExt, stream};
use rsfx::rpc::{Failure, RpcServerBuilder};
use rsfx::schema::Uint8Array;
use url::Url;
use uuid::Uuid;

use crate::{engine_handle::EngineHandle, state::Desktop};

use super::minecraft_skins::{self as skins, Bytes, UrlOrBlob};

rsfx::import!({
    Cape,
    InvalidSkinTexture,
    NoMinecraftAccount,
    Skin,
    SkinRpcs,
    SkinSource,
    SkinVariant,
} from "@amberite/contracts/skins");

use skin_rpcs::{
    AddCustomSkin, EquipSkin, NormalizeSkinTexture, RemoveCustomSkin,
    RenderSkinPreview, SaveCustomSkin, WatchCapes, WatchSkins,
};

/// Every handler of `SkinRpcs`.
pub fn handlers(
    builder: RpcServerBuilder<SkinRpcs>,
    engine: EngineHandle,
) -> RpcServerBuilder<SkinRpcs> {
    builder
        .handle_stream({
            let engine = engine.clone();
            move |_: WatchSkins, _| {
                live(engine.clone(), |desktop| async move {
                    let list = skins::get_available_skins(&desktop).await?;
                    Ok(list.into_iter().map(Skin::from).collect())
                })
            }
        })
        .handle_stream({
            let engine = engine.clone();
            move |_: WatchCapes, _| {
                live(engine.clone(), |desktop| async move {
                    match skins::get_available_capes(&desktop).await {
                        Ok(capes) => {
                            Ok(capes.into_iter().map(Cape::from).collect())
                        }
                        Err(error)
                            if is(&error, &engine::ErrorKind::NotLoggedIn) =>
                        {
                            Ok(Vec::new())
                        }
                        Err(error) => Err(error),
                    }
                })
            }
        })
        .handle({
            let engine = engine.clone();
            move |EquipSkin { skin }, _| {
                let engine = engine.clone();
                async move {
                    let desktop = ready(&engine).await?;
                    skins::equip_skin(&desktop, skin.try_into().map_err(die)?)
                        .await
                        .map_err(account_needed)
                }
            }
        })
        .handle({
            let engine = engine.clone();
            move |AddCustomSkin { texture, cape }, _| {
                let engine = engine.clone();
                async move {
                    let desktop = ready(&engine).await?;
                    let cape =
                        cape.map(TryInto::try_into).transpose().map_err(die)?;
                    skins::add_and_equip_custom_skin(
                        &desktop,
                        Bytes::from(texture.0),
                        cape,
                    )
                    .await
                    .map(Skin::from)
                    .map_err(skin_failed)
                }
            }
        })
        .handle({
            let engine = engine.clone();
            move |SaveCustomSkin {
                      skin,
                      replace_texture,
                      texture,
                      variant,
                      cape,
                  },
                  _| {
                let engine = engine.clone();
                async move {
                    let desktop = ready(&engine).await?;
                    let cape =
                        cape.map(TryInto::try_into).transpose().map_err(die)?;
                    skins::save_custom_skin(
                        &desktop,
                        skin.try_into().map_err(die)?,
                        Bytes::from(texture.0),
                        variant.into(),
                        cape,
                        replace_texture,
                    )
                    .await
                    .map(Skin::from)
                    .map_err(skin_failed)
                }
            }
        })
        .handle({
            let engine = engine.clone();
            move |RemoveCustomSkin { skin }, _| {
                let engine = engine.clone();
                async move {
                    let desktop = ready(&engine).await?;
                    skins::remove_custom_skin(
                        &desktop,
                        skin.try_into().map_err(die)?,
                    )
                    .await
                    .map_err(account_needed)
                }
            }
        })
        .handle(|NormalizeSkinTexture { url, path }, _| async move {
            let texture = match (url, path) {
                (_, Some(path)) => UrlOrBlob::Blob(Bytes::from(
                    tokio::fs::read(path).await.map_err(die_display)?,
                )),
                (Some(url), None) => {
                    UrlOrBlob::Url(Url::parse(&url).map_err(die_display)?)
                }
                (None, None) => {
                    return Err(Failure::die(
                        "a texture needs a url or a path",
                    ));
                }
            };
            skins::normalize_skin_texture(&texture)
                .await
                .map(|png| Uint8Array(png.into()))
                .map_err(|error| {
                    if is(&error, &engine::ErrorKind::InvalidSkinTexture) {
                        Failure::Fail(InvalidSkinTexture {})
                    } else {
                        die(error)
                    }
                })
        })
        .handle({
            move |RenderSkinPreview { skin, cape_texture }, _| {
                let engine = engine.clone();
                async move {
                    let desktop = ready(&engine).await?;
                    let cape_texture = cape_texture
                        .map(|url| Url::parse(&url))
                        .transpose()
                        .map_err(die_display)?;
                    let path = skins::render_skin_preview(
                        &desktop,
                        &skin.try_into().map_err(die)?,
                        cape_texture.as_ref(),
                    )
                    .await
                    .map_err(die)?;
                    tokio::fs::read(path)
                        .await
                        .map(Uint8Array)
                        .map_err(die_display)
                }
            }
        })
}

/// `read`, then again after each change to the skins or to the Minecraft account in use.
fn live<T, F, Fut>(
    engine: EngineHandle,
    read: F,
) -> impl Stream<Item = Result<T, Failure<rsfx::Never>>> + Send + 'static
where
    T: Send + 'static,
    F: Fn(Desktop) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = engine::Result<T>> + Send + 'static,
{
    let read = Arc::new(read);
    stream::once(async move { ready(&engine).await }).flat_map(move |desktop| {
        match desktop {
            Ok(desktop) => {
                let reader = desktop.clone();
                let read = Arc::clone(&read);
                desktop
                    .pool()
                    .reactive([crate::accounts::keys::MINECRAFT], move || {
                        read(reader.clone())
                    })
                    .map(|item| item.map_err(die))
                    .left_stream()
            }
            Err(failure) => stream::once(async { Err(failure) }).right_stream(),
        }
    })
}

async fn ready<E>(engine: &EngineHandle) -> Result<Desktop, Failure<E>> {
    engine
        .ready()
        .await
        .map_err(|error| Failure::die(error.description))
}

fn is(error: &engine::Error, kind: &engine::ErrorKind) -> bool {
    engine::error_kinds(error).any(|found| {
        std::mem::discriminant(found) == std::mem::discriminant(kind)
    })
}

/// A change that needs a Minecraft account fails as `NoMinecraftAccount` without one.
fn account_needed(error: engine::Error) -> Failure<NoMinecraftAccount> {
    if is(&error, &engine::ErrorKind::NotLoggedIn) {
        Failure::Fail(NoMinecraftAccount {})
    } else {
        die(error)
    }
}

fn skin_failed<E>(error: engine::Error) -> Failure<E>
where
    E: From<NoMinecraftAccount> + From<InvalidSkinTexture>,
{
    if is(&error, &engine::ErrorKind::NotLoggedIn) {
        Failure::Fail(NoMinecraftAccount {}.into())
    } else if is(&error, &engine::ErrorKind::InvalidSkinTexture) {
        Failure::Fail(InvalidSkinTexture {}.into())
    } else {
        die(error)
    }
}

fn die<E>(error: engine::Error) -> Failure<E> {
    Failure::die(format!("{error:#}"))
}

fn die_display<E>(error: impl std::fmt::Display) -> Failure<E> {
    Failure::die(error.to_string())
}

impl From<skins::Skin> for Skin {
    fn from(skin: skins::Skin) -> Self {
        Self {
            texture_key: skin.texture_key.to_string(),
            name: skin.name.map(|name| name.to_string()),
            section: skin.section.map(|section| section.to_string()),
            variant: skin.variant.into(),
            cape_id: skin.cape_id.map(|id| id.to_string()),
            texture: skin.texture.to_string(),
            source: match skin.source {
                skins::SkinSource::Default => SkinSource::Default,
                skins::SkinSource::CustomExternal => SkinSource::CustomExternal,
                skins::SkinSource::Custom => SkinSource::Custom,
            },
            is_equipped: skin.is_equipped,
        }
    }
}

impl TryFrom<Skin> for skins::Skin {
    type Error = engine::Error;

    fn try_from(skin: Skin) -> engine::Result<Self> {
        Ok(Self {
            texture_key: skin.texture_key.into(),
            name: skin.name.map(Into::into),
            section: skin.section.map(Into::into),
            variant: skin.variant.into(),
            cape_id: skin
                .cape_id
                .as_deref()
                .map(Uuid::parse_str)
                .transpose()?,
            texture: Arc::new(Url::parse(&skin.texture)?),
            source: match skin.source {
                SkinSource::Default => skins::SkinSource::Default,
                SkinSource::CustomExternal => skins::SkinSource::CustomExternal,
                SkinSource::Custom => skins::SkinSource::Custom,
            },
            is_equipped: skin.is_equipped,
        })
    }
}

impl From<skins::Cape> for Cape {
    fn from(cape: skins::Cape) -> Self {
        Self {
            id: cape.id.to_string(),
            name: cape.name.to_string(),
            texture: cape.texture.to_string(),
            is_equipped: cape.is_equipped,
        }
    }
}

impl TryFrom<Cape> for skins::Cape {
    type Error = engine::Error;

    fn try_from(cape: Cape) -> engine::Result<Self> {
        Ok(Self {
            id: Uuid::parse_str(&cape.id)?,
            name: cape.name.into(),
            texture: Arc::new(Url::parse(&cape.texture)?),
            is_equipped: cape.is_equipped,
        })
    }
}

impl From<skins::MinecraftSkinVariant> for SkinVariant {
    fn from(variant: skins::MinecraftSkinVariant) -> Self {
        match variant {
            skins::MinecraftSkinVariant::Classic => Self::CLASSIC,
            skins::MinecraftSkinVariant::Slim => Self::SLIM,
            skins::MinecraftSkinVariant::Unknown => Self::UNKNOWN,
        }
    }
}

impl From<SkinVariant> for skins::MinecraftSkinVariant {
    fn from(variant: SkinVariant) -> Self {
        match variant {
            SkinVariant::CLASSIC => Self::Classic,
            SkinVariant::SLIM => Self::Slim,
            SkinVariant::UNKNOWN => Self::Unknown,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_skin_crosses_the_wire_and_back_unchanged() {
        let wire = Skin {
            texture_key: "abc".into(),
            name: Some("Steve".into()),
            section: None,
            variant: SkinVariant::SLIM,
            cape_id: Some("8f2a4c5e-0000-4000-8000-000000000001".into()),
            texture: "https://textures.minecraft.net/texture/abc".into(),
            source: SkinSource::Custom,
            is_equipped: true,
        };
        let back = Skin::from(skins::Skin::try_from(wire.clone()).unwrap());
        assert_eq!(back, wire);
    }
}
