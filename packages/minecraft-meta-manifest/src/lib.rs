#![doc = include_str!("../README.md")]

pub mod fabriclike;
pub mod forgelike;
pub mod minecraft;
pub mod profile;
pub mod util;

#[cfg(test)]
mod typescript {
    use rsfx::schema::Export;

    use crate::fabriclike::{
        GameVersion, LoaderVersion, Manifest, VersionGroup,
    };

    #[test]
    fn typescript() {
        rsfx::testing::typescript(
            "../contracts/src/generated/minecraft-meta-manifest.ts",
            Export::new()
                .schema::<LoaderVersion>("LoaderVersion")
                .schema::<GameVersion>("GameVersion")
                .schema::<VersionGroup>("VersionGroup")
                .schema::<Manifest>("Manifest"),
        );
    }
}
