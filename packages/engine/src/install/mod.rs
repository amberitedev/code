//! What installs share: their steps, what they report, and the backups updates restore from. The
//! installs themselves are workflows (`crate::workflows`); a host starts its own with the calls
//! re-exported here.
//!
//! Major install stages box their futures at entry so callers do not embed
//! the full stage state. Keep large awaited operations behind these boundaries.

#![deny(clippy::large_futures)]

pub(crate) mod configs;
pub(crate) mod control;
pub(crate) mod diagnostics;
pub mod events;
pub mod model;
pub(crate) mod new_worlds;
pub(crate) mod plan;
pub(crate) mod ready;
pub(crate) mod recovery;
mod remote_icon;
pub(crate) mod runner;
pub(crate) mod shared_instance;
pub(crate) mod wanted;

#[cfg(test)]
mod apply_tests;
#[cfg(test)]
mod one_mod_tests;

#[cfg(any(test, feature = "testing"))]
pub use crate::workflows::stub;
pub use crate::workflows::{
    Unfinished, apply_followed_share, applying_share, between, cancel, idle,
    install_existing_instance, install_pack_file, installing,
    installing_minecraft, resumed, settled,
};
pub use events::InstallProgressReporter;
pub use model::{
    ContentUpdateSelection, InstallJavaStep, InstallModpackPreview,
    InstallPhaseDetails, InstallPhaseId, InstallPostInstallEdit,
    InstallProgress, InstallProgressSecondary, SharedInstanceExternalFileData,
    SharedInstanceInstallData, SharedInstanceInstallModpack,
    SharedInstanceRemovedConfig,
};
pub use recovery::settle_files;
pub(crate) use shared_instance::instance_has_shared_file;
