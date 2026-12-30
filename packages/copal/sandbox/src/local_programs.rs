use std::net::{IpAddr, Ipv4Addr, SocketAddr};

use rand::RngExt;

/// Programs on this computer that a sandbox may connect to, such as its launcher.
///
/// Windows closes the whole computer to a sandbox. There these are the only ones it reaches, and only
/// a program with [`is_jvm`](crate::SandboxCommand::is_jvm) can have them. Another sandbox that knows
/// the address inside can connect there too, so each program still has to check who it talks to.
#[derive(Clone, Debug, Default)]
pub struct LocalPrograms {
    pub(crate) programs: Vec<LocalProgram>,
}

#[derive(Clone, Debug)]
pub(crate) struct LocalProgram {
    #[cfg_attr(
        any(
            target_os = "linux",
            all(target_os = "macos", not(feature = "os-sandbox"))
        ),
        expect(
            dead_code,
            reason = "Linux has the network or not, and macOS needs its backend"
        )
    )]
    pub(crate) real: SocketAddr,
    pub(crate) inside: SocketAddr,
}

impl LocalPrograms {
    /// Adds one, and returns the address it has inside of the sandbox.
    pub fn allow(&mut self, program: SocketAddr) -> SocketAddr {
        let inside = if cfg!(windows) {
            // One of its own for every sandbox, so that each can listen on the same ports.
            let ip = self.programs.first().map_or_else(
                || {
                    let part = || rand::rng().random_range(1..=254);
                    IpAddr::V4(Ipv4Addr::new(127, part(), part(), part()))
                },
                |first| first.inside.ip(),
            );
            SocketAddr::new(ip, program.port())
        } else {
            program
        };
        self.programs.push(LocalProgram {
            real: program,
            inside,
        });
        inside
    }
}
