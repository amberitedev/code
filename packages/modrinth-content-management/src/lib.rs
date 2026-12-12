pub mod diff;
pub mod icons;
pub mod install;

pub use diff::{
    Change, CommonExternalFilePolicy, ConfigurationDiff,
    ContentSetConfiguration, ContentSetDiff, ContentSetDiffEntry,
    ContentSetDiffKind, ContentSetDiffOptions, ContentSetSnapshot,
    ExternalFileKey, LoaderReference, diff_configuration, diff_content_sets,
};
pub use install::{
    ContentMetadataProvider, Dependency, DependencyType, ResolutionPreferences,
    ResolveContentPlan, ResolveContentRequest, ResolvedContent, SkippedContent,
    SkippedReason, Version, VersionType, resolve_content,
};
pub use shared::{ContentType, Error};

mod shared;

#[cfg(test)]
mod typescript {
    use rsfx::schema::Export;

    use crate::icons::{IconBackground, IconConfig};
    use crate::{
        ContentType, ResolutionPreferences, ResolveContentPlan,
        ResolvedContent, SkippedContent, SkippedReason,
    };

    #[test]
    fn typescript() {
        rsfx::testing::typescript(
            "../contracts/src/generated/modrinth-content-management.ts",
            Export::new()
                .schema::<ContentType>("ContentType")
                .schema::<IconBackground>("IconBackground")
                .schema::<IconConfig>("IconConfig")
                .schema::<ResolutionPreferences>("ResolutionPreferences")
                .schema::<ResolvedContent>("ResolvedContent")
                .schema::<SkippedReason>("SkippedReason")
                .schema::<SkippedContent>("SkippedContent")
                .schema::<ResolveContentPlan>("ResolveContentPlan"),
        );
    }
}
