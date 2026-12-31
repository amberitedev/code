#[cfg(feature = "os-sandbox")]
pub(super) mod desktop;
#[cfg(not(feature = "os-sandbox"))]
#[path = "no_desktop.rs"]
pub(super) mod desktop;
pub(crate) mod service;

pub(crate) use service::SavedApiChild;
pub use service::{SandboxApiChild, SandboxApiLauncher, SandboxApiService};
