use std::net::{IpAddr, Ipv4Addr, SocketAddr};

use rand::RngExt;

/// Programs on this computer that a sandbox may connect to, such as its launcher.
///
/// Windows closes the whole computer to a sandbox. There these are the only ones it reaches, and only
/// a program with [`is_jvm`](crate::SandboxCommand::is_jvm) can have them.
#[derive(Clone, Debug, Default)]
pub struct LocalPrograms {
    addresses: Vec<SocketAddr>,
    /// Of one sandbox alone, so that each can listen on the same ports.
    inside: Option<Ipv4Addr>,
}

impl LocalPrograms {
    /// Adds one, and returns the address it has inside of the sandbox.
    pub fn allow(&mut self, program: SocketAddr) -> SocketAddr {
        if !cfg!(windows) {
            return program;
        }
        self.addresses.push(program);
        let inside = *self.inside.get_or_insert_with(|| {
            let part = || rand::rng().random_range(1..=254);
            Ipv4Addr::new(127, part(), part(), part())
        });
        SocketAddr::new(IpAddr::V4(inside), program.port())
    }

    #[cfg(windows)]
    pub(crate) fn addresses(&self) -> &[SocketAddr] {
        &self.addresses
    }

    #[cfg(windows)]
    pub(crate) fn inside(&self) -> Option<Ipv4Addr> {
        self.inside
    }
}
