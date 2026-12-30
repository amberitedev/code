//! What Core lets through this computer's own firewall. `core-cli setup` opens it once, as admin,
//! for Core's port (TCP for the store and UDP for Connect) and the server port range, and
//! `core-cli uninstall` closes it again. Core never runs a firewall tool after that, so it needs
//! no permission to. `core-cli doctor` checks the rules are still there, and `core-cli doctor fix`
//! opens it again.

use std::ops::RangeInclusive;

use connect::firewall::{FirewallError, Found, Kind, Ports, Rule};

/// Ports Core hands to servers, lowest first. The firewall is opened for all of them at install.
pub const SERVER_PORTS: RangeInclusive<u16> = 25565..=25664;

const NAME: &str = "Amberite Core";

/// Whether this computer's firewall still has what [`open`] adds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Rules {
    Open,
    /// `found` is one sentence, ready to print.
    Missing {
        found: String,
    },
    /// `why` is ready to print.
    Unknown {
        why: String,
    },
}

fn rule(core_port: u16) -> Rule {
    let mut tcp = vec![SERVER_PORTS];
    if !SERVER_PORTS.contains(&core_port) {
        tcp.insert(0, core_port..=core_port);
    }
    Rule {
        name: NAME,
        ports: Ports {
            tcp,
            udp: std::iter::once(core_port..=core_port).collect(),
        },
    }
}

/// Allow Core's port and the server port range in. Returns what was changed, to print. Running
/// it again replaces the rules it made.
pub fn open(core_port: u16) -> Result<Vec<String>, FirewallError> {
    let rule = rule(core_port);
    let ports = listed(&rule.ports).join(" and ");
    Ok(rule
        .open()?
        .into_iter()
        .map(|kind| format!("{kind}: allowed {ports}"))
        .collect())
}

/// Remove what `open` added. Rules that are already gone are skipped.
pub fn close(core_port: u16) -> Result<Vec<String>, FirewallError> {
    let rule = rule(core_port);
    let ports = listed(&rule.ports).join(" and ");
    Ok(rule
        .close()?
        .into_iter()
        .map(|kind| format!("{kind}: no longer allows {ports}"))
        .collect())
}

/// Check the firewall for what [`open`] adds. Needs no admin on Windows; on Linux only root can
/// read the firewall.
pub fn check(core_port: u16) -> Rules {
    match rule(core_port).check() {
        Ok(found) => told(found),
        Err(error) => Rules::Unknown {
            why: error.to_string(),
        },
    }
}

fn told(found: Found) -> Rules {
    let (kind, missing) = match found {
        Found::Open => return Rules::Open,
        Found::NoRule(kind) => {
            return Rules::Missing {
                found: format!("{kind} has no \"{NAME}\" rule"),
            };
        }
        Found::Missing(kind, missing) => (kind, missing),
    };
    let who = match kind {
        Kind::Windows => format!("the \"{NAME}\" rule"),
        Kind::Ufw | Kind::Firewalld => kind.to_string(),
    };
    let ports = listed(&missing).join(" or ");
    Rules::Missing {
        found: if missing.tcp.is_empty() {
            format!("{who} allows TCP but not {ports}")
        } else {
            format!("{who} does not allow {ports}")
        },
    }
}

/// Ready to print: `TCP 16662`, `TCP 25565-25664`, `UDP 16662`.
fn listed(ports: &Ports) -> Vec<String> {
    let tcp = ports.tcp.iter().map(|range| ("TCP", range));
    let udp = ports.udp.iter().map(|range| ("UDP", range));
    tcp.chain(udp)
        .map(|(protocol, range)| match (range.start(), range.end()) {
            (low, high) if low == high => format!("{protocol} {low}"),
            (low, high) => format!("{protocol} {low}-{high}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(rules: Rules) -> String {
        match rules {
            Rules::Missing { found } => found,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn missing_ports_are_named_in_one_sentence() {
        let all = rule(16662).ports;
        assert_eq!(
            found(told(Found::Missing(Kind::Ufw, all.clone()))),
            "ufw does not allow TCP 16662 or TCP 25565-25664 or UDP 16662"
        );
        let udp = Ports { tcp: vec![], ..all };
        assert_eq!(
            found(told(Found::Missing(Kind::Windows, udp))),
            "the \"Amberite Core\" rule allows TCP but not UDP 16662"
        );
        assert_eq!(told(Found::Open), Rules::Open);
    }
}
