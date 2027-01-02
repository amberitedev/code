//! What a sandbox was refused, so that a person can find out why a mod does not work.

use std::{io::ErrorKind, net::SocketAddr, path::Path};

use anyhow::Result;
use serde::{Deserialize, Serialize};

/// A program on this computer that a sandbox asked for and did not get. From
/// [`SandboxCommand::blocked_file`](crate::SandboxCommand::blocked_file).
///
/// What runs in the sandbox chose the address, so it is only for showing.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct BlockedProgram {
    pub address: SocketAddr,
    /// Its file name. `None` when we may not look at it, such as a service of the system.
    pub name: Option<String>,
    pub by: BlockedBy,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
pub enum BlockedBy {
    /// [`SandboxRules::this_computer`](crate::SandboxRules::this_computer) is off.
    ThisComputer,
    /// It is one of [`SandboxCommand::closed_programs`](crate::SandboxCommand::closed_programs).
    ClosedProgram,
}

impl BlockedProgram {
    /// What is in `file`, or `None` when nobody looked. Blocks.
    pub fn load(file: &Path) -> Result<Option<Vec<Self>>> {
        match std::fs::read(file) {
            Ok(blocked) => Ok(Some(serde_json::from_slice(&blocked)?)),
            Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
            Err(err) => Err(err.into()),
        }
    }
}
