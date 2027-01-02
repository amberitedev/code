#![cfg_attr(
    test,
    allow(
        clippy::disallowed_methods,
        reason = "no crash cuts off a test's files"
    )
)]
//! Instances and servers: their records, content, worlds and files.

pub mod adapters;
pub mod addon_files;
pub mod apply;
pub mod changes;
pub mod commands;
pub mod content;
pub mod content_groups;
pub mod content_hash;
mod content_item;
mod content_problem;
pub mod content_store;
mod contract;
mod error;
mod folders;
pub mod icons;
mod instance_locks;
mod instances;
pub mod io;
pub mod links;
mod model;
pub mod paths;
pub mod server_files;
mod settings;
mod types;

pub use self::adapters::sqlite::instance_rows::list_instances as load_instance_rows;
pub use self::commands::{InstanceMetadata, get_instance, list_instances};
pub use self::content_item::*;
pub use self::content_problem::ContentProblem;
pub use self::error::RecordError;
pub use self::folders::{InstanceFolders, folder_name};
pub use self::instance_locks::InstanceLocks;
pub use self::instances::*;
pub use self::model::*;
pub use self::settings::*;
pub use self::types::*;
