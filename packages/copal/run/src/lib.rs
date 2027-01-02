//! Runs Minecraft without holding on to it. The server's output goes to a file and the
//! server connects to every program that asks for it, so a program can start one, exit, and find it
//! again with [`Server::find`].
//!
//! Needs a tokio runtime with its I/O and time on, as `#[tokio::main]` makes. Any call may be dropped
//! halfway, such as by a timeout of your own: a server that was starting by then keeps running, and
//! `find` finds it as soon as Java runs.
#![cfg_attr(
    test,
    allow(
        clippy::disallowed_methods,
        reason = "no crash cuts off a test's files"
    )
)]

mod dial;
mod end;
mod files;
mod java;
mod output;
pub mod ping;
#[cfg(windows)]
mod pipe;
mod process;
#[cfg(windows)]
mod relay;
mod remote;
mod server;

pub use dial::prove;
pub use end::End;
pub use java::{Java, JavaError};
pub use output::Output;
#[cfg(windows)]
pub use pipe::Pipe;
pub use process::{CannotTell, Process};
pub use remote::{Event, Events, RemoteError, State, Stats};
pub use server::{FindError, Launch, Server, Start, StartError};
#[cfg(windows)]
pub use server::{never_hand_on_our_output, spawn_without_our_output};
