mod content;
pub use self::content::*;

mod model;
pub use self::model::*;

pub mod adapters;
pub mod commands;
pub use self::commands::{
    AppliedContentSetPatch, CreateInstance, EditInstance,
    InstanceLaunchOverridesPatch, InstanceMetadata,
};
pub(crate) use self::commands::{
    attach_shared_instance, clear_shared_instance,
    set_shared_instance_pushed_version, set_shared_instance_quarantined,
    set_shared_instance_restored_from_remote, set_shared_instance_sync_status,
    shared_instance_pushed_version,
};
pub(crate) use self::commands::{
    count_linked_modpack_content, dependencies_to_content_items,
    get_content_projects, get_installed_project_ids_for_instance,
    get_instance_install_candidates, get_linked_modpack_info, list_content,
    list_content_rows, list_content_sets, list_linked_modpack_content,
    read_linked_modpack, refresh_content_updates, sync_content_files,
};
pub(crate) use self::commands::{
    create_instance, edit_instance, get_instances_metadata,
    refresh_all_instances, remove_instance,
};
pub use self::commands::{get_instance, list_instances};
pub(crate) mod watcher;

pub(crate) use adapters::sqlite::content_rows::{
    get_instance_file_by_relative_path, get_instance_files,
    upsert_instance_file,
};
pub use adapters::sqlite::instance_rows::list_instances as load_instance_rows;
