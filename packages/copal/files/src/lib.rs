//! Changes a folder without following links, and makes several changes happen together or not at all.
#![cfg_attr(
    test,
    allow(
        clippy::disallowed_methods,
        reason = "no crash cuts off a test's files"
    )
)]

pub mod archive;
#[cfg(any(test, feature = "crash-test"))]
pub mod crash_test;
mod folder;
mod tx;

pub use folder::{
    Folder, PathError, Sha1Cache, StagedFile, clean, fold_case, from_api,
    held_elsewhere, is_held_elsewhere, open_child, open_plain,
};
pub use tx::{
    Builder, TX_FOLDER, Transaction, TransactionLog, TxError, TxFileSystem,
    TxId, patient,
};
