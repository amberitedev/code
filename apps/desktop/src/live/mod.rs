//! The App's one connection to the backend, and the signed-in account it keeps current: friends,
//! notifications, Cores and shares.

pub mod account;
pub mod rpc;
mod socket;

pub use socket::MainSocket;
