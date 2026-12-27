//! The App's one connection to the backend, and the signed-in account it keeps current: friends,
//! notifications, Cores and shares.

mod account;
pub mod rpc;
mod socket;

pub use account::LiveAccount;
pub use socket::MainSocket;
