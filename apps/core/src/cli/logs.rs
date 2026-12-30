//! `core-cli logs`: what happened on this Core, from its event log, each problem with what to do.
//! In a terminal it opens a viewer of one day at a time; piped, and with `--json`, `--last`,
//! `-n` or `-f`, it prints and leaves. `--debug` is everything Core wrote, for bug reports.

use std::{collections::HashMap, time::Duration};

use crate::core_rpcs::ListEventLog;
use chrono::{DateTime, Local, TimeZone, Utc};
use color_eyre::eyre::{Result, bail};
rsfx::import!({ Action, ActionEntry, ActionUser, CrashCause, EventLevel, EventLogPage, SortOrder } from "@amberite/contracts/core");
use serde::Serialize;

use super::{
    Client, Done, draw, servers, status,
    ui::{self, Ui},
};

/// Every event, oldest first, by the Core's default page.
fn everything() -> ListEventLog {
    ListEventLog {
        from: None,
        to: None,
        server_id: None,
        problems_only: None,
        limit: None,
        order: None,
        cursor: None,
        after: None,
    }
}

/// What `core-cli logs` was asked for.
#[derive(Debug, Default)]
pub struct Query {
    pub server: Option<String>,
    pub debug: bool,
    pub problems: bool,
    pub follow: bool,
    pub last: Option<Duration>,
    pub lines: Option<usize>,
}

/// One event as `--json` prints it: Core's entry, with the words the text shows, so an agent
/// reads the same as a person.
#[derive(Debug, Serialize)]
struct Event {
    #[serde(flatten)]
    entry: ActionEntry,
    /// The server's name, while it exists.
    server: Option<String>,
    text: String,
    /// Why it happened and what to do, for a problem.
    help: Vec<String>,
}

/// `core-cli logs`.
pub async fn run(ui: &Ui, client: &Client, query: Query) -> Result<Done> {
    if query.debug {
        if query.server.is_some() {
            bail!(
                "--debug shows everything Amberite Core wrote, for every server. Leave out the server name"
            );
        }
        return status::logs(
            ui,
            client,
            query.lines,
            query.last,
            query.follow,
            query.problems,
        )
        .await;
    }
    let servers = servers::all(client).await?;
    let server_id = match &query.server {
        Some(name) => Some(servers::pick(&servers, name)?.server_id),
        None => None,
    };
    let names: HashMap<String, String> = servers
        .into_iter()
        .map(|server| (server.server_id, super::safe(&server.name)))
        .collect();
    let base = ListEventLog {
        server_id,
        problems_only: query.problems.then_some(true),
        ..everything()
    };
    let viewer = ui.terminal()
        && !query.follow
        && query.last.is_none()
        && query.lines.is_none();
    if viewer {
        return browse(ui, client, base, &names).await;
    }
    // Followed, what comes after the last event written now, whatever the filters: taken before
    // the first page, so an event written between the two is shown once. The newest by time,
    // then any written after it, since an event can carry an earlier time than it was written.
    let mut newest = 0;
    if query.follow {
        let mut after = None;
        loop {
            let page = client
                .call(ListEventLog {
                    limit: Some(if after.is_some() { 1000 } else { 1 }),
                    after,
                    ..everything()
                })
                .await?;
            let Some(last) = page.entries.last() else {
                break;
            };
            newest = last.id;
            if after.is_some() && page.next.is_none() {
                break;
            }
            after = Some(newest);
        }
    }
    // Printed: the last while asked for, or the last lines, newest at the bottom.
    let from = query.last.map(|last| {
        Utc::now() - chrono::Duration::from_std(last).unwrap_or_default()
    });
    let mut entries = fetch(
        client,
        ListEventLog {
            from: from.map(Into::into),
            ..base.clone()
        },
        query
            .lines
            .unwrap_or(if from.is_some() { 5000 } else { 100 }),
    )
    .await?;
    let events: Vec<Event> = entries
        .drain(..)
        .map(|entry| event(entry, &names))
        .collect();
    if !ui.json() || query.follow {
        for event in &events {
            show(ui, event);
        }
    }
    if !query.follow {
        return Ok(Done::ok(&events));
    }
    // Followed: each new event as it comes, until Ctrl+C. `--json` prints one per line.
    let mut follow =
        Follow::new(newest, events.iter().map(|event| event.entry.id));
    let following = async {
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let page = client
                .call(ListEventLog {
                    after: Some(follow.after),
                    limit: Some(1000),
                    ..base.clone()
                })
                .await;
            // A Core that restarts does not answer for a moment.
            let Ok(page) = page else { continue };
            for entry in follow.fresh(page.entries) {
                show(ui, &event(entry, &names));
            }
        }
    };
    tokio::select! {
        () = following => {}
        _ = tokio::signal::ctrl_c() => {}
    }
    Ok(Done::printed())
}

/// Where `core-cli logs -f` picks up: after `newest`, the last event written before the first
/// page, not after the last one shown, since an event written in between can fall outside that
/// page's time range. What the page did show is not shown again.
struct Follow {
    after: i64,
    shown: std::collections::HashSet<i64>,
}

impl Follow {
    fn new(newest: i64, shown: impl Iterator<Item = i64>) -> Self {
        Self {
            after: newest,
            shown: shown.filter(|id| *id > newest).collect(),
        }
    }

    /// The entries of a poll to show, oldest first, moving past every one of them.
    fn fresh(&mut self, page: Vec<ActionEntry>) -> Vec<ActionEntry> {
        if let Some(last) = page.last() {
            self.after = last.id;
        }
        page.into_iter()
            .filter(|entry| !self.shown.contains(&entry.id))
            .collect()
    }
}

/// Up to `limit` entries of `query`, oldest first, keeping the newest when there are more.
async fn fetch(
    client: &Client,
    query: ListEventLog,
    limit: usize,
) -> Result<Vec<ActionEntry>> {
    let mut entries = Vec::new();
    let mut cursor = None;
    loop {
        let page: EventLogPage = client
            .call(ListEventLog {
                order: Some(SortOrder::Desc),
                limit: Some(1000),
                cursor,
                ..query.clone()
            })
            .await?;
        entries.extend(page.entries);
        match page.next {
            Some(next) if entries.len() < limit => cursor = Some(next),
            _ => break,
        }
    }
    entries.truncate(limit);
    entries.reverse();
    Ok(entries)
}

/// One event in a terminal, or as one plain line, or with `--json` while following.
fn show(ui: &Ui, event: &Event) {
    if ui.json() {
        println!(
            "{}",
            serde_json::to_string(event).expect("events serialize")
        );
        return;
    }
    if ui.terminal() {
        for line in event_lines(event, true) {
            println!("{line}");
        }
        return;
    }
    let level = match event.entry.level {
        EventLevel::Info => "info",
        EventLevel::Warning => "warning",
        EventLevel::Problem => "problem",
    };
    let mut line =
        format!("{}\t{level}\t{}", event.entry.at.to_rfc3339(), event.text);
    for help in &event.help {
        line.push(' ');
        line.push_str(help);
    }
    println!("{line}");
}

/// An event's lines for a terminal: its time, a mark and what happened, then for a problem why
/// and what to do. `date` adds the day before the time, where events of many days mix.
fn event_lines(event: &Event, date: bool) -> Vec<String> {
    let time = event.entry.at.with_timezone(&Local);
    let time = if date {
        time.format("%b %d %H:%M").to_string()
    } else {
        time.format("%H:%M").to_string()
    };
    let (mark, colour) = match (&event.entry.level, &event.entry.action) {
        (EventLevel::Problem, _) => (ui::glyph("✖", "x"), draw::BAD),
        (EventLevel::Warning, _) => (ui::glyph("▲", "!"), draw::WARN),
        (_, Action::ServerStarted {} | Action::CoreStarted { .. }) => {
            (ui::glyph("▶", ">"), draw::OK)
        }
        (_, Action::PlayerJoined { .. } | Action::PlayerLeft { .. }) => {
            (" ".to_owned(), draw::LABEL)
        }
        _ => (ui::glyph("·", "-"), draw::VALUE),
    };
    let quiet = matches!(
        event.entry.action,
        Action::PlayerJoined { .. } | Action::PlayerLeft { .. }
    );
    let text_colour = match event.entry.level {
        EventLevel::Problem => draw::BAD,
        EventLevel::Warning => draw::WARN,
        EventLevel::Info if quiet => draw::LABEL,
        EventLevel::Info => draw::VALUE,
    };
    let indent = " ".repeat(console::measure_text_width(&time) + 4);
    let mut lines = vec![format!(
        "{}  {} {}",
        draw::ink(&time, draw::LABEL),
        draw::ink(mark, colour),
        draw::ink(&event.text, text_colour)
    )];
    lines.extend(
        event
            .help
            .iter()
            .map(|help| format!("{indent}{}", draw::ink(help, draw::LABEL))),
    );
    lines
}

/// What an entry says, in words: the server's name where it has one, and who did it.
fn event(entry: ActionEntry, names: &HashMap<String, String>) -> Event {
    let server = entry
        .server_id
        .as_ref()
        .and_then(|id| names.get(id).cloned());
    let name = server.clone().unwrap_or_else(|| "A server".to_owned());
    let by = match &entry.actor {
        ActionUser::User { .. } => " in Amberite",
        ActionUser::Cli {} => " with core-cli",
        ActionUser::Schedule {} => " on its schedule",
        ActionUser::CrashRestart {} => " after it crashed",
        ActionUser::Core {} => "",
    };
    let argument = super::servers::argument(
        &name,
        entry.server_id.as_deref().unwrap_or_default(),
    );
    let mut help = Vec::new();
    let text = match &entry.action {
        Action::SignedIn { device_name, .. } => {
            format!("{} signed in", super::safe(device_name))
        }
        Action::SessionRevoked { .. } => "A device was signed out".into(),
        Action::ServerCreated {} => format!("{name} was created{by}"),
        Action::ServerDeleted {} => format!("{name} was deleted{by}"),
        Action::ServerStarted {} => format!("{name} started{by}"),
        Action::ServerStopped {} => format!("{name} stopped{by}"),
        Action::ServerRestarted {} => format!("{name} restarted{by}"),
        Action::ServerKilled {} => {
            format!("{name} was ended without saving{by}")
        }
        Action::ConsoleCommandExecuted { command } => {
            format!("{name} ran /{}{by}", super::safe(command))
        }
        Action::SettingsChanged {} => format!("{name}'s settings changed{by}"),
        Action::ContentChanged {} => format!("{name}'s mods changed{by}"),
        Action::WhitelistTurnedOn {} => {
            format!("{name}'s whitelist was turned on{by}")
        }
        Action::WhitelistTurnedOff {} => {
            format!("{name}'s whitelist was turned off{by}")
        }
        Action::PlayerAllowed { name: player } => {
            format!(
                "{} was added to {name}'s whitelist{by}",
                super::safe(player)
            )
        }
        Action::PlayerDisallowed { name: player } => {
            format!(
                "{} was taken off {name}'s whitelist{by}",
                super::safe(player)
            )
        }
        Action::PlayerBanned { name: player } => {
            format!("{} was banned from {name}{by}", super::safe(player))
        }
        Action::PlayerUnbanned { name: player } => {
            format!(
                "{} is no longer banned from {name}{by}",
                super::safe(player)
            )
        }
        Action::OperatorAdded { name: player } => {
            format!(
                "{} was made an operator of {name}{by}",
                super::safe(player)
            )
        }
        Action::OperatorRemoved { name: player } => {
            format!(
                "{} is no longer an operator of {name}{by}",
                super::safe(player)
            )
        }
        Action::BackupCreated { .. } => format!("Backed up {name}{by}"),
        Action::BackupRestored { .. } => {
            format!("{name} was restored from a backup{by}")
        }
        Action::BackupDeleted { .. } => {
            format!("A backup of {name} was deleted{by}")
        }
        Action::BackupRenamed { .. } => {
            format!("A backup of {name} was renamed{by}")
        }
        Action::BackupDownloaded { .. } => {
            format!("A backup of {name} was downloaded{by}")
        }
        Action::WorldDownloaded {} => {
            format!("{name}'s world was downloaded{by}")
        }
        Action::EulaAccepted {} => {
            format!("The Minecraft EULA was accepted{by}")
        }
        Action::CoreUpdated { version } => {
            format!("Amberite Core updated to {version}")
        }
        Action::CoreRolledBack { version } => {
            format!("Amberite Core went back to {version}")
        }
        Action::CorePaired {} => "Logged in to Amberite".into(),
        Action::CoreRemoved {} => "Logged out of Amberite".into(),
        Action::CoreStarted { version } => {
            format!("Amberite Core {version} started")
        }
        Action::ServerCrashed {
            cause, memory_mb, ..
        } => {
            match cause {
                Some(CrashCause::OutOfMemory) => {
                    let had = memory_mb
                        .map(|mb| format!("It had {} GB and needed more. ", gb(i64::from(mb))))
                        .unwrap_or_default();
                    help.push(format!(
                        "{had}Give it more memory in Amberite: {name} > Settings."
                    ));
                }
                Some(CrashCause::Killed) => help.push(
                    "Something outside Amberite ended Java, often the computer running out of memory. Close other programs, or give servers less memory in total."
                        .into(),
                ),
                Some(CrashCause::DidNotStart) => help.push(format!(
                    "It ended before anyone could join, often because of a missing mod or a port in use. See its last lines in Amberite: {name} > Console."
                )),
                None => help.push(format!(
                    "See its last lines in Amberite: {name} > Console."
                )),
            }
            help.push(format!(
                "Start it again with: core-cli start {argument}"
            ));
            let why = match cause {
                Some(CrashCause::OutOfMemory) => ": out of memory",
                Some(CrashCause::Killed) => ": ended from outside",
                Some(CrashCause::DidNotStart) => ": it did not start",
                None => "",
            };
            format!("{name} crashed{why}")
        }
        Action::ServerFrozen {} => {
            help.push(format!(
                "Players can't play until it answers. Restart it with: core-cli restart {argument}"
            ));
            format!("{name} stopped answering")
        }
        Action::PlayerJoined { name: player } => {
            format!("{} joined {name}", super::safe(player))
        }
        Action::PlayerLeft { name: player } => {
            format!("{} left {name}", super::safe(player))
        }
        Action::BackupFailed { error, .. } => {
            help.push(ui::sentence(&super::safe(error)));
            format!("A backup of {name} failed")
        }
        Action::ConnectionLost { problem } => {
            help.push(
                "Servers keep running and players still join. Your App reaches it only from your network until it is back."
                    .into(),
            );
            format!("Lost Amberite: {}", super::safe(problem))
        }
        Action::ConnectionRestored {} => "Connected to Amberite again".into(),
    };
    Event {
        entry,
        server,
        text,
        help,
    }
}

/// Megabytes as gigabytes, without a trailing `.0`.
fn gb(mb: i64) -> String {
    let gb = format!("{:.1}", mb as f64 / 1024.0);
    gb.strip_suffix(".0").map(str::to_owned).unwrap_or(gb)
}

/// The viewer: one day of events, newest at the bottom. ←→ change the day, ↑↓ scroll, p shows
/// only problems, c copies what is shown, q leaves it on the screen.
async fn browse(
    ui: &Ui,
    client: &Client,
    base: ListEventLog,
    names: &HashMap<String, String>,
) -> Result<Done> {
    let term = console::Term::stderr();
    let mut day = 0i64;
    let mut problems = base.problems_only == Some(true);
    let mut scroll = 0usize;
    let mut drawn = 0;
    let mut note = None;
    let mut loaded: Option<(i64, bool, Vec<Event>)> = None;
    loop {
        let (start, end) = day_bounds(day);
        if !matches!(&loaded, Some((at, only, _)) if *at == day && *only == problems)
        {
            let entries = fetch(
                client,
                ListEventLog {
                    from: Some(start.into()),
                    to: Some(end.into()),
                    problems_only: problems.then_some(true),
                    ..base.clone()
                },
                5000,
            )
            .await?;
            let events = entries
                .into_iter()
                .map(|entry| event(entry, names))
                .collect();
            loaded = Some((day, problems, events));
            scroll = 0;
        }
        let events = &loaded.as_ref().expect("just loaded").2;
        let body: Vec<String> = events
            .iter()
            .flat_map(|event| event_lines(event, false))
            .collect();
        let count = events
            .iter()
            .filter(|event| event.entry.level == EventLevel::Problem)
            .count();
        let title = day_title(start);
        let mut top = vec![draw::strong(
            format!("{} {title} {}", ui::glyph("◀", "<"), ui::glyph("▶", ">")),
            draw::WHITE,
        )];
        if problems {
            top.push(draw::ink("problems only", draw::BAD));
        } else if count > 0 {
            top.push(draw::ink(
                match count {
                    1 => "1 problem".to_owned(),
                    count => format!("{count} problems"),
                },
                draw::BAD,
            ));
        }
        if let Some(note) = note.take() {
            top.push(draw::ink(note, draw::LABEL));
        }
        let (rows, width) = term.size();
        let width = usize::from(width).max(1);
        let height = usize::from(rows).saturating_sub(6).max(5);
        // A line taller than the screen, such as a long error, is cut to fit, so a redraw never
        // scrolls the terminal and leaves rows it cannot clear.
        let body: Vec<String> = body
            .iter()
            .map(|line| {
                console::truncate_str(line, height * width - 1, "…")
                    .into_owned()
            })
            .collect();
        let end_at = body.len().saturating_sub(scroll);
        let first =
            end_at - draw::fitting(body[..end_at].iter().rev(), height, width);
        let shown = &body[first..end_at];
        let mut lines = vec![top.join("   "), String::new()];
        if shown.is_empty() {
            lines.push(draw::ink(
                if problems {
                    "No problems this day."
                } else {
                    "Nothing happened this day."
                },
                draw::LABEL,
            ));
        }
        lines.extend(shown.iter().cloned());
        let key = |key: &str, does: &str| {
            format!(
                "{} {}",
                draw::strong(key, draw::VALUE),
                draw::ink(does, draw::LABEL)
            )
        };
        lines.push(String::new());
        lines.push(
            [
                key("←→", "day"),
                key("↑↓", "scroll"),
                key("p", if problems { "everything" } else { "problems" }),
                key("c", "copy"),
                key("q", "quit"),
            ]
            .join("   "),
        );
        term.clear_last_lines(drawn)?;
        drawn = 0;
        for line in &lines {
            term.write_line(line)?;
            drawn += draw::rows(line, width);
        }
        let reader = term.clone();
        let pressed =
            tokio::task::spawn_blocking(move || reader.read_key()).await?;
        match pressed {
            Ok(console::Key::ArrowLeft) => day += 1,
            Ok(console::Key::ArrowRight) => day = (day - 1).max(0),
            Ok(console::Key::ArrowUp) if first > 0 => scroll += 1,
            Ok(console::Key::ArrowDown) => scroll = scroll.saturating_sub(1),
            Ok(console::Key::Char('p')) => problems = !problems,
            Ok(console::Key::Char('c')) => {
                let text: Vec<String> = shown
                    .iter()
                    .map(|line| console::strip_ansi_codes(line).into_owned())
                    .collect();
                note = Some(
                    if draw::copy(&format!("{title}\n{}", text.join("\n"))) {
                        "copied"
                    } else {
                        "sent to the clipboard, where this terminal allows"
                    },
                );
            }
            Ok(
                console::Key::Char('q')
                | console::Key::Escape
                | console::Key::Enter
                | console::Key::CtrlC,
            )
            | Err(_) => break,
            Ok(_) => {}
        }
    }
    ui.close();
    let events = loaded.map(|(_, _, events)| events).unwrap_or_default();
    Ok(Done::ok(&events))
}

/// The start and end of the day `back` days before today, in this computer's time zone.
fn day_bounds(back: i64) -> (DateTime<Utc>, DateTime<Utc>) {
    let date = Local::now().date_naive() - chrono::Days::new(back as u64);
    // Where a clock change skips midnight, the day starts at 1:00.
    let start = |date: chrono::NaiveDate| {
        [0, 1]
            .into_iter()
            .find_map(|hour| {
                Local
                    .from_local_datetime(&date.and_hms_opt(hour, 0, 0)?)
                    .earliest()
            })
            .map_or_else(Utc::now, |time| time.with_timezone(&Utc))
    };
    (start(date), start(date + chrono::Days::new(1)))
}

/// `Today, Thu Dec 3`, `Yesterday, Wed Dec 2`, `Mon Nov 30`.
fn day_title(start: DateTime<Utc>) -> String {
    let date = start.with_timezone(&Local).date_naive();
    let today = Local::now().date_naive();
    let named = date.format("%a %b %-d").to_string();
    match (today - date).num_days() {
        0 => format!("Today, {named}"),
        1 => format!("Yesterday, {named}"),
        _ => named,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(action: Action, level: EventLevel) -> ActionEntry {
        ActionEntry {
            id: 1,
            actor: ActionUser::Core {},
            action,
            level,
            server_id: Some("s1".into()),
            at: Utc::now().into(),
        }
    }

    #[test]
    fn following_shows_an_event_the_first_page_left_out_and_nothing_twice() {
        let with_id = |id| ActionEntry {
            id,
            ..entry(Action::ServerFrozen {}, EventLevel::Problem)
        };
        // 10 was the last event written. 11, dated before the first page's range, and 12 were
        // written before that page was read; it showed 12 and the older 9.
        let mut follow = Follow::new(10, [9, 12].into_iter());
        assert_eq!(follow.after, 10);
        let shown: Vec<i64> = follow
            .fresh([11, 12, 13].map(with_id).into())
            .iter()
            .map(|entry| entry.id)
            .collect();
        assert_eq!(shown, [11, 13]);
        assert_eq!(follow.after, 13);
        assert!(follow.fresh(Vec::new()).is_empty());
        assert_eq!(follow.after, 13);
    }

    #[test]
    fn a_crash_says_why_and_what_to_do() {
        let names = HashMap::from([("s1".to_owned(), "My World".to_owned())]);
        let crashed = event(
            entry(
                Action::ServerCrashed {
                    cause: Some(CrashCause::OutOfMemory),
                    memory_mb: Some(2048),
                },
                EventLevel::Problem,
            ),
            &names,
        );
        assert_eq!(crashed.text, "My World crashed: out of memory");
        assert_eq!(
            crashed.help,
            [
                "It had 2 GB and needed more. Give it more memory in Amberite: My World > Settings.",
                "Start it again with: core-cli start \"My World\"",
            ]
        );
        // A deleted server is still named, if not by its name.
        let gone = event(
            entry(Action::ServerFrozen {}, EventLevel::Warning),
            &HashMap::new(),
        );
        assert_eq!(gone.text, "A server stopped answering");
    }

    #[test]
    fn days_run_from_midnight_to_midnight() {
        let (start, end) = day_bounds(1);
        assert_eq!(end - start, chrono::Duration::days(1));
        assert!(day_title(day_bounds(0).0).starts_with("Today, "));
        assert!(day_title(start).starts_with("Yesterday, "));
    }
}
