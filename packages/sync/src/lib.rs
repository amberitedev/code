//! Keeps a player's game settings, keybinds, packs, server list, command history and hotbars the
//! same in every instance. It works on the engine's instances: a host makes one [`State`], and
//! hands each call a [`SyncedOptions`]. Its tables are in the host's database.
//!
//! A server shares nothing. Every write goes through a [`SyncedInstance`], which only a player's
//! instance is.
#![cfg_attr(
    test,
    allow(
        clippy::disallowed_methods,
        reason = "no crash cuts off a test's files"
    )
)]
// A launch waits on one future that holds every step of syncing.
#![recursion_limit = "256"]

mod options;
mod packs;
mod servers;
pub mod state;

pub use self::state::{State, SyncedInstance, SyncedOptions};

pub(crate) use self::options::game_options::GameLocaleIndexer;
pub use self::options::game_options::{
    apply_launcher_overrides as apply_game_options_launcher_overrides,
    capture_pack_base as capture_game_options_pack_base,
    sync_before_launch as sync_game_options_before_launch,
};
pub use self::options::game_options::{
    queue_game_locale_index, shared_fullscreen_value,
    sync_all_participating_instances, update_shared_fullscreen_from_app,
};
pub use self::options::{
    catch_up, get_synced_options_folder, prepare_instance_update,
    reconcile_changed_file as reconcile_synced_option_file,
    reconcile_instance as reconcile_instance_synced_options,
    reconcile_instance_after_pack_update, remove_generated_instance_files,
    set_global_option as set_global_synced_option,
    start as start_synced_options, stop_instance_option,
};
pub use self::servers::{
    add_user_server, ensure_managed_server, list_server_records,
    remove_managed_servers, remove_server_by_index, update_server_by_index,
};
pub use self::servers::{
    capture_modpack_server_override, desync_server, discard_modpack_servers,
};

pub(crate) use self::packs::PackSyncWorker;
pub use self::packs::flush as reconcile_synced_packs;
pub use self::packs::{decorate_content, is_pack_path, sync_new_pack};
pub use self::packs::{
    queue_reconciliation as queue_synced_pack_reconciliation,
    reconcile_after_content_change as reconcile_synced_packs_after_content_change,
};
