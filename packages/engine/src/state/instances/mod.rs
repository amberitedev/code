mod content;
pub use self::content::*;

mod error;
pub use self::error::RecordError;

mod model;
pub use self::model::*;

pub mod adapters;
pub mod commands;
pub use self::commands::InstanceMetadata;
pub(crate) use self::commands::{
    attach_shared_instance, clear_shared_instance, mark_shared_instance_stale,
    set_shared_instance_pushed_version, set_shared_instance_quarantined,
    set_shared_instance_restored_from_remote, set_shared_instance_sync_status,
    shared_instance_pushed_version,
};
pub use self::commands::{get_instance, list_instances};
pub(crate) use self::commands::{
    get_instances_metadata, refresh_all_instances,
};
pub(crate) mod watcher;

pub(crate) use adapters::sqlite::content_rows::{
    get_instance_file_by_relative_path, get_instance_files,
    upsert_instance_file,
};
pub use adapters::sqlite::instance_rows::list_instances as load_instance_rows;
