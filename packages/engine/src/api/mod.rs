//! API for interacting with Theseus
pub mod cache;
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
pub mod worlds;

pub mod data {
    pub use crate::state::{
        AccessState, AppliedContentSetPatch, AutoStart, CacheBehaviour,
        CachedEntry, ClientConfig, ContentFile, ContentItem, ContentItemOwner,
        ContentItemProject, ContentItemVersion, CreateInstance, DirectoryInfo,
        EditInstance, Hooks, InstanceInstallCandidate, InstanceInstallTarget,
        InstanceKind, InstanceLaunchOverridesPatch, InstanceLink,
        InstanceMetadata, InstanceSyncedOption, InstanceSyncedOptions,
        InstanceTabVisibility, JavaVersion, LinkedModpackInfo, MemorySettings,
        ModLoader, OwnerType, ProcessMetadata, ProjectType, SandboxMode,
        SandboxOverrides, SandboxSettings, ServerConfig, ServerLinkError,
        SharedInstanceAttachment, SharedInstanceRole, WindowSize,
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
