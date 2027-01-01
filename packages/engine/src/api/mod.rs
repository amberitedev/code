//! API for interacting with Theseus
pub mod cache;
pub mod instance;
pub mod jre;
pub mod metadata;
pub mod pack;
pub mod process;
pub mod server_address;
pub mod server_list;
pub mod settings;

pub mod data {
    pub use crate::state::{DirectoryInfo, JavaVersion, ProcessMetadata};
}

pub mod prelude {
    pub use crate::{
        Engine, data::*, install, instance, jre, metadata, pack, process,
        settings, util::network::tcp_listen_any_loopback,
    };
}
