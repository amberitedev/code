//! `copal status`, and Core's debug log for `copal logs --debug`.

use std::{path::PathBuf, time::Duration};

use color_eyre::eyre::Result;
use contracts::{
    Empty,
    core::{
        CheckHealth, GetLogs, GetMachine, GetPairing, GetStorage, GetUpdate,
        Health, LogsQuery, Machine, PairingStatus, Reach, ReachabilityReport,
        Server, StorageStatus, UpdateStatus,
    },
};
use serde::Serialize;
use sharing_client::disk::label;

use super::{
    Client, Done,
    call::call,
    client::Unreachable,
    draw,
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
        sharing: Option<StorageStatus>,
        servers: Vec<Server>,
    }
    ui.begin();
    let health = call::<CheckHealth>(client, &(), &(), Empty).await?;
    let update = call::<GetUpdate>(client, &(), &(), Empty).await?;
    let machine = call::<GetMachine>(client, &(), &(), Empty).await?;
    let pairing = call::<GetPairing>(client, &(), &(), Empty).await?;
    let sharing = call::<GetStorage>(client, &(), &(), Empty).await.ok();
    let servers = servers::all(client).await?;
    let disk = crate::api::disk::space(&config::data_dir()).ok();

    let news = update::news(&update);
    if ui.terminal() {
        let mut rows: Vec<Vec<String>> = Vec::new();
        if let Some(owner) = &pairing.owner {
            rows.push(vec![
                draw::ink("Account", draw::LABEL),
                draw::ink(super::safe(owner), draw::VALUE),
            ]);
        }
        rows.extend(cpu_row(&machine));
        rows.extend(memory_row(&machine));
        rows.extend(disk.map(|disk| disk_row(disk, sharing.as_ref())));
        rows.extend(network_row(&pairing, &machine, &servers));
        let mut block = vec![draw::strong("Running", draw::WHITE)];
        block.extend(draw::columns(None, &rows));
        ui.say(Mark::Up, block.join("\n"));
    } else {
        let mut lines = vec!["Running".to_owned()];
        if let Some(owner) = &pairing.owner {
            lines.push(format!("Account: {}", super::safe(owner)));
        }
        if let Some(total) = machine.memory_mb {
            lines.push(format!(
                "Memory: {} GB allocated to servers, of {} GB",
                gb(machine.assigned_mb.max(0) as u64),
                gb(total)
            ));
        }
        if let Some((total, free)) = disk {
            lines.push(format!(
                "Disk: {} free of {}",
                label(free),
                label(total)
            ));
        }
        ui.say(Mark::Up, lines.join("\n"));
    }
    if !pairing.paired {
        ui.say(Mark::Warning, "Not logged in, so your App can't reach it. Log in with: copal login");
    }
    if let Some(warning) = &machine.warning {
        ui.say(Mark::Warning, warning);
    }
    match &news {
        Some((true, text)) => ui.say(Mark::Warning, text),
        Some((false, text)) => ui.say(Mark::Info, text),
        None => {}
    }
    if servers.is_empty() {
        if !ui.terminal() {
            ui.say(Mark::Info, servers::NO_SERVERS);
        }
    } else if ui.terminal() {
        let local = crate::network::public_ip::local_ipv4();
        for (group, block) in servers::groups(&servers, false, local) {
            ui.say(group_mark(group), block);
        }
    } else {
        ui.say(Mark::Done, servers::table(&servers));
    }
    if ui.terminal() {
        let blocked = blocked(&machine, &servers);
        let warned = machine.warning.is_some()
            || news.as_ref().is_some_and(|(warning, _)| *warning);
        let problem = servers
            .iter()
            .any(|server| servers::group(server) == servers::Group::Problems);
        if servers.is_empty() {
            ui.outro(servers::NO_SERVERS);
        } else if problem {
            ui.outro(servers::next_step(&servers));
        } else if blocked {
            ui.outro(draw::hint(
                "Something is blocked. See what with",
                "copal network",
            ));
        } else if warned {
            ui.outro(draw::hint("Find out more with", "copal doctor"));
        } else {
            ui.outro(servers::next_step(&servers));
        }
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
        sharing,
        servers,
    }))
}

fn group_mark(group: servers::Group) -> Mark {
    match group {
        servers::Group::Online => Mark::Up,
        servers::Group::Problems => Mark::Problem,
        servers::Group::Offline => Mark::Info,
    }
}

/// The width of the meters on the status screen.
const METER: usize = 24;

/// Memory: what the servers may use together (allocated), against the machine's.
/// Memory: what this computer uses now, what the servers may use together (allocated), and
/// what is neither.
fn memory_row(machine: &Machine) -> Option<Vec<String>> {
    let total = machine.memory_mb?;
    let allocated = machine.assigned_mb.max(0) as u64;
    let used = machine.memory_used_mb;
    let free = total.saturating_sub(allocated.max(used.unwrap_or(0)));
    let mut figures: Vec<String> = used
        .map(|used| draw::figure(format!("{} GB", gb(used)), "used"))
        .into_iter()
        .collect();
    figures.push(draw::figure(format!("{} GB", gb(allocated)), "allocated"));
    figures.push(draw::figure(format!("{} GB", gb(free)), "free"));
    Some(vec![
        draw::ink("Memory", draw::LABEL),
        draw::meter(
            used.unwrap_or(0) as f64,
            allocated as f64,
            total as f64,
            draw::OK,
            METER,
        ),
        figures.join("  "),
    ])
}

/// CPU: what this computer uses now, of all its threads. Nothing is allocated.
fn cpu_row(machine: &Machine) -> Option<Vec<String>> {
    let used = f64::from(machine.cpu_percent?);
    Some(vec![
        draw::ink("CPU", draw::LABEL),
        draw::meter(used, 0.0, 100.0, draw::ACCENT, METER),
        [
            draw::figure(format!("{used:.0}%"), "used"),
            draw::ink(format!("of {} threads", machine.cpus), draw::LABEL),
        ]
        .join("  "),
    ])
}

/// Disk: everything on it, the space promised to sharing and not filled yet, and what is free.
fn disk_row(
    (total, free): (u64, u64),
    sharing: Option<&StorageStatus>,
) -> Vec<String> {
    let used = total.saturating_sub(free);
    let promised = sharing
        .filter(|sharing| sharing.enabled)
        .map_or(0, |sharing| {
            sharing.cap.saturating_sub(sharing.used).min(free)
        });
    let mut figures = vec![draw::figure(label(used), "used")];
    if promised > 0 {
        figures.push(draw::figure(label(promised), "allocated"));
    }
    figures.push(draw::figure(label(free - promised), "free"));
    vec![
        draw::ink("Disk", draw::LABEL),
        draw::meter(
            used as f64,
            (used + promised) as f64,
            total as f64,
            draw::WORLD,
            METER,
        ),
        figures.join("  "),
    ]
}

/// What reaches this computer, where Core knows: Amberite, players from the internet, and
/// friends downloading shares.
fn network_row(
    pairing: &PairingStatus,
    machine: &Machine,
    servers: &[Server],
) -> Option<Vec<String>> {
    let mut marks = vec![reach(
        "Amberite",
        Some(if pairing.paired {
            Reach::Reachable
        } else {
            Reach::Unreachable
        }),
    )];
    let internet = servers
        .iter()
        .filter_map(|server| server.reachability.as_ref())
        .map(|report| report.state);
    let internet = internet.reduce(|worst, state| {
        if state == Reach::Unreachable {
            state
        } else {
            worst
        }
    });
    marks.extend(
        internet.map(|state| reach("Players from the internet", Some(state))),
    );
    marks.extend(
        machine
            .store_reachability
            .as_ref()
            .map(|report| reach("Sharing", Some(report.state))),
    );
    Some(vec![draw::ink("Network", draw::LABEL), marks.join("   ")])
}

fn reach(what: &str, state: Option<Reach>) -> String {
    match state {
        Some(Reach::Reachable) => format!(
            "{} {}",
            draw::ink(ui::glyph("✔", "ok"), draw::OK),
            draw::ink(what, draw::VALUE)
        ),
        Some(Reach::Unverified) | None => format!(
            "{} {}",
            draw::ink(ui::glyph("◒", "?"), draw::WARN),
            draw::ink(what, draw::VALUE)
        ),
        Some(Reach::Unreachable) => format!(
            "{} {}",
            draw::ink(ui::glyph("✖", "x"), draw::BAD),
            draw::ink(what, draw::BAD)
        ),
    }
}

/// Something that should reach this computer cannot.
fn blocked(machine: &Machine, servers: &[Server]) -> bool {
    let unreachable =
        |report: &ReachabilityReport| report.state == Reach::Unreachable;
    machine.store_reachability.as_ref().is_some_and(unreachable)
        || servers
            .iter()
            .filter_map(|server| server.reachability.as_ref())
            .any(unreachable)
}

/// Megabytes as gigabytes to one decimal, without a trailing `.0`.
fn gb(mb: u64) -> String {
    let gb = format!("{:.1}", mb as f64 / 1024.0);
    gb.strip_suffix(".0").map(str::to_owned).unwrap_or(gb)
}

/// `Paired. Account: ilai`.
pub fn paired(pairing: &PairingStatus) -> String {
    match account(pairing) {
        Some(account) => format!("Logged in. {account}"),
        None => "Logged in".into(),
    }
}

/// `Account: ilai`, when Core knows the name.
fn account(pairing: &PairingStatus) -> Option<String> {
    let owner = pairing.owner.as_ref()?;
    Some(format!("Account: {}", super::safe(owner)))
}

/// Lines read each second while following: more than Core writes in a second.
const FOLLOW_WINDOW: usize = 200;

/// `copal logs`: the end of Core's log, from Core. When Core does not answer, which is when
/// its log matters most, from the file itself, which an admin may read. With `since`, only the
/// lines written in that while. With `follow`, new lines as they come, until Ctrl+C.
pub async fn logs(
    ui: &Ui,
    client: &Client,
    count: Option<usize>,
    since: Option<Duration>,
    follow: bool,
    problems: bool,
) -> Result<Done> {
    #[derive(Serialize)]
    struct Logs {
        lines: Vec<String>,
        folder: PathBuf,
    }
    // Through its parts, so the separators are this OS's own.
    let folder: PathBuf =
        Paths::new(config::data_dir()).logs().components().collect();
    let count = count.unwrap_or(if since.is_some() { 1000 } else { 100 });
    let asked_at = chrono::Utc::now();
    let from = since.map(|since| asked_at - since);
    let query = LogsQuery {
        lines: Some(count),
        from,
        ..LogsQuery::default()
    };
    let (mut lines, from_core) =
        match call::<GetLogs>(client, &(), &query, Empty).await {
            Ok(logs) => (logs.lines, true),
            // Core is down, or refuses this user (root, under sudo): the file itself, then. An
            // answer Core did give, whatever it was, is not replaced by an old log.
            Err(error)
                if error.is::<Unreachable>()
                    || error.is::<super::client::Closed>() =>
            {
                let count = count.clamp(1, 1000);
                let lines = match from {
                    Some(from) => {
                        crate::api::logs::between(
                            &folder,
                            Some(from),
                            None,
                            count,
                        )
                        .0
                    }
                    None => crate::api::logs::tail(folder.clone(), count),
                };
                // Nothing in the range is an answer when the log itself can be read.
                let readable = !lines.is_empty()
                    || (from.is_some()
                        && !crate::api::logs::tail(folder.clone(), 1)
                            .is_empty());
                if !readable && !error.is::<Unreachable>() {
                    return Err(error);
                }
                if !readable {
                    ui.begin();
                    let mut stuck = super::client::why_unreachable();
                    // Where Core was set up there is a log, which only an admin may read: someone
                    // who is not one is told how. An admin who got nothing has no log to read.
                    if crate::daemon::service::state()
                        != crate::daemon::service::State::NotRegistered
                        && !crate::daemon::dev::active()
                        && !crate::daemon::install::is_admin()
                    {
                        stuck.next = crate::daemon::install::as_admin(
                            "Read its log with",
                            "copal logs --debug",
                        );
                    }
                    return Err(stuck.into());
                }
                (lines, false)
            }
            Err(error) => return Err(error),
        };
    // Followed, new lines are the ones after where the whole log ended, not the filtered lines.
    let whole = follow.then(|| lines.clone());
    if problems {
        lines.retain(|line| matches!(level(line), Some("WARN" | "ERROR")));
    }
    // No frame: a log is read, searched and copied as it is. Followed, `--json` is one object
    // per line, printed as it comes.
    let show = |line: &str| {
        if problems && !matches!(level(line), Some("WARN" | "ERROR")) {
            return;
        }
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
    let read = || async {
        let query = LogsQuery {
            lines: Some(FOLLOW_WINDOW),
            ..LogsQuery::default()
        };
        if from_core {
            // A Core that restarts does not answer for a moment.
            call::<GetLogs>(client, &(), &query, Empty)
                .await
                .map(|logs| logs.lines)
                .unwrap_or_default()
        } else {
            crate::api::logs::tail(folder.clone(), FOLLOW_WINDOW)
        }
    };
    // With `--last` and nothing that recent, where the log ended when it was asked, so a line
    // written since is still shown.
    let mut seen = match whole {
        Some(whole) if !whole.is_empty() => whole,
        _ => {
            let mut now = read().await;
            if let Some(after) = now.iter().position(|line| {
                crate::api::logs::time(line).is_some_and(|at| at >= asked_at)
            }) {
                now.truncate(after);
            }
            now
        }
    };
    let following = async {
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let next = read().await;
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

/// `--since`: `30s`, `10m`, `2h` or `1d`.
pub fn since(text: &str) -> Result<Duration, String> {
    let unit = text.len() - text.trim_end_matches(char::is_alphabetic).len();
    let (count, unit) = text.split_at(text.len() - unit);
    let count: u64 = count
        .parse()
        .map_err(|_| "a number and a unit, such as 10m".to_owned())?;
    let seconds = match unit {
        "s" => 1,
        "m" => 60,
        "h" => 60 * 60,
        "d" => 24 * 60 * 60,
        _ => return Err("the unit is s, m, h or d, as in 10m".into()),
    };
    // Past a century is a typo, and would overflow the time it is taken from.
    count
        .checked_mul(seconds)
        .filter(|seconds| *seconds <= 100 * 365 * 24 * 60 * 60)
        .map(Duration::from_secs)
        .ok_or_else(|| "at most 100 years, as in 36500d".to_owned())
}

/// A line's level, `WARN` or `ERROR` or another, as Core writes it.
pub(super) fn level(line: &str) -> Option<&str> {
    parts(line).map(|(_, _, level, _)| level)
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
    use std::time::Duration;

    use super::{parts, since, unseen};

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

    #[test]
    fn since_takes_a_number_and_a_unit() {
        assert_eq!(since("10m"), Ok(Duration::from_secs(600)));
        assert_eq!(since("1d"), Ok(Duration::from_secs(86_400)));
        assert!(since("10").is_err());
        assert!(since("m").is_err());
        assert!(since("2w").is_err());
        assert!(since("307445734561825861m").is_err());
        assert!(since("10000000000000s").is_err());
    }
}
