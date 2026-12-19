//! The pool as readers reach it: fetching a version's files back from its holders through their
//! stores (`sharing_storage::client`), checked and decrypted.

mod fetch;
mod model;

pub use fetch::{Fault, FetchError, PoolObject, fetch, fetch_file};
pub use model::{InvalidPoolEntry, PoolAccess, PoolFile, pool_access};
