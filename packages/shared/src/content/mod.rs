//! Content kinds, and what installing and comparing content share.

rsfx::import!({ ContentType } from "@amberite/contracts/engine");

pub mod diff;
pub mod install;

#[derive(thiserror::Error, Debug)]
#[error("unknown content type `{0}`")]
pub struct UnknownContentType(pub String);

/// The kind `name` names on the wire, such as `mod` or `resourcepack`.
pub fn parse_content_type(
    name: &str,
) -> Result<ContentType, UnknownContentType> {
    match name {
        "mod" => Ok(ContentType::Mod),
        "plugin" => Ok(ContentType::Plugin),
        "datapack" => Ok(ContentType::Datapack),
        "resourcepack" => Ok(ContentType::Resourcepack),
        "shader" => Ok(ContentType::Shader),
        "modpack" => Ok(ContentType::Modpack),
        _ => Err(UnknownContentType(name.to_owned())),
    }
}

/// The wire's name for `content_type`, which [`parse_content_type`] reads.
pub fn content_type_name(content_type: &ContentType) -> &'static str {
    match content_type {
        ContentType::Mod => "mod",
        ContentType::Plugin => "plugin",
        ContentType::Datapack => "datapack",
        ContentType::Resourcepack => "resourcepack",
        ContentType::Shader => "shader",
        ContentType::Modpack => "modpack",
    }
}
