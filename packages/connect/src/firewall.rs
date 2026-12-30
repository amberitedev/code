//! This computer's own firewall: allow a program's ports in, check they still are, and take that
//! back. It answers with data, and the host says it in words.
//!
//! Windows: inbound rules under one name, for private networks only, so public Wi-Fi stays closed.
//! Linux: ufw and firewalld rules. macOS: the application firewall decides per program and is off
//! by default, so it is left alone.

use std::{fmt, io, ops::RangeInclusive};

/// What a program lets in.
#[derive(Debug, Clone)]
pub struct Rule {
    /// The name the firewall lists it under. Everything under this name is the program's own.
    pub name: &'static str,
    pub ports: Ports,
}

/// Ports by protocol.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Ports {
    pub tcp: Vec<RangeInclusive<u16>>,
    pub udp: Vec<RangeInclusive<u16>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Windows,
    Ufw,
    Firewalld,
}

impl fmt::Display for Kind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Windows => "Windows Firewall",
            Self::Ufw => "ufw",
            Self::Firewalld => "firewalld",
        })
    }
}

/// Whether the firewall still has what [`Rule::open`] adds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Found {
    /// It does, or no firewall is on.
    Open,
    /// This firewall has no rule of that name at all.
    NoRule(Kind),
    /// This firewall does not allow these.
    Missing(Kind, Ports),
}

#[derive(Debug, thiserror::Error)]
pub enum FirewallError {
    #[error("only root can read the firewall")]
    NotRoot,
    #[error("could not read {0}'s rules: {1}")]
    Unreadable(Kind, #[source] io::Error),
    #[error("{0} would not list its ports")]
    Silent(Kind),
    #[error("could not run {program}: {error}")]
    Run {
        program: &'static str,
        #[source]
        error: io::Error,
    },
    #[error("{command} failed: {output}")]
    Failed { command: String, output: String },
}

impl Rule {
    /// Whether the firewall still lets these ports in. Needs no admin on Windows; on Linux only
    /// root can read the firewall.
    pub fn check(&self) -> Result<Found, FirewallError> {
        platform::check(self)
    }

    /// Let the ports in. Needs admin. Running it again replaces the rules it made. Answers with
    /// the firewalls it changed.
    pub fn open(&self) -> Result<Vec<Kind>, FirewallError> {
        platform::open(self)
    }

    /// Take back what [`open`](Self::open) added. Rules that are already gone are skipped.
    pub fn close(&self) -> Result<Vec<Kind>, FirewallError> {
        platform::close(self)
    }
}

#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
impl Ports {
    /// What of `wanted` these do not cover.
    fn missing(&self, wanted: &Self) -> Self {
        let uncovered = |have: &[RangeInclusive<u16>],
                         want: &[RangeInclusive<u16>]| {
            want.iter()
                .filter(|range| {
                    !(*range).clone().all(|port| {
                        have.iter().any(|allowed| allowed.contains(&port))
                    })
                })
                .cloned()
                .collect()
        };
        Self {
            tcp: uncovered(&self.tcp, &wanted.tcp),
            udp: uncovered(&self.udp, &wanted.udp),
        }
    }

    fn judge(&self, kind: Kind, wanted: &Self) -> Found {
        let missing = self.missing(wanted);
        if missing == Self::default() {
            Found::Open
        } else {
            Found::Missing(kind, missing)
        }
    }
}

/// `16662` or `25565-25664`, with the separator this firewall uses.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
fn written(range: &RangeInclusive<u16>, separator: char) -> String {
    if range.start() == range.end() {
        range.start().to_string()
    } else {
        format!("{}{separator}{}", range.start(), range.end())
    }
}

/// Port ranges as firewalls write them: `16662`, `25565-25664`, `25565:25664`, or a list of them
/// with commas. Words such as `RPC` are skipped.
#[cfg_attr(not(any(windows, target_os = "linux", test)), allow(dead_code))]
fn port_ranges(spec: &str) -> impl Iterator<Item = RangeInclusive<u16>> {
    spec.split(',').filter_map(|part| {
        let (low, high) = part.split_once(['-', ':']).unwrap_or((part, part));
        Some(low.trim().parse().ok()?..=high.trim().parse().ok()?)
    })
}

/// What the active inbound rules named `name` allow, from rule strings as the registry keeps
/// them: `v2.30|Action=Allow|Active=TRUE|Dir=In|Protocol=17|LPort=16662|Name=...|`.
/// `None` when there is no such rule. The registry's form does not change with the display
/// language, unlike `netsh`'s output.
#[cfg(any(windows, test))]
fn windows_allowed(name: &str, rules: &[String]) -> Option<Ports> {
    let mut found = false;
    let mut allowed = Ports::default();
    for rule in rules {
        let fields: Vec<(&str, &str)> = rule
            .split('|')
            .filter_map(|field| field.split_once('='))
            .collect();
        let field = |key: &str| {
            fields
                .iter()
                .find(|(found, _)| *found == key)
                .map(|(_, value)| *value)
        };
        if field("Name") != Some(name) {
            continue;
        }
        found = true;
        if field("Action") != Some("Allow")
            || field("Active") != Some("TRUE")
            || field("Dir") != Some("In")
        {
            continue;
        }
        let list = match field("Protocol") {
            Some("6") => &mut allowed.tcp,
            Some("17") => &mut allowed.udp,
            _ => continue,
        };
        // A rule with many ports keeps them in several fields: `LPort`, `LPort2_10`, ...
        for (key, value) in &fields {
            if key.starts_with("LPort") {
                list.extend(port_ranges(value));
            }
        }
    }
    found.then_some(allowed)
}

/// What `ufw status` lists as allowed in, or `None` while ufw is inactive.
#[cfg(any(target_os = "linux", test))]
fn ufw_allowed(status: &str) -> Option<Ports> {
    if !status.lines().any(|line| line.trim() == "Status: active") {
        return None;
    }
    let mut allowed = Ports::default();
    for line in status.lines() {
        let mut words = line.split_whitespace();
        let (Some(to), Some(action)) = (words.next(), words.next()) else {
            continue;
        };
        if !action.starts_with("ALLOW") {
            continue;
        }
        // `ALLOW` and `ALLOW IN` let traffic in, `ALLOW OUT` and `ALLOW FWD` do not; and only a
        // rule from `Anywhere` lets everyone in.
        let from = match words.next() {
            Some("IN") => words.next(),
            from => from,
        };
        if !from.is_some_and(|from| from.starts_with("Anywhere")) {
            continue;
        }
        let (ports, protocol) = to.split_once('/').unwrap_or((to, ""));
        for range in port_ranges(ports) {
            if protocol != "udp" {
                allowed.tcp.push(range.clone());
            }
            if protocol != "tcp" {
                allowed.udp.push(range);
            }
        }
    }
    Some(allowed)
}

/// What `firewall-cmd --list-ports` lists: `16662/tcp 16662/udp 25565-25664/tcp`.
#[cfg(any(target_os = "linux", test))]
fn firewalld_allowed(ports: &str) -> Ports {
    let mut allowed = Ports::default();
    for entry in ports.split_whitespace() {
        let Some((ports, protocol)) = entry.split_once('/') else {
            continue;
        };
        let list = match protocol {
            "tcp" => &mut allowed.tcp,
            "udp" => &mut allowed.udp,
            _ => continue,
        };
        list.extend(port_ranges(ports));
    }
    allowed
}

/// Run a program that must succeed.
#[cfg(any(windows, target_os = "linux"))]
fn run(program: &'static str, args: &[&str]) -> Result<(), FirewallError> {
    let output = std::process::Command::new(program)
        .args(args)
        .output()
        .map_err(|error| FirewallError::Run { program, error })?;
    if output.status.success() {
        return Ok(());
    }
    Err(FirewallError::Failed {
        command: format!("{program} {}", args.join(" ")),
        output: format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout).trim(),
            String::from_utf8_lossy(&output.stderr).trim()
        ),
    })
}

#[cfg(windows)]
mod platform {
    use std::{io, process::Command, ptr};

    use windows_sys::Win32::{
        Foundation::{ERROR_MORE_DATA, ERROR_NO_MORE_ITEMS},
        System::Registry::{
            HKEY, HKEY_LOCAL_MACHINE, KEY_READ, REG_SZ, RegCloseKey,
            RegEnumValueW, RegOpenKeyExW,
        },
    };

    use super::{
        FirewallError, Found, Kind, Rule, run, windows_allowed, written,
    };

    /// Where Windows Firewall keeps its rules. Any account may read it.
    const RULES_KEY: &str = r"SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules";

    pub fn check(rule: &Rule) -> Result<Found, FirewallError> {
        let rules = registry_strings(HKEY_LOCAL_MACHINE, RULES_KEY)
            .map_err(|error| FirewallError::Unreadable(Kind::Windows, error))?;
        Ok(match windows_allowed(rule.name, &rules) {
            None => Found::NoRule(Kind::Windows),
            Some(allowed) => allowed.judge(Kind::Windows, &rule.ports),
        })
    }

    pub fn open(rule: &Rule) -> Result<Vec<Kind>, FirewallError> {
        let _ = close(rule);
        // Both rules go by one name, so `close` removes both.
        for (protocol, ports) in
            [("TCP", &rule.ports.tcp), ("UDP", &rule.ports.udp)]
        {
            if ports.is_empty() {
                continue;
            }
            let ports: Vec<_> =
                ports.iter().map(|range| written(range, '-')).collect();
            run(
                "netsh",
                &[
                    "advfirewall",
                    "firewall",
                    "add",
                    "rule",
                    &format!("name={}", rule.name),
                    "dir=in",
                    "action=allow",
                    &format!("protocol={protocol}"),
                    &format!("localport={}", ports.join(",")),
                    "profile=private",
                ],
            )?;
        }
        Ok(vec![Kind::Windows])
    }

    pub fn close(rule: &Rule) -> Result<Vec<Kind>, FirewallError> {
        let deleted = Command::new("netsh")
            .args(["advfirewall", "firewall", "delete", "rule"])
            .arg(format!("name={}", rule.name))
            .output()
            .map_err(|error| FirewallError::Run {
                program: "netsh",
                error,
            })?
            .status
            .success();
        Ok(deleted.then_some(Kind::Windows).into_iter().collect())
    }

    fn check_code(code: u32) -> io::Result<()> {
        if code == 0 {
            return Ok(());
        }
        Err(io::Error::from_raw_os_error(code as i32))
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    /// The data of every `REG_SZ` value of a registry key.
    fn registry_strings(key: HKEY, subkey: &str) -> io::Result<Vec<String>> {
        let mut opened = ptr::null_mut();
        // SAFETY: a valid key and subkey; the opened key is closed below.
        check_code(unsafe {
            RegOpenKeyExW(
                key,
                wide(subkey).as_ptr(),
                0,
                KEY_READ,
                &raw mut opened,
            )
        })?;
        let mut strings = Vec::new();
        // The longest value name the registry allows, plus its NUL.
        let mut name = vec![0u16; 16_384];
        let mut data = vec![0u16; 2048];
        let mut index = 0;
        let result = loop {
            let mut name_len = name.len() as u32;
            let mut data_len = (data.len() * 2) as u32;
            let mut kind = 0;
            // SAFETY: both buffers are as large as the lengths passed.
            let code = unsafe {
                RegEnumValueW(
                    opened,
                    index,
                    name.as_mut_ptr(),
                    &raw mut name_len,
                    ptr::null(),
                    &raw mut kind,
                    data.as_mut_ptr().cast(),
                    &raw mut data_len,
                )
            };
            match code {
                ERROR_NO_MORE_ITEMS => break Ok(strings),
                ERROR_MORE_DATA => {
                    data.resize((data_len as usize).div_ceil(2) + 1, 0);
                    continue;
                }
                0 if kind == REG_SZ => {
                    let units = &data[..(data_len as usize / 2)];
                    let units = units.strip_suffix(&[0]).unwrap_or(units);
                    strings.push(String::from_utf16_lossy(units));
                }
                0 => {}
                code => break Err(io::Error::from_raw_os_error(code as i32)),
            }
            index += 1;
        };
        // SAFETY: opened above and closed once.
        unsafe { RegCloseKey(opened) };
        result
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::process::Command;

    use super::{
        FirewallError, Found, Kind, Rule, firewalld_allowed, run, ufw_allowed,
        written,
    };

    /// What a program printed, in English, when it succeeded.
    fn stdout(program: &str, args: &[&str]) -> Option<String> {
        let output = Command::new(program)
            .args(args)
            .env("LC_ALL", "C")
            .output()
            .ok()?;
        output
            .status
            .success()
            .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
    }

    pub fn check(rule: &Rule) -> Result<Found, FirewallError> {
        if !nix::unistd::geteuid().is_root() {
            return Err(FirewallError::NotRoot);
        }
        let ufw = stdout("ufw", &["status"]).as_deref().and_then(ufw_allowed);
        if let Some(allowed) = ufw {
            let found = allowed.judge(Kind::Ufw, &rule.ports);
            if found != Found::Open {
                return Ok(found);
            }
        }
        if firewalld() {
            // A firewall that runs and will not say what it lets in is not an open one.
            let ports = stdout("firewall-cmd", &["--list-ports"])
                .ok_or(FirewallError::Silent(Kind::Firewalld))?;
            return Ok(
                firewalld_allowed(&ports).judge(Kind::Firewalld, &rule.ports)
            );
        }
        Ok(Found::Open)
    }

    /// ufw takes rules while it is off, so they apply when someone turns it on.
    fn ufw() -> bool {
        Command::new("ufw").arg("version").output().is_ok()
    }

    /// firewalld only takes rules while it runs.
    fn firewalld() -> bool {
        Command::new("firewall-cmd")
            .arg("--state")
            .output()
            .is_ok_and(|output| output.status.success())
    }

    /// Every port with its protocol, as a firewall takes it: `25565:25664/tcp`.
    fn entries(rule: &Rule, separator: char) -> Vec<String> {
        let tcp = rule.ports.tcp.iter().map(|range| (range, "tcp"));
        let udp = rule.ports.udp.iter().map(|range| (range, "udp"));
        tcp.chain(udp)
            .map(|(range, protocol)| {
                format!("{}/{protocol}", written(range, separator))
            })
            .collect()
    }

    fn firewalld_change(
        rule: &Rule,
        change: &str,
    ) -> Result<(), FirewallError> {
        let changes: Vec<_> = entries(rule, '-')
            .iter()
            .map(|entry| format!("--{change}-port={entry}"))
            .collect();
        let mut args = vec!["--permanent"];
        args.extend(changes.iter().map(String::as_str));
        run("firewall-cmd", &args)
    }

    pub fn open(rule: &Rule) -> Result<Vec<Kind>, FirewallError> {
        let mut done = Vec::new();
        if ufw() {
            for entry in entries(rule, ':') {
                run("ufw", &["allow", &entry, "comment", rule.name])?;
            }
            done.push(Kind::Ufw);
        }
        if firewalld() {
            firewalld_change(rule, "add")?;
            run("firewall-cmd", &["--reload"])?;
            done.push(Kind::Firewalld);
        }
        Ok(done)
    }

    pub fn close(rule: &Rule) -> Result<Vec<Kind>, FirewallError> {
        let mut done = Vec::new();
        if ufw() {
            let mut removed = false;
            for entry in entries(rule, ':') {
                removed |= run("ufw", &["delete", "allow", &entry]).is_ok();
            }
            if removed {
                done.push(Kind::Ufw);
            }
        }
        if firewalld() {
            let removed = firewalld_change(rule, "remove");
            run("firewall-cmd", &["--reload"])?;
            if removed.is_ok() {
                done.push(Kind::Firewalld);
            }
        }
        Ok(done)
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod platform {
    use super::{FirewallError, Found, Kind, Rule};

    pub fn check(_rule: &Rule) -> Result<Found, FirewallError> {
        Ok(Found::Open)
    }

    pub fn open(_rule: &Rule) -> Result<Vec<Kind>, FirewallError> {
        Ok(Vec::new())
    }

    pub fn close(_rule: &Rule) -> Result<Vec<Kind>, FirewallError> {
        Ok(Vec::new())
    }
}

#[cfg(test)]
mod tests {
    use std::iter;

    use super::*;

    const NAME: &str = "Peer";

    fn wanted() -> Ports {
        Ports {
            tcp: vec![16662..=16662, 25565..=25664],
            udp: iter::once(16662..=16662).collect(),
        }
    }

    fn only_udp() -> Ports {
        Ports {
            tcp: Vec::new(),
            udp: iter::once(16662..=16662).collect(),
        }
    }

    fn rule(protocol: u8, ports: &str) -> String {
        format!(
            "v2.33|Action=Allow|Active=TRUE|Dir=In|Protocol={protocol}|Profile=Private|{ports}|Name={NAME}|"
        )
    }

    fn missing(rules: &[String]) -> Ports {
        windows_allowed(NAME, rules).unwrap().missing(&wanted())
    }

    #[test]
    fn a_windows_rule_without_udp_is_found_missing() {
        // Ports split over two fields.
        let tcp = rule(6, "LPort=16662|LPort2_10=25565-25664");
        assert_eq!(missing(std::slice::from_ref(&tcp)), only_udp());
        assert_eq!(missing(&[tcp, rule(17, "LPort=16662")]), Ports::default());
    }

    #[test]
    fn only_active_inbound_rules_of_that_name_count() {
        let others = [
            rule(17, "LPort=16662").replace("Active=TRUE", "Active=FALSE"),
            rule(6, "LPort=16662,25565-25664").replace(NAME, "Other"),
            rule(6, "LPort=RPC"),
        ];
        assert_eq!(missing(&others), wanted());
        assert!(windows_allowed(NAME, &others[1..2]).is_none());
    }

    #[test]
    fn ufw_and_firewalld_lists_are_read() {
        let missing =
            |status: &str| ufw_allowed(status).unwrap().missing(&wanted());
        let status = "Status: active\n\nTo                         Action      From\n--                         ------      ----\n16662/tcp                  ALLOW       Anywhere                   # Peer\n25565:25664/tcp            ALLOW       Anywhere\n16662/tcp (v6)             ALLOW       Anywhere (v6)\n";
        assert_eq!(missing(status), only_udp());
        // A rule that lets traffic out lets nothing in, and neither does one for a single
        // address.
        let out = format!(
            "{status}16662/udp                  ALLOW OUT   Anywhere\n16662/udp                  ALLOW       192.0.2.10\n"
        );
        assert_eq!(missing(&out), only_udp());
        // A rule with no protocol allows both.
        let both = status.replace("16662/tcp ", "16662     ");
        assert_eq!(missing(&both), Ports::default());
        assert!(ufw_allowed("Status: inactive\n").is_none());
        assert_eq!(
            firewalld_allowed("16662/tcp 16662/udp 25565-25664/tcp\n")
                .missing(&wanted()),
            Ports::default()
        );
    }
}
