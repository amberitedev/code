//! `copal status` and `copal logs`: Core as it is now.

use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::PathBuf,
    time::Duration,
};

use color_eyre::eyre::Result;
use contracts::{
    Empty,
    core::{
        CheckHealth, GetLogs, GetMachine, GetPairing, GetUpdate, Health,
        LogsQuery, Machine, PairingStatus, Server, ServerPower, UpdateStatus,
    },
};
use serde::Serialize;

use super::{
    Client, Done,
    call::call,
    client::Unreachable,
    home::Place,
    servers,
    ui::{self, Mark, Ui},
    update,
};
use crate::daemon::{config, paths::Paths};

/// `copal status`.
pub async fn run(ui: &Ui, client: &Client) -> Result<Done> {
    #[derive(Serialize)]
    struct Status {
        /// As `copal` alone says it.
        state: Place,
        health: Health,
        update: UpdateStatus,
        machine: Machine,
        pairing: PairingStatus,
        servers: Vec<Server>,
    }
    ui.begin();
    let health = call::<CheckHealth>(client, &(), &(), Empty).await?;
    let update = call::<GetUpdate>(client, &(), &(), Empty).await?;
    let machine = call::<GetMachine>(client, &(), &(), Empty).await?;
    let pairing = call::<GetPairing>(client, &(), &(), Empty).await?;
    let servers = servers::all(client).await?;

    let mut core = vec![format!("Amberite Core {} is running", health.version)];
    if pairing.paired {
        core.push(paired_with(&pairing));
    }
    if let Some(memory) = memory(&machine) {
        core.push(memory);
    }
    ui.say(Mark::Done, core.join("\n"));
    let news = update::news(&update);
    // A warning was shown: the doctor is where to look next.
    let warned = !pairing.paired
        || machine.warning.is_some()
        || news.as_ref().is_some_and(|(warning, _)| *warning);
    if !pairing.paired {
        ui.say(
            Mark::Warning,
            "Not paired with an Amberite account yet, so Amberite cannot use it.\nPair it with: copal pair",
        );
    }
    if let Some(warning) = &machine.warning {
        ui.say(Mark::Warning, warning);
    }
    match news {
        Some((true, text)) => ui.say(Mark::Warning, text),
        Some((false, text)) => ui.say(Mark::Info, text),
        None => {}
    }
    if !servers.is_empty() {
        let mut lines = vec![
            servers::count(&servers),
            // Drawn for a reader either way: `copal list` is the one for scripts.
            servers::table(&servers, true),
        ];
        lines.extend(servers.iter().filter_map(join));
        ui.say(Mark::Done, lines.join("\n"));
    } else if !ui.terminal() {
        ui.say(Mark::Info, servers::NO_SERVERS);
    }
    if ui.terminal() {
        // A crashed server is the App's to explain; everything else is the doctor's.
        let crashed = servers
            .iter()
            .find(|server| server.power_state == ServerPower::Crashed);
        ui.outro(match crashed {
            Some(server) => {
                let name = super::safe(&server.name);
                // Named only when `copal start` takes the name as it is: one plain word
                // that picks this server alone. The list to pick from, otherwise.
                let plain = name.starts_with(char::is_alphanumeric)
                    && name
                        .chars()
                        .all(|c| c.is_alphanumeric() || c == '-' || c == '_');
                let lower = name.to_lowercase();
                let picked = servers
                    .iter()
                    .filter(|other| {
                        other.server_id.starts_with(&lower)
                            || other.name.to_lowercase() == lower
                    })
                    .count();
                let named = if plain && picked == 1 {
                    format!(" {name}")
                } else {
                    String::new()
                };
                format!(
                    "{name} crashed. See why in Amberite, or start it again with: copal start{named}"
                )
            }
            None if warned => {
                "Something not working? Find out with: copal doctor".to_owned()
            }
            None if servers.is_empty() => servers::NO_SERVERS.to_owned(),
            None if !servers
                .iter()
                .any(|server| servers::is_up(server.power_state)) =>
            {
                "Start one with: copal start".to_owned()
            }
            None => "Nothing needs your attention.".to_owned(),
        });
    }
    Ok(Done::ok(&Status {
        state: if pairing.paired {
            Place::Running
        } else {
            Place::NotPaired
        },
        health,
        update,
        machine,
        pairing,
        servers,
    }))
}

/// `Join Survival at 192.168.1.5:25565 on this network, 203.0.113.4:25565 from the internet`,
/// for a server that runs.
fn join(server: &Server) -> Option<String> {
    if server.power_state != ServerPower::Running {
        return None;
    }
    let at = addresses(server, crate::network::public_ip::local_ipv4());
    (!at.is_empty()).then(|| {
        format!("Join {} at {}", super::safe(&server.name), at.join(", "))
    })
}

/// Where players join `server`: on this computer when Core only listens there, otherwise on
/// this network, and from the internet when it is reachable from there. `this_computer` is
/// this computer's address on its network.
pub(super) fn addresses(
    server: &Server,
    this_computer: Option<Ipv4Addr>,
) -> Vec<String> {
    // Core's join address: its own when it listens on one, otherwise its public one, which
    // is no address on this network.
    let ip = server
        .net
        .ip
        .as_deref()
        .and_then(|ip| ip.parse::<IpAddr>().ok());
    let lan = match ip {
        Some(ip) if ip.is_loopback() => Some(format!(
            "{} on this computer",
            SocketAddr::new(ip, server.net.game_port)
        )),
        Some(ip) if on_a_network(ip) => Some(format!(
            "{} on this network",
            SocketAddr::new(ip, server.net.game_port)
        )),
        _ => this_computer.map(|ip| {
            format!(
                "{} on this network",
                SocketAddr::new(IpAddr::V4(ip), server.net.game_port)
            )
        }),
    };
    let outside = server.net.outside.as_ref().map(|outside| {
        format!("{}:{} from the internet", outside.ip, outside.port)
    });
    lan.into_iter().chain(outside).collect()
}

/// An address that only reaches this network: a private or link-local one.
fn on_a_network(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_private() || ip.is_link_local(),
        IpAddr::V6(ip) => ip.is_unique_local() || ip.is_unicast_link_local(),
    }
}

/// `Paired with ilai`, or that it is not paired.
pub fn paired_with(pairing: &PairingStatus) -> String {
    match (pairing.paired, &pairing.owner) {
        (true, Some(owner)) => format!("Paired with {}", super::safe(owner)),
        (true, None) => "Paired with an Amberite account".into(),
        (false, _) => "Not paired with an Amberite account".into(),
    }
}

/// How much of the machine's memory the servers may use together.
fn memory(machine: &Machine) -> Option<String> {
    let gb = |mb: f64| format!("{:.1} GB", mb / 1024.0);
    let total = machine.memory_mb.filter(|_| machine.assigned_mb > 0)?;
    Some(format!(
        "Servers are given {} of this computer's {} of memory",
        gb(machine.assigned_mb as f64),
        gb(total as f64)
    ))
}

/// Lines read each second while following: more than Core writes in a second.
const FOLLOW_WINDOW: usize = 200;

/// `copal logs`: the end of Core's log, from Core. When Core does not answer, which is when
/// its log matters most, from the file itself, which an admin may read. With `follow`, new
/// lines as they come, until Ctrl+C.
pub async fn logs(
    ui: &Ui,
    client: &Client,
    count: usize,
    follow: bool,
) -> Result<Done> {
    #[derive(Serialize)]
    struct Logs {
        lines: Vec<String>,
        folder: PathBuf,
    }
    // Through its parts, so the separators are this OS's own.
    let folder: PathBuf =
        Paths::new(config::data_dir()).logs().components().collect();
    let query = LogsQuery { lines: Some(count) };
    let (lines, from_core) = match call::<GetLogs>(client, &(), &query, Empty)
        .await
    {
        Ok(logs) => (logs.lines, true),
        // Core is down, or refuses this user (root, under sudo): the file itself, then. An
        // answer Core did give, whatever it was, is not replaced by an old log.
        Err(error)
            if error.is::<Unreachable>()
                || error.is::<super::client::Closed>() =>
        {
            let lines =
                crate::api::logs::tail(folder.clone(), count.clamp(1, 1000));
            if lines.is_empty() && !error.is::<Unreachable>() {
                return Err(error);
            }
            if lines.is_empty() {
                ui.begin();
                let mut stuck = super::client::why_unreachable();
                // Where Core was set up there is a log, which only an admin may read: someone
                // who is not one is told how. An admin who got nothing has no log to read.
                if crate::daemon::service::state()
                    != crate::daemon::service::State::NotRegistered
                    && !crate::daemon::install::is_admin()
                {
                    stuck.next = crate::daemon::install::as_admin(
                        "Read its log with",
                        "copal logs",
                    );
                }
                return Err(stuck.into());
            }
            (lines, false)
        }
        Err(error) => return Err(error),
    };
    // No frame: a log is read, searched and copied as it is. Followed, `--json` is one object
    // per line, printed as it comes.
    let show = |line: &str| {
        if ui.json() {
            if follow {
                println!("{}", serde_json::json!({ "line": line }));
            }
            return;
        }
        let line = super::safe(line);
        if ui.terminal() {
            println!("{}", ui::folded(&coloured(&line)));
        } else {
            ui.say(Mark::Info, line);
        }
    };
    lines.iter().for_each(|line| show(line));
    if !follow {
        if ui.terminal() {
            println!(
                "\n{}",
                ui::dim(format!("Log files: {}", folder.display()))
            );
        }
        return Ok(Done::ok(&Logs { lines, folder }));
    }
    let mut seen = lines;
    let following = async {
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let query = LogsQuery {
                lines: Some(FOLLOW_WINDOW),
            };
            let next = if from_core {
                // A Core that restarts does not answer for a moment.
                call::<GetLogs>(client, &(), &query, Empty)
                    .await
                    .map(|logs| logs.lines)
                    .unwrap_or_default()
            } else {
                crate::api::logs::tail(folder.clone(), FOLLOW_WINDOW)
            };
            if next.is_empty() {
                continue;
            }
            unseen(&seen, &next).iter().for_each(|line| show(line));
            seen = next;
        }
    };
    tokio::select! {
        () = following => {}
        _ = tokio::signal::ctrl_c() => {}
    }
    // Every line is already printed, in `--json` too.
    Ok(Done::printed())
}

/// The lines of `next` after where `seen` ends in it. Both are the end of the same log, `next`
/// read later, so it may begin partway through `seen`. When `seen` ends nowhere in it, more was
/// written than one read holds, and all of it is new.
fn unseen<'a>(seen: &[String], next: &'a [String]) -> &'a [String] {
    (1..=next.len())
        .rev()
        .find(|&end| {
            let length = end.min(seen.len());
            length > 0 && next[end - length..end] == seen[seen.len() - length..]
        })
        .map_or(next, |end| &next[end..])
}

/// A log line for a terminal: its time as this computer's own, and its level standing out.
fn coloured(line: &str) -> String {
    let Some((time, gap, level, message)) = parts(line) else {
        return line.to_owned();
    };
    let time = time.with_timezone(&chrono::Local).format("%b %d %H:%M:%S");
    let head = ui::dim(format!("{time} {gap}"));
    match level {
        "ERROR" => format!("{head}{} {message}", ui::red(level)),
        "WARN" => format!("{head}{} {message}", ui::yellow(level)),
        _ => format!("{} {message}", ui::dim(format!("{time} {gap}{level}"))),
    }
}

/// A log line's time, the gap that lines its level up, its level, and its message, as Core
/// writes them: `2026-01-02T03:04:05Z  INFO copal: started`.
fn parts(
    line: &str,
) -> Option<(chrono::DateTime<chrono::Utc>, &str, &str, &str)> {
    let (time, rest) = line.split_once(' ')?;
    let time = time.parse().ok()?;
    let level = rest.trim_start();
    let gap = &rest[..rest.len() - level.len()];
    let (level, message) = level.split_once(' ').unwrap_or((level, ""));
    Some((time, gap, level, message))
}

#[cfg(test)]
mod tests {
    use super::{parts, unseen};

    fn lines(text: &str) -> Vec<String> {
        text.split(' ').map(str::to_owned).collect()
    }

    #[test]
    fn following_prints_each_line_once() {
        let seen = lines("a b c d");
        // Two new lines, the window moved by two.
        assert_eq!(unseen(&seen, &lines("c d e f")), lines("e f"));
        // Nothing new.
        assert_eq!(unseen(&seen, &lines("c d")), [] as [String; 0]);
        // More was written than one read holds: all of it is new.
        assert_eq!(unseen(&seen, &lines("x y")), lines("x y"));
        // A read that goes further back than what was seen.
        assert_eq!(unseen(&lines("c d"), &lines("a b c d")), [] as [String; 0]);
        assert_eq!(unseen(&lines("c d"), &lines("b c d e")), lines("e"));
        // Nothing seen yet.
        assert_eq!(unseen(&[], &lines("a")), lines("a"));
    }

    #[test]
    fn a_line_has_its_level_after_its_time_whatever_its_message_says() {
        let (_, gap, level, message) =
            parts("2026-01-02T03:04:05Z  INFO copal: saw ERROR here").unwrap();
        assert_eq!(
            (gap, level, message),
            (" ", "INFO", "copal: saw ERROR here")
        );
        assert!(parts("not a log line").is_none());
    }
}
