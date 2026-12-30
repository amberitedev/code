//! Keeps each file once, in a folder with its own small database of who uses it, and places it in
//! the folders that need it.

mod content;
mod library;

pub use content::Sha512;
pub use library::{Collected, Library, LibraryError, REBUILT, Stored, Usage};
