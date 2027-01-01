//! An instance's parts, each a service that holds only what it uses.

pub mod content;
pub mod diagnostics;
pub mod files;
pub mod worlds;

#[cfg(test)]
mod tests;

pub use ::instances::icons::{IconError, Icons};
pub use ::instances::instances::*;
pub use ::instances::{content_groups, links};
