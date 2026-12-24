mod create_instance;
pub use self::create_instance::CreateInstance;
pub(crate) use self::create_instance::{
    create_instance, free_instance_folder, resolve_icon_path,
};

mod edit_instance;
pub(crate) use self::edit_instance::edit_instance;
pub use self::edit_instance::{
    AppliedContentSetPatch, EditInstance, InstanceLaunchOverridesPatch,
};

mod get_instance;
pub use self::get_instance::InstanceMetadata;
pub use self::get_instance::{get_instance, list_instances};
pub(crate) use self::get_instance::{
    get_instance_metadata, get_instances_metadata,
};

mod list_content;
pub use self::list_content::list_pack_content;
pub(crate) use self::list_content::{
    count_linked_modpack_content, dependencies_to_content_items,
    get_content_projects, get_installed_project_ids_for_instance,
    get_instance_install_candidates, get_linked_modpack_info, list_content,
    list_content_sets, list_linked_modpack_content,
    refresh_linked_modpack_update,
};

mod live_content;
pub(crate) use self::live_content::list_content_rows;

mod embedded_content_metadata;
pub(crate) use self::embedded_content_metadata::{
    infer_project_type_path, names_client_only,
};

mod remove_instance;
pub(crate) use self::remove_instance::*;

mod refresh_instances;
pub(crate) use self::refresh_instances::*;

mod sync_content_files;
pub(crate) use self::sync_content_files::{
    project_type_for_file, reconcile_instance_renames, sync_content_files,
};

mod launch_context;
pub(crate) use self::launch_context::*;

mod apply_content_install;
pub use self::apply_content_install::*;

mod content_mutation;
pub use self::content_mutation::{
    ContentOrigin, InstallContent, install_stored_file, remove_project,
    toggle_disable_project,
};

mod check_content_updates;
pub(crate) use self::check_content_updates::refresh_content_updates;

mod apply_content_update;
pub(crate) use self::apply_content_update::*;

mod shared_instance;
pub(crate) use self::shared_instance::{
    attach_shared_instance, clear_shared_instance, mark_shared_instance_stale,
    set_shared_instance_pushed_version, set_shared_instance_quarantined,
    set_shared_instance_restored_from_remote, set_shared_instance_sync_status,
    shared_instance_pushed_version,
};
