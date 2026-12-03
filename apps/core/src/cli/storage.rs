//! `copal storage`: what takes up space on this computer's disk.

use color_eyre::eyre::Result;
use contracts::{
    Empty,
    core::{DiskUsage, GetDiskUsage, ServerUsage},
};
use serde::Serialize;
use sharing_client::disk::label;

use super::{
    Client, Done,
    call::call,
    ui::{self, Mark, Tone, Ui},
};

/// How many servers are named without `--all`.
const BIGGEST: usize = 5;
/// The width of a bar, in cells.
const BAR: usize = 24;
/// The most of a server's name a row shows.
const NAME: usize = 24;
const MB: u64 = 1024 * 1024;

/// What `--json` prints: Core's measure, with the totals the text shows.
#[derive(Serialize)]
struct Storage<'a> {
    #[serde(flatten)]
    usage: &'a DiskUsage,
    /// What Amberite Core keeps.
    core: u64,
    /// What everything else on the disk takes.
    other: u64,
    /// The data folder.
    folder: String,
}

/// `copal storage`.
pub async fn run(ui: &Ui, client: &Client, all: bool) -> Result<Done> {
    ui.begin();
    let spinner = ui.spinner("Measuring what is on the disk");
    let usage = match call::<GetDiskUsage>(client, &(), &(), Empty).await {
        Ok(usage) => usage,
        Err(error) => {
            spinner.clear();
            return Err(error.wrap_err("Could not measure the disk"));
        }
    };
    spinner.clear();
    let kinds = kinds(&usage);
    let core: u64 = kinds.iter().map(|(_, bytes)| bytes).sum();
    let other = usage.total.saturating_sub(usage.free).saturating_sub(core);
    let servers = biggest(&usage, all);
    let more = usage.servers.len() - servers.len();
    let free = format!("{} free of {}", size(usage.free), size(usage.total));
    let smaller = (more > 0).then(|| {
        let what = if servers.is_empty() {
            format!(
                "{more} server{} under 1 MB",
                if more == 1 { "" } else { "s" }
            )
        } else {
            format!("and {more} smaller")
        };
        format!("{what}. List them with: copal storage --all")
    });

    if ui.terminal() {
        // One column of names for the whole screen, so every bar starts in the same place.
        let width = kinds
            .iter()
            .map(|(name, _)| name.len())
            .chain(
                servers
                    .iter()
                    .map(|server| fit(&server.name).chars().count()),
            )
            .max()
            .unwrap_or(0);
        let mut rows = vec![format!(
            "Amberite Core uses {} {}",
            size(core),
            ui::dim(format!("{} {free}", ui::glyph("·", "-")))
        )];
        rows.extend(kinds.iter().map(|(name, bytes)| {
            format!("{name:<width$}  {}", sized(*bytes, core))
        }));
        ui.say(Mark::Done, rows.join("\n"));
        if !usage.servers.is_empty() {
            // Each server beside the biggest, so they compare at a glance, where the kinds
            // above are each a share of all Amberite Core uses.
            let most = servers
                .first()
                .map_or(0, |server| server.files + server.backups);
            let mut rows = vec!["Servers, biggest first".to_owned()];
            for server in &servers {
                rows.push(format!(
                    "{}  {}",
                    ui::bold(format!("{:<width$}", fit(&server.name))),
                    sized(server.files + server.backups, most)
                ));
                // Under the server, its sizes in the column of its own.
                let inner = width - 2;
                rows.push(ui::dim(format!(
                    "  {:<inner$}  {:>9}",
                    "Files",
                    size(server.files)
                )));
                rows.push(ui::dim(match server.backup_count {
                    0 => "  No backups".to_owned(),
                    count => format!(
                        "  {:<inner$}  {:>9}",
                        backups(count),
                        size(server.backups)
                    ),
                }));
            }
            rows.extend(smaller.map(ui::dim));
            ui.say(Mark::Done, rows.join("\n"));
        }
        ui.outro("Free space by deleting backups or servers in Amberite.");
    } else {
        let mut lines =
            vec![format!("Amberite Core uses {}, {free}", size(core))];
        lines.extend(
            kinds
                .iter()
                .map(|(name, bytes)| format!("{name}: {}", size(*bytes))),
        );
        lines.extend(servers.iter().map(|server| {
            let backups = match server.backup_count {
                0 => "no backups".to_owned(),
                count => format!("{} {}", backups(count), size(server.backups)),
            };
            format!(
                "Server {}: {}, files {}, {backups}",
                super::safe(&server.name),
                size(server.files + server.backups),
                size(server.files),
            )
        }));
        lines.extend(smaller);
        ui.say(Mark::Done, lines.join("\n"));
    }
    // Through its parts, so the separators are this OS's own.
    let folder: std::path::PathBuf =
        crate::daemon::config::data_dir().components().collect();
    Ok(Done::ok(&Storage {
        usage: &usage,
        core,
        other,
        folder: folder.display().to_string(),
    }))
}

/// What Core keeps, by kind, biggest first.
fn kinds(usage: &DiskUsage) -> Vec<(&'static str, u64)> {
    let sum = |bytes: fn(&ServerUsage) -> u64| {
        usage.servers.iter().map(bytes).sum::<u64>()
    };
    let mut kinds = vec![
        ("Server files", sum(|server| server.files)),
        ("Backups", sum(|server| server.backups)),
        ("Minecraft and Java", usage.game_files),
        ("Shared files", usage.shared),
    ];
    kinds.sort_by_key(|(_, bytes)| std::cmp::Reverse(*bytes));
    kinds
}

/// The servers that take the most, biggest first: all of them with `all`, otherwise the
/// first few that are worth a megabyte.
fn biggest(usage: &DiskUsage, all: bool) -> Vec<&ServerUsage> {
    let mut servers: Vec<&ServerUsage> = usage.servers.iter().collect();
    servers
        .sort_by_key(|server| std::cmp::Reverse(server.files + server.backups));
    if !all {
        servers.retain(|server| server.files + server.backups >= MB);
        servers.truncate(BIGGEST);
    }
    servers
}

/// A server's name, made safe and cut to fit its column.
fn fit(name: &str) -> String {
    let name = super::safe(name);
    if name.chars().count() <= NAME {
        return name;
    }
    let cut: String = name.chars().take(NAME - 1).collect();
    format!("{cut}…")
}

fn backups(count: u32) -> String {
    match count {
        1 => "1 backup".to_owned(),
        count => format!("{count} backups"),
    }
}

/// `bytes` as a size, then a bar of how much of `whole` it is.
fn sized(bytes: u64, whole: u64) -> String {
    let filled = filled(bytes, whole, BAR);
    format!(
        "{:>9}  {}{}",
        size(bytes),
        ui::paint(ui::glyph("█", "#").repeat(filled), Tone::Accent),
        ui::paint(ui::glyph("░", ".").repeat(BAR - filled), Tone::Faint)
    )
}

/// A size as a person reads it. `label` alone rounds everything under a megabyte up to one.
fn size(bytes: u64) -> String {
    match bytes {
        0 => "0 B".into(),
        bytes if bytes < MB => "<1 MB".into(),
        bytes => label(bytes),
    }
}

/// How many of `width` cells `part` of `whole` fills. Anything worth a megabyte gets at least
/// one.
fn filled(part: u64, whole: u64, width: usize) -> usize {
    if part < MB || whole == 0 {
        return 0;
    }
    let share = part as f64 / whole as f64 * width as f64;
    (share.round() as usize).clamp(1, width)
}

#[cfg(test)]
mod tests {
    use super::*;

    const GB: u64 = 1024 * MB;

    fn usage() -> DiskUsage {
        let server = |name: &str, files, backups, backup_count| ServerUsage {
            id: name.to_lowercase(),
            name: name.into(),
            files,
            backups,
            backup_count,
        };
        DiskUsage {
            total: 100 * GB,
            free: 40 * GB,
            servers: vec![
                server("Creative", 5 * GB, 0, 0),
                server("Survival", 3 * GB, 9 * GB, 4),
                server("Empty", 165, 0, 0),
            ],
            shared: GB,
            game_files: 2 * GB,
        }
    }

    #[test]
    fn the_biggest_come_first_and_the_trivial_wait_for_all() {
        let usage = usage();
        let named = |all| -> Vec<&str> {
            biggest(&usage, all)
                .iter()
                .map(|server| server.name.as_str())
                .collect()
        };
        assert_eq!(named(false), ["Survival", "Creative"]);
        assert_eq!(named(true), ["Survival", "Creative", "Empty"]);
        let kinds: Vec<&str> =
            kinds(&usage).iter().map(|(name, _)| *name).collect();
        assert_eq!(
            kinds,
            [
                "Backups",
                "Server files",
                "Minecraft and Java",
                "Shared files"
            ]
        );
    }

    #[test]
    fn a_size_is_never_rounded_up_to_a_megabyte() {
        assert_eq!(size(0), "0 B");
        assert_eq!(size(165), "<1 MB");
        assert_eq!(size(74 * MB), "74 MB");
        assert_eq!(size(1024 * GB), "1.0 TB");
    }

    #[test]
    fn a_bar_shows_anything_worth_a_megabyte() {
        assert_eq!(filled(165, 100 * MB, 10), 0);
        assert_eq!(filled(MB, 1000 * MB, 10), 1);
        assert_eq!(filled(50 * MB, 100 * MB, 10), 5);
        assert_eq!(filled(200 * MB, 100 * MB, 10), 10);
    }

    #[test]
    fn a_long_name_is_cut_to_its_column() {
        assert_eq!(fit("Survival"), "Survival");
        assert_eq!(fit(&"a".repeat(30)).chars().count(), NAME);
    }
}
