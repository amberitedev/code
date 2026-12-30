//! Says what Core measured about one port in plain words: what was tested, what was found, and what
//! the owner can do about it. Which case it is, `connect` decides.

use std::{fmt::Write as _, net::IpAddr};

use connect::{
    diagnosis::{self, Case, Outside, RouterFacts},
    router::Transport,
};

use super::{is_private, is_shared_range};

/// One port, and everything measured about it.
#[derive(Debug, Clone)]
pub struct Facts {
    /// What the port belongs to, ready to print: `Minecraft server "SMP"`.
    pub what: String,
    /// The port on this computer.
    pub port: u16,
    /// What the port carries, for the steps that name it.
    pub transport: Transport,
    pub local_ip: IpAddr,
    /// Whether something on this computer accepts connections on the port.
    pub listening: bool,
    pub firewall: Firewall,
    pub router: RouterFacts,
    /// Why Core does not ask the router, while it does not.
    pub off: Option<Off>,
    pub outside: Outside,
}

/// What this computer's firewall does with a port, as far as Core can tell.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum Firewall {
    /// No firewall is on, or it allows the port.
    #[default]
    Open,
    /// A firewall is on and does not allow the port. `fix` is the steps to open it. Core never
    /// runs a firewall tool, so it cannot tell yet; the diagnosis is ready for when it can.
    #[allow(dead_code)]
    Blocked { found: String, fix: Vec<String> },
    /// A firewall is on and Core cannot tell whether it allows the port.
    Unsure { found: String, fix: Vec<String> },
}

/// Why Core does not forward ports.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Off {
    /// Core listens on a loopback address, so only this computer reaches it.
    LocalOnly,
    /// `forward_ports` is off in `config.toml`.
    Setting,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mark {
    Pass,
    Fail,
    /// The test was not run or could not tell.
    Skip,
}

#[derive(Debug, Clone)]
pub struct Check {
    pub mark: Mark,
    pub text: String,
}

#[derive(Debug, Clone)]
pub struct Diagnosis {
    pub case: Case,
    /// The cause in one line. Also what the App shows on the server's status indicator.
    pub title: String,
    /// Each test that was run, in order, with what it found.
    pub checks: Vec<Check>,
    pub found: Vec<String>,
    pub fix: Vec<String>,
}

impl Diagnosis {
    /// Whether the port can be used from the internet as far as Core can tell.
    pub fn usable(&self) -> bool {
        self.case.usable()
    }

    /// The full report for the Core's terminal.
    pub fn render(&self, facts: &Facts) -> String {
        let heading = match self.case {
            Case::Reachable => "Reachable from the internet",
            Case::Unverified => "Forwarded, not yet proven",
            _ => "NOT reachable from the internet",
        };
        let mut out = format!(
            "\n==== {heading}: {} (port {}) ====\n\n  {}\n",
            facts.what, facts.port, self.title
        );
        out.push_str("\n  What was tested\n");
        for check in &self.checks {
            let mark = match check.mark {
                Mark::Pass => "ok  ",
                Mark::Fail => "FAIL",
                Mark::Skip => "--  ",
            };
            let _ = writeln!(out, "    [{mark}] {}", check.text);
        }
        if !self.found.is_empty() {
            out.push_str("\n  What was found\n");
            for line in &self.found {
                let _ = writeln!(out, "    {line}");
            }
        }
        if !self.fix.is_empty() {
            out.push_str("\n  How to fix it\n");
            for (index, step) in self.fix.iter().enumerate() {
                let _ = writeln!(out, "    {}. {step}", index + 1);
            }
        }
        out
    }
}

/// Decide which case `facts` describe, and say it.
pub fn diagnose(facts: &Facts) -> Diagnosis {
    let port = facts.port;
    let local = facts.local_ip;
    let mut checks = Vec::new();
    let mut check = |mark, text: String| checks.push(Check { mark, text });

    check(
        if facts.listening {
            Mark::Pass
        } else {
            Mark::Fail
        },
        format!(
            "Connect to port {port} on this computer: {}",
            if facts.listening {
                "something answers"
            } else {
                "nothing answers"
            }
        ),
    );
    match &facts.firewall {
        Firewall::Open => check(
            Mark::Pass,
            "This computer's firewall: allows the port".into(),
        ),
        Firewall::Blocked { found, .. } => {
            check(Mark::Fail, format!("This computer's firewall: {found}"))
        }
        Firewall::Unsure { found, .. } => {
            check(Mark::Skip, format!("This computer's firewall: {found}"))
        }
    }
    let protocol = protocol(facts);
    let manual_forward = format!(
        "Or forward the port by hand in the router's settings: protocol {protocol}, outside port {port}, to address {local}, inside port {port}."
    );
    match &facts.router {
        RouterFacts::NotAsked => check(
            Mark::Skip,
            format!(
                "Ask the router to forward ports: not asked{}",
                match facts.off {
                    Some(Off::LocalOnly) =>
                        ", this Core only accepts connections from this computer",
                    Some(Off::Setting) =>
                        ", forward_ports is off in the Core's settings",
                    None => "",
                }
            ),
        ),
        RouterFacts::NoNat => check(
            Mark::Pass,
            format!(
                "This computer's address {local} is a public one: no router to ask"
            ),
        ),
        RouterFacts::NoProtocol { gateway } => check(
            Mark::Fail,
            format!(
                "Ask the router{} to forward ports, over PCP, NAT-PMP and UPnP: no answer to any of them",
                gateway.map(|ip| format!(" at {ip}")).unwrap_or_default()
            ),
        ),
        RouterFacts::Found {
            protocols,
            wan_ip,
            mapping,
        } => {
            check(
                Mark::Pass,
                format!(
                    "Ask the router to forward ports: it answers over {protocols}"
                ),
            );
            match wan_ip {
                Some(ip) => check(
                    if is_private(*ip) || is_shared_range(*ip) {
                        Mark::Fail
                    } else {
                        Mark::Pass
                    },
                    format!("Ask the router for its internet address: {ip}"),
                ),
                None => check(
                    Mark::Skip,
                    "Ask the router for its internet address: it did not say"
                        .into(),
                ),
            }
            match mapping {
                Ok(external) => check(
                    Mark::Pass,
                    format!(
                        "Ask the router to forward outside port {external} to {local}:{port}: granted"
                    ),
                ),
                Err(refusal) => check(
                    Mark::Fail,
                    format!(
                        "Ask the router to forward a port to {local}:{port}: refused ({refusal})"
                    ),
                ),
            }
        }
    }
    match &facts.outside {
        Outside::Reachable(at) => check(
            Mark::Pass,
            format!("Amberite connects to {at} from the internet: connected"),
        ),
        Outside::Failed { to, how } => check(
            Mark::Fail,
            format!("Amberite connects to {to} from the internet: {how}"),
        ),
        Outside::NotChecked(why) => check(
            Mark::Skip,
            format!("Amberite connects from the internet: not run, {why}"),
        ),
    }

    let case = diagnosis::diagnose(&diagnosis::Facts {
        listening: facts.listening,
        firewall_blocks: matches!(facts.firewall, Firewall::Blocked { .. }),
        router: facts.router.clone(),
        outside: facts.outside.clone(),
    });
    let Verdict { title, found, fix } = explain(case, facts, manual_forward);
    Diagnosis {
        case,
        title,
        checks,
        found,
        fix,
    }
}

/// A case in words.
struct Verdict {
    title: String,
    found: Vec<String>,
    fix: Vec<String>,
}

fn protocol(facts: &Facts) -> &'static str {
    match facts.transport {
        Transport::Tcp => "TCP",
        Transport::Udp => "UDP",
    }
}

fn explain(case: Case, facts: &Facts, manual_forward: String) -> Verdict {
    let port = facts.port;
    let protocol = protocol(facts);
    let how = match &facts.outside {
        Outside::Failed { how, .. } => how.as_str(),
        _ => "",
    };
    let (blocked, firewall_fix) = match &facts.firewall {
        Firewall::Open => ("", vec![]),
        Firewall::Blocked { found, fix } | Firewall::Unsure { found, fix } => {
            (found.as_str(), fix.clone())
        }
    };
    let (title, found, fix) = match case {
        Case::NotListening => (
            "The server is running but is not listening on its port.".into(),
            vec![format!(
                "Nothing accepted a connection on port {port} on this computer, so nobody can join, from inside or outside."
            )],
            vec![
                "Look at the server's console for an error about the port (\"failed to bind\"). Another program may be using it.".into(),
                format!("Check that server-port in the server's server.properties is {port}."),
                "Restart the server. Core checks again when it is running.".into(),
            ],
        ),
        Case::Reachable => (
            match &facts.outside {
                Outside::Reachable(at) => format!("Reachable at {at}."),
                _ => "Reachable from the internet.".into(),
            },
            vec![],
            vec![],
        ),
        Case::Unverified => (
            "The port is open as far as Core can tell, but it was not tested from the internet.".into(),
            match &facts.outside {
                Outside::NotChecked(why) => {
                    vec![format!("The outside test did not run: {why}.")]
                }
                _ => vec![],
            },
            vec![],
        ),
        Case::Firewall => (
            "This computer's firewall is blocking the port.".into(),
            vec![
                blocked.into(),
                "Connections are stopped on this computer before they reach the server.".into(),
            ],
            firewall_fix,
        ),
        Case::NotAsked if facts.off == Some(Off::LocalOnly) => (
            "This Core only accepts connections from this computer.".into(),
            vec![
                "Core listens on a loopback address, so it does not ask the router to forward ports.".into(),
            ],
            vec![
                format!("Players on this computer join at localhost:{port}."),
                "To let others join, set bind in the Core's config.toml to this computer's network address and restart Core.".into(),
            ],
        ),
        Case::NotAsked => (
            "Port forwarding is off on this Core.".into(),
            vec![
                "forward_ports is off in the Core's config.toml, so Core does not ask the router to forward ports.".into(),
            ],
            vec![
                "Turn on forward_ports in the Core's config.toml and restart Core.".into(),
                manual_forward,
            ],
        ),
        Case::PublicBlocked => (
            "This computer has a public address, but something in front of it blocks the port.".into(),
            vec![format!(
                "This computer needs no port forwarding, yet a connection from the internet to port {port} failed ({how}). A firewall run by the hosting or internet provider is the usual cause."
            )],
            [
                vec![format!(
                    "In the provider's control panel, allow incoming {protocol} on port {port} (often called a firewall rule or security group)."
                )],
                firewall_fix,
            ]
            .concat(),
        ),
        Case::NoProtocol => {
            let page = match &facts.router {
                RouterFacts::NoProtocol { gateway: Some(ip) } => {
                    format!(" (usually http://{ip})")
                }
                _ => String::new(),
            };
            (
                "The router does not allow automatic port forwarding.".into(),
                vec![
                    "The router answered none of the three protocols a program can use to open a port (PCP, NAT-PMP, UPnP). Either it does not support them or the setting is switched off.".into(),
                ],
                vec![
                    format!(
                        "Open the router's settings page{page} and switch on UPnP. Some routers call it NAT-PMP or port mapping. Core notices within a few minutes and opens the port by itself."
                    ),
                    manual_forward,
                    "If you cannot change the router (a shared building, a mobile hotspot, a router run by the provider), nothing on this computer can fix it. Ask whoever runs the router to do one of the two steps above.".into(),
                ],
            )
        }
        Case::SharedAddress { wan, seen } => (
            "The internet provider shares one public address between customers, so no port can be opened.".into(),
            vec![
                match seen {
                    None => format!(
                        "The router's internet address is {wan}, which is in the range providers use when many customers share one public address."
                    ),
                    Some(seen) => format!(
                        "The router says its internet address is {wan}, but the internet sees this computer as {seen}. Something between them rewrites the address: usually the provider sharing addresses, sometimes a VPN on this computer."
                    ),
                },
                "Incoming connections stop at the provider's equipment and never reach the router.".into(),
            ],
            vec![
                "Nothing on this computer or the router can fix it.".into(),
                "Ask the internet provider for a public IPv4 address. Some call it a static IP or opting out of CGNAT; it is often free or a small monthly fee.".into(),
                "If a VPN is running on this computer, turn it off: it has the same effect.".into(),
            ],
        ),
        Case::DoubleNat { wan } => (
            "There are two routers in a row, and only the inner one can be opened automatically.".into(),
            vec![format!(
                "The router Core talks to has the internet address {wan}. That is a private address, so a second router (often the provider's box) sits between it and the internet and still blocks the port."
            )],
            vec![
                "Set the provider's box to bridge mode (also called modem mode), so only one router is left. Core then opens the port by itself.".into(),
                format!(
                    "Or, in the provider's box, forward {protocol} port {port} to {wan}. Core keeps the inner router open."
                ),
                "If the outer box is not yours to change, nothing on this computer can fix it.".into(),
            ],
        ),
        Case::Refused => (
            "The router refused to open the port.".into(),
            vec![
                format!(
                    "The router supports port forwarding but answered: {}",
                    match &facts.router {
                        RouterFacts::Found { mapping: Err(refusal), .. } => refusal,
                        _ => "",
                    }
                ),
                "Usual causes: forwarding is set to read-only or \"secure mode\", the router only accepts requests from some devices, or its table of forwarded ports is full.".into(),
            ],
            vec![
                "In the router's UPnP settings, allow devices to add port mappings (switch off \"secure mode\" or \"read-only\" if present), then wait a few minutes.".into(),
                "Restart the router. That empties its list of forwarded ports.".into(),
                manual_forward,
            ],
        ),
        Case::ProviderBlocks => (
            "The router opened the port, but connections from the internet do not arrive.".into(),
            vec![
                format!(
                    "The router granted {}, and the address matches what the internet sees, yet the connection failed ({how}).",
                    match &facts.router {
                        RouterFacts::Found { mapping: Ok(external), .. } => {
                            format!("outside port {external}")
                        }
                        _ => "the port".into(),
                    }
                ),
                "Usual causes: the internet provider blocks incoming connections on this plan, or the router reports success without applying it.".into(),
            ],
            [
                firewall_fix,
                vec![
                    "Restart the router, then wait a few minutes for Core to try again.".into(),
                    "Check that the router's own firewall is not set to block all incoming connections.".into(),
                    "Ask the internet provider whether incoming connections are blocked on your plan. If they are, nothing on your side can fix it.".into(),
                ],
            ]
            .concat(),
        ),
    };
    Verdict { title, found, fix }
}

#[cfg(test)]
mod tests {
    use std::net::Ipv4Addr;

    use super::*;

    fn facts(router: RouterFacts, outside: Outside) -> Facts {
        Facts {
            what: "Minecraft server \"SMP\"".into(),
            port: 25565,
            transport: Transport::Tcp,
            local_ip: Ipv4Addr::new(192, 168, 1, 20).into(),
            listening: true,
            firewall: Firewall::Open,
            router,
            off: None,
            outside,
        }
    }

    fn granted() -> RouterFacts {
        RouterFacts::Found {
            protocols: "UPnP".into(),
            wan_ip: Some(Ipv4Addr::new(203, 0, 113, 9).into()),
            mapping: Ok(25565),
        }
    }

    #[test]
    fn a_core_that_does_not_forward_says_why_and_how_to_join() {
        let mut facts =
            facts(RouterFacts::NotAsked, Outside::NotChecked("off".into()));
        facts.off = Some(Off::LocalOnly);
        let diagnosis = diagnose(&facts);
        assert_eq!(diagnosis.case, Case::NotAsked);
        assert_eq!(
            diagnosis.fix[0],
            "Players on this computer join at localhost:25565."
        );
    }

    #[test]
    fn a_blocking_local_firewall_is_named_before_the_router() {
        let mut facts =
            facts(granted(), Outside::NotChecked("not signed in".into()));
        facts.firewall = Firewall::Blocked {
            found: "Windows Firewall has no rule for port 25565".into(),
            fix: vec!["run this".into()],
        };
        let diagnosis = diagnose(&facts);
        assert_eq!(diagnosis.case, Case::Firewall);
        assert_eq!(diagnosis.fix, vec!["run this".to_string()]);
    }

    #[test]
    fn the_report_names_what_was_tested_found_and_how_to_fix_it() {
        let facts = facts(
            RouterFacts::NoProtocol {
                gateway: Some(Ipv4Addr::new(192, 168, 1, 1)),
            },
            Outside::NotChecked("this Core is not signed in".into()),
        );
        let report = diagnose(&facts).render(&facts);
        assert!(report.contains("NOT reachable from the internet: Minecraft server \"SMP\" (port 25565)"));
        assert!(report.contains("[FAIL] Ask the router at 192.168.1.1"));
        assert!(report.contains("What was found"));
        assert!(report.contains(
            "1. Open the router's settings page (usually http://192.168.1.1)"
        ));
        assert!(report.contains("to address 192.168.1.20, inside port 25565"));
    }
}
