//! API for interacting with Theseus
pub mod debug_info;
pub mod instance;
pub mod jre;
pub mod logs;
pub mod metadata;
pub mod pack;
pub mod process;
pub mod server_address;
pub mod server_list;
pub mod settings;
pub mod upload;
pub mod worlds;

pub mod data {
    pub use crate::state::{
        AppliedContentSetPatch, CacheBehaviour, CachedEntry,
        CachedSharedInstanceSummary, ContentFile, ContentItem,
        ContentItemOwner, ContentItemProject, ContentItemVersion,
        CreateInstance, DirectoryInfo, EditInstance, Hooks, IconBackground,
        IconConfig, InstanceInstallCandidate, InstanceInstallTarget,
        InstanceLaunchOverridesPatch, InstanceLink, InstanceMetadata,
        InstanceSyncedOption, InstanceSyncedOptions, InstanceTabVisibility,
        JavaVersion, LinkedModpackInfo, MemorySettings, ModLoader, OwnerType,
        ProcessMetadata, ProjectType, SandboxMode, SandboxOverrides,
        SandboxSettings, SharedInstanceAttachment, SharedInstanceRole,
        WindowSize,
    };
    pub use modrinth_content_management::{
        ContentType, ResolutionPreferences, ResolveContentPlan,
        ResolveContentRequest,
    };
}

pub mod prelude {
    pub use crate::{
        Engine,
        data::*,
        install, instance, jre, metadata, pack, process, settings,
        state::ReleaseChannel,
        util::{
            io::{IOError, canonicalize},
            network::tcp_listen_any_loopback,
        },
    };
}
