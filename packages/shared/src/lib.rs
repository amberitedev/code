//! What the engine and the leaf crates both need: rules the TypeScript and Rust programs both run,
//! the hashes that name shared files, and free disk space. A rule's module has a TypeScript twin
//! in this folder, and both test suites run the same file of cases from `cases/`.

rsfx::import!({ Sha256 } from "@amberite/contracts/store");

pub mod disk;
mod hash;
pub mod share_paths;

pub use hash::{Hash, InvalidHash};
