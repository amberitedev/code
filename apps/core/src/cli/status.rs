//! `copal status` and `copal logs`: Core as it is now.

use std::{
    net::{IpAddr, SocketAddr},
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
        /// Where players on this network join, with each server's game port.
        lan_ip: Option<IpAddr>,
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
    let lan_ip = lan_ip();
    let joins: Vec<String> = servers
        .iter()
        .filter_map(|server| join(server, lan_ip))
        .collect();
    if !servers.is_empty() {
        let mut lines = vec![
            servers::count(&servers),
            // Drawn for a reader either way: `copal list` is the one for scripts.
            servers::table(&servers, true),
        ];
        // A terminal ends on them, unless something needs saying more.
        if !ui.terminal() {
            lines.extend(joins.iter().cloned());
        }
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
            None if !joins.is_empty() => joins.join("\n"),
            None if servers.is_empty() => servers::NO_SERVERS.to_owned(),
            None => "Start one with: copal start".to_owned(),
        });
    }
    Ok(Done::ok(&Status {
        state: if pairing.paired {
            Place::Running
        } else {
            Place::NotPaired
        },
        lan_ip,
        health,
        update,
        machine,
        pairing,
        servers,
    }))
}

/// Where players on this network join this computer: the address Core listens on, or this
/// computer's own when it listens on all of them.
pub(super) fn lan_ip() -> Option<IpAddr> {
    let bind = config::Config::load().ok()?.bind;
    if bind.is_unspecified() {
        crate::network::public_ip::local_ipv4().map(IpAddr::V4)
    } else {
        Some(bind)
    }
}

/// `Join Survival at 192.168.1.5:25565 on this network, 203.0.113.4:25565 from the internet`,
/// for a server that runs.
fn join(server: &Server, lan_ip: Option<IpAddr>) -> Option<String> {
    if server.power_state != ServerPower::Running {
        return None;
    }
    let at = addresses(server, lan_ip);
    (!at.is_empty()).then(|| {
        format!("Join {} at {}", super::safe(&server.name), at.join(", "))
    })
}

/// Where players join `server`: on this network, and from the internet when it is reachable
/// from there.
pub(super) fn addresses(
    server: &Server,
    lan_ip: Option<IpAddr>,
) -> Vec<String> {
    let lan = lan_ip.map(|ip| {
        format!(
            "{} on this network",
            SocketAddr::new(ip, server.net.game_port)
        )
    });
    let outside = server.net.outside.as_ref().map(|outside| {
        format!("{}:{} from the internet", outside.ip, outside.port)
    });
    lan.into_iter().chain(outside).collect()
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
    let folder = Paths::new(config::data_dir()).logs();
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
            // Through its parts, so the separators are this OS's own.
            let folder: PathBuf = folder.components().collect();
            println!("{}", ui::dim(format!("Log files: {}", folder.display())));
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
    Ok(Done::ok(&()))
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
    let line = match line.split_once(' ') {
        Some((time, rest)) => {
            match time.parse::<chrono::DateTime<chrono::Utc>>() {
                Ok(time) => format!(
                    "{} {rest}",
                    time.with_timezone(&chrono::Local).format("%b %d %H:%M:%S")
                ),
                Err(_) => line.to_owned(),
            }
        }
        None => line.to_owned(),
    };
    if let Some((before, after)) = line.split_once(" ERROR ") {
        format!("{}{}{after}", ui::dim(before), ui::red(" ERROR "))
    } else if let Some((before, after)) = line.split_once(" WARN ") {
        format!("{}{}{after}", ui::dim(before), ui::yellow(" WARN "))
    } else if let Some((before, after)) = line.split_once(" INFO ") {
        format!("{}{after}", ui::dim(format!("{before} INFO ")))
    } else {
        line
    }
}

#[cfg(test)]
mod tests {
    use super::unseen;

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
}
