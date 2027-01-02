use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener};

use rand::RngExt;
use serde::{Deserialize, Serialize};

use crate::backend;

/// Programs on this computer that a sandbox may connect to, such as its launcher, also without
/// [`this_computer`](crate::SandboxRules::this_computer).
///
/// Only a program with [`is_jvm`](crate::SandboxCommand::is_jvm) can have them, because our Java agent
/// passes the connections on in a way that no other sandbox has. So another one can't take the place of
/// a program that has ended. But one that knows the address inside can connect there too, so each
/// program still has to check who it talks to. In a Flatpak these are plain addresses of this computer.
#[derive(Clone, Debug, Default)]
pub struct LocalPrograms {
    pub(crate) programs: Vec<LocalProgram>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct LocalProgram {
    pub(crate) real: SocketAddr,
    pub(crate) inside: SocketAddr,
}

impl LocalPrograms {
    /// Adds one, and returns the address it has inside of the sandbox.
    pub fn allow(&mut self, program: SocketAddr) -> SocketAddr {
        let inside = if backend::in_flatpak() {
            program
        } else if cfg!(target_os = "macos") {
            // It has no other addresses that lead to itself.
            SocketAddr::new(Ipv4Addr::LOCALHOST.into(), self.free_port())
        } else {
            // One of its own for every sandbox, so that each can listen on the same ports.
            let ip = self.programs.first().map_or_else(
                || {
                    let part = || rand::rng().random_range(1..=254);
                    IpAddr::V4(Ipv4Addr::new(127, part(), part(), part()))
                },
                |first| first.inside.ip(),
            );
            SocketAddr::new(ip, program.port())
        };
        self.programs.push(LocalProgram {
            real: program,
            inside,
        });
        inside
    }

    /// Nobody holds it until the sandbox runs. When another program takes it first, the agent ends the
    /// sandbox rather than talk to that one.
    fn free_port(&self) -> u16 {
        let random = || rand::rng().random_range(49152..=65535);
        let is_free = |port: &u16| {
            self.programs.iter().all(|it| it.inside.port() != *port)
                && TcpListener::bind((Ipv4Addr::LOCALHOST, *port)).is_ok()
        };
        std::iter::repeat_with(random)
            .take(100)
            .find(is_free)
            .unwrap_or_else(random)
    }
}
