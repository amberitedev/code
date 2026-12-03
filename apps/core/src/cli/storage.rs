//! `copal storage` and `copal sharing`: what takes up space on this computer's disk, and the
//! space lent to friends' shares.

use color_eyre::eyre::{Result, bail};
use contracts::{
    Empty, Json,
    core::{
        ChangeStorage, DiskUsage, GetDiskUsage, GetStorage, ServerUsage,
        StorageSettings, StorageStatus,
    },
};
use serde::Serialize;
use sharing_client::disk::label;

use super::{
    Client, Done, SharingAction, StorageView,
    call::call,
    draw::{self, Fill, Part, Rgb},
    ui::{self, Mark, Ui},
};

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

/// `copal storage`, and its views.
pub async fn run(
    ui: &Ui,
    client: &Client,
    view: Option<StorageView>,
) -> Result<Done> {
    ui.begin();
    match view {
        None => overview(ui, client).await,
        Some(StorageView::Servers) => servers(ui, client).await,
        Some(
            StorageView::Content
            | StorageView::Clean { .. }
            | StorageView::Limit { .. },
        ) => {
            bail!(
                "this Amberite Core can't measure its content yet. Update it with: copal update"
            )
        }
    }
}

async fn measure(ui: &Ui, client: &Client) -> Result<DiskUsage> {
    let spinner = ui.spinner("Measuring what is on the disk");
    let usage = call::<GetDiskUsage>(client, &(), &(), Empty).await;
    spinner.clear();
    usage.map_err(|error| error.wrap_err("Could not measure the disk"))
}

/// One kind of thing on the disk, and its parts.
struct Kind {
    name: &'static str,
    colour: Rgb,
    /// Each part's name and size, in the order they are drawn.
    parts: Vec<(String, u64)>,
}

impl Kind {
    fn bytes(&self) -> u64 {
        self.parts.iter().map(|(_, bytes)| bytes).sum()
    }
}

/// What Core keeps, by kind, always in this order so the colours stay put.
fn kinds(usage: &DiskUsage) -> Vec<Kind> {
    let per_server = |bytes: fn(&ServerUsage) -> u64| {
        usage
            .servers
            .iter()
            .filter(|server| bytes(server) > 0)
            .map(|server| (super::safe(&server.name), bytes(server)))
            .collect()
    };
    vec![
        Kind {
            name: "Worlds",
            colour: draw::WORLD,
            parts: per_server(|server| server.files),
        },
        Kind {
            name: "Backups",
            colour: draw::BACKUP,
            parts: per_server(|server| server.backups),
        },
        Kind {
            name: "Game files",
            colour: draw::GAME,
            parts: vec![(
                "Minecraft, loaders and Java".into(),
                usage.game_files,
            )],
        },
        Kind {
            name: "Sharing",
            colour: draw::SHARING,
            parts: vec![("stored".into(), usage.shared)],
        },
    ]
}

/// `copal storage`: one bar of everything, a line per kind, then what can go.
async fn overview(ui: &Ui, client: &Client) -> Result<Done> {
    let usage = measure(ui, client).await?;
    let kinds = kinds(&usage);
    let core: u64 = kinds.iter().map(Kind::bytes).sum();
    let other = usage.total.saturating_sub(usage.free).saturating_sub(core);
    if ui.terminal() {
        let mut parts = Vec::new();
        let mut legend = Vec::new();
        for kind in kinds.iter().filter(|kind| kind.bytes() > 0) {
            for (index, (_, bytes)) in kind.parts.iter().enumerate() {
                parts.push(Part {
                    size: *bytes as f64,
                    colour: kind.colour,
                    fill: Fill::nth(index),
                });
            }
            legend.push(draw::key(kind.colour, kind.name, size(kind.bytes())));
        }
        let mut block = vec![format!(
            "{}  {}",
            draw::figure(size(core), "used by Amberite"),
            draw::figure(size(usage.free), "free on this disk")
        )];
        if core > 0 {
            block.extend(draw::bar_with_legend(&parts, core as f64, &legend));
        }
        ui.say(Mark::Done, block.join("\n"));
        let rows: Vec<Vec<String>> = kinds
            .iter()
            .filter(|kind| kind.bytes() > 0)
            .map(|kind| {
                let parts = kind
                    .parts
                    .iter()
                    .enumerate()
                    .map(|(index, (name, bytes))| {
                        let part = Part {
                            size: 0.0,
                            colour: kind.colour,
                            fill: Fill::nth(index),
                        };
                        draw::shade_key(part, name, size(*bytes))
                    })
                    .collect::<Vec<_>>()
                    .join("   ");
                vec![
                    draw::ink(kind.name, draw::VALUE),
                    draw::strong(size(kind.bytes()), draw::VALUE),
                    parts,
                ]
            })
            .collect();
        if !rows.is_empty() {
            ui.say(Mark::Info, draw::columns(None, &rows).join("\n"));
        }
        ui.outro(draw::hint(
            "Each server's world and backups:",
            "copal storage servers",
        ));
    } else {
        let mut lines = vec![format!(
            "Amberite uses {}, {} free of {}",
            size(core),
            size(usage.free),
            size(usage.total)
        )];
        lines.extend(
            kinds
                .iter()
                .map(|kind| format!("{}: {}", kind.name, size(kind.bytes()))),
        );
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

/// A colour per server in the servers view, in turn.
const SERIES: [Rgb; 5] = [
    draw::WORLD,
    draw::BACKUP,
    draw::CONTENT,
    draw::SHARING,
    draw::GAME,
];

/// `copal storage servers`: one bar of every server, then each server's world and backups.
async fn servers(ui: &Ui, client: &Client) -> Result<Done> {
    let usage = measure(ui, client).await?;
    let mut servers: Vec<&ServerUsage> = usage.servers.iter().collect();
    servers
        .sort_by_key(|server| std::cmp::Reverse(server.files + server.backups));
    if servers.is_empty() {
        ui.outro(super::servers::NO_SERVERS);
        return Ok(Done::ok(&usage.servers));
    }
    let total: u64 = servers
        .iter()
        .map(|server| server.files + server.backups)
        .sum();
    if ui.terminal() {
        let mut parts = Vec::new();
        let mut legend = Vec::new();
        for (index, server) in servers.iter().enumerate() {
            let colour = SERIES[index % SERIES.len()];
            let fill = Fill::nth(index / SERIES.len());
            parts.push(Part {
                size: (server.files + server.backups) as f64,
                colour,
                fill,
            });
            legend.push(draw::key(
                colour,
                &fit(&server.name),
                size(server.files + server.backups),
            ));
        }
        let mut block = vec![draw::figure(size(total), "in servers")];
        block.extend(draw::bar_with_legend(&parts, total as f64, &legend));
        ui.say(Mark::Done, block.join("\n"));
        let most = servers
            .first()
            .map_or(0, |server| server.files + server.backups);
        let rows: Vec<Vec<String>> = servers
            .iter()
            .map(|server| {
                vec![
                    draw::strong(fit(&server.name), draw::WHITE),
                    split_meter(server.files, server.backups, most),
                    draw::figure(size(server.files), "world"),
                    match server.backup_count {
                        0 => draw::ink("no backups", draw::LABEL),
                        count => {
                            draw::figure(size(server.backups), &backups(count))
                        }
                    },
                ]
            })
            .collect();
        let mut block = draw::columns(None, &rows);
        block.push(format!(
            "{}  {}",
            draw::key(draw::WORLD, "world", ""),
            draw::key(draw::BACKUP, "backups", "")
        ));
        ui.say(Mark::Info, block.join("\n"));
        ui.outro(draw::hint(
            "Delete backups or servers in Amberite. Everything:",
            "copal storage",
        ));
    } else {
        ui.say(
            Mark::Done,
            servers
                .iter()
                .map(|server| {
                    format!(
                        "{}\t{}\t{}\t{}",
                        super::safe(&server.name).replace(['\t', '\n'], " "),
                        server.files,
                        server.backups,
                        server.backup_count
                    )
                })
                .collect::<Vec<_>>()
                .join("\n"),
        );
    }
    Ok(Done::ok(&usage.servers))
}

/// A row meter: a server's world, then its backups, against the biggest server.
fn split_meter(world: u64, backups: u64, most: u64) -> String {
    const WIDTH: usize = 24;
    let cells = |bytes: u64| {
        if bytes < MB || most == 0 {
            0
        } else {
            ((bytes as f64 / most as f64 * WIDTH as f64).round() as usize)
                .clamp(1, WIDTH)
        }
    };
    let world_cells = cells(world);
    let backup_cells = cells(backups).min(WIDTH - world_cells);
    let line = ui::glyph("━", "=");
    format!(
        "{}{}{}",
        draw::ink(line.repeat(world_cells), draw::WORLD),
        draw::ink(line.repeat(backup_cells), draw::BACKUP),
        draw::ink(
            ui::glyph("━", " ").repeat(WIDTH - world_cells - backup_cells),
            draw::TRACK
        ),
    )
}

/// The most of a server's name a row shows.
const NAME: usize = 24;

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
        1 => "in 1 backup".to_owned(),
        count => format!("in {count} backups"),
    }
}

/// `copal sharing`: the disk space lent to friends' shares, and its limits.
pub async fn sharing(
    ui: &Ui,
    client: &Client,
    action: Option<SharingAction>,
) -> Result<Done> {
    ui.begin();
    let status = call::<GetStorage>(client, &(), &(), Empty).await?;
    let change = match action {
        None => None,
        Some(SharingAction::On) => Some(StorageSettings {
            enabled: Some(true),
            ..Default::default()
        }),
        Some(SharingAction::Off) => Some(StorageSettings {
            enabled: Some(false),
            ..Default::default()
        }),
        Some(SharingAction::Limit { size, daily }) => {
            let (cap, egress_cap) = match (size, daily) {
                (None, None) => {
                    let how = "Give it: copal sharing limit 20 --daily 5";
                    let cap = ui.size(
                        "The most disk space to lend, in GB",
                        &gb(status.cap),
                        how,
                    )?;
                    let daily = ui.size(
                        "The most to send a day, in GB",
                        &gb(status.egress_cap),
                        how,
                    )?;
                    (Some(cap), Some(daily))
                }
                given => given,
            };
            Some(StorageSettings {
                enabled: None,
                cap: cap.map(|cap| cap as i64),
                egress_cap: egress_cap.map(|cap| cap as i64),
            })
        }
    };
    let status = match change {
        Some(change) => {
            call::<ChangeStorage>(client, &(), &(), Json(change)).await?
        }
        None => status,
    };
    show_sharing(ui, &status);
    Ok(Done::ok(&status))
}

fn show_sharing(ui: &Ui, status: &StorageStatus) {
    let on = if status.enabled { "on" } else { "off" };
    if !ui.terminal() {
        ui.say(
            Mark::Done,
            format!(
                "Sharing {on}\nDisk: {} used of {} limit\nSent today: {} of {} a day\nHolds: {} versions",
                size(status.used),
                size(status.cap),
                size(status.egress_today),
                size(status.egress_cap),
                status.versions
            ),
        );
        return;
    }
    const WIDTH: usize = 24;
    let rows = vec![
        vec![
            draw::ink("Disk", draw::LABEL),
            draw::meter(
                status.used as f64,
                status.cap as f64,
                status.cap.max(status.used) as f64,
                draw::SHARING,
                WIDTH,
            ),
            [
                draw::figure(size(status.used), "used"),
                draw::figure(
                    size(status.cap.saturating_sub(status.used)),
                    "allocated",
                ),
                draw::ink(
                    format!("of {} limit", size(status.cap)),
                    draw::LABEL,
                ),
            ]
            .join("  "),
        ],
        vec![
            draw::ink("Sent today", draw::LABEL),
            draw::meter(
                status.egress_today as f64,
                0.0,
                status.egress_cap as f64,
                draw::SHARING,
                WIDTH,
            ),
            format!(
                "{}  {}",
                draw::figure(size(status.egress_today), "sent"),
                draw::ink(
                    format!("of {} a day", size(status.egress_cap)),
                    draw::LABEL
                )
            ),
        ],
        vec![
            draw::ink("Holds", draw::LABEL),
            String::new(),
            draw::figure(status.versions, "versions of shares"),
        ],
    ];
    let title = if status.enabled {
        "Sharing on: friends download shares from this computer"
    } else {
        "Sharing off: only your own shares are kept here"
    };
    let mut block = vec![draw::strong(title, draw::WHITE)];
    block.extend(draw::columns(None, &rows));
    ui.say(
        if status.enabled { Mark::Up } else { Mark::Info },
        block.join("\n"),
    );
    ui.outro(if status.enabled {
        draw::hint("Change the limits with", "copal sharing limit")
    } else {
        draw::hint("Lend space to friends' shares with", "copal sharing on")
    });
}

/// Bytes as gigabytes, as the size prompt takes them: `20`, `0.5`.
fn gb(bytes: u64) -> String {
    let gb = format!("{:.1}", bytes as f64 / (1u64 << 30) as f64);
    gb.strip_suffix(".0").map(str::to_owned).unwrap_or(gb)
}

/// A size as a person reads it. `label` alone rounds everything under a megabyte up to one.
fn size(bytes: u64) -> String {
    match bytes {
        0 => "0 B".into(),
        bytes if bytes < MB => "<1 MB".into(),
        bytes => label(bytes),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GB: u64 = 1024 * MB;

    #[test]
    fn kinds_keep_their_order_and_leave_out_empty_servers() {
        let server = |name: &str, files, backups| ServerUsage {
            id: name.to_lowercase(),
            name: name.into(),
            files,
            backups,
            backup_count: u32::from(backups > 0),
        };
        let usage = DiskUsage {
            total: 100 * GB,
            free: 40 * GB,
            servers: vec![
                server("Creative", 5 * GB, 0),
                server("Survival", 3 * GB, 9 * GB),
            ],
            shared: GB,
            game_files: 2 * GB,
        };
        let kinds = kinds(&usage);
        let names: Vec<&str> = kinds.iter().map(|kind| kind.name).collect();
        assert_eq!(names, ["Worlds", "Backups", "Game files", "Sharing"]);
        assert_eq!(kinds[1].parts, [("Survival".to_owned(), 9 * GB)]);
        assert_eq!(kinds[0].bytes(), 8 * GB);
    }

    #[test]
    fn a_size_is_never_rounded_up_to_a_megabyte() {
        assert_eq!(size(0), "0 B");
        assert_eq!(size(165), "<1 MB");
        assert_eq!(size(74 * MB), "74 MB");
        assert_eq!(size(1024 * GB), "1.0 TB");
        assert_eq!(gb(20 * GB), "20");
        assert_eq!(gb(GB / 2), "0.5");
    }

    #[test]
    fn a_long_name_is_cut_to_its_column() {
        assert_eq!(fit("Survival"), "Survival");
        assert_eq!(fit(&"a".repeat(30)).chars().count(), NAME);
    }
}
