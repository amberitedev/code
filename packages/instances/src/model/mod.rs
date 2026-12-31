#![allow(dead_code)]

use crate::state::instances::RecordError;

mod content_entry;
pub use self::content_entry::*;

mod content_set;
pub use self::content_set::*;

mod content_set_remote_ref;
pub use self::content_set_remote_ref::*;

mod content_set_sync_state;
pub use self::content_set_sync_state::*;

mod file;
pub use self::file::*;

mod instance;
pub use self::instance::*;

mod install_candidate;
pub use self::install_candidate::*;

mod kind;
pub use self::kind::*;

mod launch;
pub use self::launch::*;

mod link;
pub use self::link::*;

mod manifest;

mod update_check;
pub use self::update_check::*;

fn unknown_value(kind: &str, value: &str) -> RecordError {
    RecordError::Stored(format!("unknown {kind} {value}"))
}
