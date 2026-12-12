//! What the App and Core share about sharing. Laid out like app-lib,
//! one folder per concern:
//!
//! - `backend`: the backend's RPC client, which every call to the backend goes through.
//! - `shares`: what both read the same way from the backend's share routes.
//! - `versions`: a share version as both read it.
//! - `rules`: which files a share may carry, and what a blocked file is.
//! - `push`: the writer of a share's versions.
//! - `pool`: the client for Cores' stores, and fetching a version's files from them.
//! - `install`: a version as a member installs it, beside or on top of its modpack.
//! - `diff`: what one share content changes over another, for updates, pushes and history.
//! - `history`: the versions an owner pushed, kept locally by the side that pushed them.
//! - `crypto`: the pool's encryption.
//! - `keys`: the backend's ticket keys, which Copal's sign-in and the store's tickets verify with.
//! - `net`: reaching a Core.
//! - `disk`: free disk space, checked before the store and Core write.

// This crate holds the Rust code of the backend's contract, which names a Modrinth crate's type,
// so the first `import!` sits here, at the root.
rsfx::import!({ BackendError, BackendRpcs, Paths } from "@amberite/contracts/backend");

pub mod backend;
pub mod crypto;
pub mod diff;
pub mod disk;
pub mod history;
pub mod install;
pub mod keys;
pub mod net;
pub mod pool;
pub mod push;
pub mod rules;
pub mod shares;
pub mod versions;
