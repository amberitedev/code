//! What the engine and the leaf crates both need: rules the TypeScript and Rust programs both run,
//! the hashes that name shared files, safe relative paths, a Core's address, free disk space, content
//! kinds with the version picker and the content comparer, icon colours, and the Rust programs' error
//! codes. A rule's module has a TypeScript twin in this folder, and both test suites run the same
//! file of cases from `cases/`.

rsfx::import!({ Sha256 } from "@amberite/contracts/store");

pub mod content;
mod core_address;
pub mod disk;
mod error;
mod hash;
pub mod icons;
pub mod safe_path;
pub mod share_paths;

pub use core_address::{AddressError, CoreAddress};
pub use error::{ApiError, ErrorCode};
pub use hash::{Hash, InvalidHash};

/// Bumped only when old and new sides can no longer talk to each other. Releases do not touch it.
/// `PROTOCOL_VERSION` in `@amberite/contracts/core` is the page's copy.
pub const PROTOCOL_VERSION: u32 = 2;

/// The header a dangerous Core call's fresh ticket travels in. `TICKET_HEADER` in
/// `@amberite/contracts/core` is the page's copy.
pub const TICKET_HEADER: &str = "x-amberite-ticket";

/// What a Core's `GET /rpc` upgrades to: `CoreRpcs` as NDJSON, one client per connection, as the
/// session its bearer names.
pub const RPC_PROTOCOL: &str = "amberite-rpc";

/// Which machine an engine runs for: a player's App, or a Core's Minecraft server. Not the
/// client and server of a request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Client,
    Server,
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_page_speaks_the_same_protocol() {
        let access = include_str!("../../contracts/src/core/access.ts");
        let page = format!(
            "export const PROTOCOL_VERSION = {}
",
            super::PROTOCOL_VERSION
        );
        assert!(access.contains(&page), "access.ts has no `{}`", page.trim());
    }
}
