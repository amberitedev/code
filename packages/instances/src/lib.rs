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
pub mod changes;
pub mod commands;
pub mod content_hash;
mod content_item;
mod content_problem;
mod contract;
mod error;
mod folders;
pub mod io;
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
pub use self::model::*;
pub use self::settings::*;
pub use self::types::*;
