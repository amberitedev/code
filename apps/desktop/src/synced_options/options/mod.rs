mod command_history;
mod files;
pub(super) mod game_options;
mod hotbars;
mod orchestration;
pub(in crate::synced_options) mod pending;

const COMMAND_HISTORY_FILE: &str = "command_history.txt";
const HOTBAR_FILE: &str = "hotbar.nbt";

pub(super) use self::files::{
    CheckpointStatus, begin_checkpoint, checkpoint, detach_link, ensure_link,
    finish_checkpoint, finish_plain_checkpoint, instance_dir,
    instance_is_running, instance_option_enabled, nbt_from_bytes, nbt_to_bytes,
    option_can_apply_while_running, safe_instance_id, sha1_bytes, sha1_file,
    sync_files_are_protected,
};
pub(super) use self::orchestration::instance_option_supported;
#[cfg(test)]
pub use self::orchestration::set_global_option;
pub use self::orchestration::{
    GlobalSyncedOptions, get_global_options, get_synced_options_folder,
    prepare_instance_update, reconcile_changed_file, reconcile_instance,
    reconcile_instance_after_pack_update, remove_generated_instance_files,
    start, stop_instance_option, synced_options_path,
};
