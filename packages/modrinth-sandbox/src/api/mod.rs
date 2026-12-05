#[cfg(feature = "os-sandbox")]
pub(super) mod desktop;
#[cfg(not(feature = "os-sandbox"))]
#[path = "no_desktop.rs"]
pub(super) mod desktop;
mod service;

pub use service::{SandboxApiChild, SandboxApiLauncher, SandboxApiService};
