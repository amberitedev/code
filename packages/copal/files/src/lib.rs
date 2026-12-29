//! Changes a folder without following links, and makes several changes happen together or not at all.

pub mod archive;
mod folder;
mod platform_error;
mod tx;

pub use folder::{
    Folder, PathError, Sha1Cache, clean, fold_case, from_api, held_elsewhere,
    is_held_elsewhere, open_child, open_plain,
};
pub use platform_error::{
    BadArgument, Cause, PathOrDescriptor, PlatformError, Reason, SystemError,
    SystemErrorTag,
};
pub use tx::{
    AcquireId, Builder, Compensation, NoAcquire, Transaction, TransactionLog,
    TxError, TxFileSystem, TxId,
};
