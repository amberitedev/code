//! `core-cli storage` and `core-cli sharing`: what takes up space on this computer's disk, what can
//! go, and the space lent to friends' shares.

use crate::core_rpcs::{
    CleanStore, DeleteBackups, GetDiskUsage, GetServerSettings, GetStorage,
    SetServerSettings, SetStoreCacheLimit,
};
use color_eyre::eyre::Result;
rsfx::import!({ DiskUsage, ServerUsage, StorageStatus } from "@amberite/contracts/core");
rsfx::import!({ StoreUsage } from "@amberite/contracts/engine");
use serde::Serialize;
use shared::disk::label;

use crate::api::disk::OLD_BACKUP_DAYS;

use super::{
    Client, Done, SharingAction, StorageView,
    draw::{self, Part, Rgb},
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
    /// What `core-cli storage clean` can remove.
    can_free: u64,
    /// The data folder.
    folder: String,
}

/// `core-cli storage`, and its views.
pub async fn run(
    ui: &Ui,
    client: &Client,
    view: Option<StorageView>,
) -> Result<Done> {
    ui.begin();
    match view {
        None => overview(ui, client).await,
        Some(StorageView::Servers) => servers(ui, client).await,
        Some(StorageView::Content) => content(ui, client).await,
        Some(StorageView::Clean { yes }) => clean(ui, client, yes).await,
        Some(StorageView::Limit { size }) => limit(ui, client, size).await,
    }
}

async fn measure(ui: &Ui, client: &Client) -> Result<DiskUsage> {
    let spinner = ui.spinner("Measuring what is on the disk");
    let usage = client.call(GetDiskUsage {}).await;
    spinner.clear();
    usage.map_err(|error| error.wrap_err("Could not measure the disk"))
}

/// One kind of thing on the disk, and its parts.
struct Kind {
    name: &'static str,
    colour: Rgb,
    /// Each part's name, size and colour, in the order they are drawn.
    parts: Vec<(String, u64, Rgb)>,
}

impl Kind {
    fn bytes(&self) -> u64 {
        self.parts.iter().map(|(_, bytes, _)| bytes).sum()
    }
}

/// The content store's parts: shared by servers, used by one, and used by none.
fn content_parts(content: &StoreUsage) -> Vec<(String, u64, Rgb)> {
    let one = content
        .unique_bytes
        .saturating_sub(content.shared_bytes)
        .saturating_sub(content.unused_cache_bytes);
    vec![
        ("shared".into(), content.shared_bytes, draw::CONTENT),
        ("one server".into(), one, draw::CONTENT.nth(1)),
        (
            "unused".into(),
            content.unused_cache_bytes,
            draw::CONTENT.dimmed(0.35),
        ),
    ]
}

/// What Core keeps, by kind, always in this order so the colours stay put.
fn kinds(usage: &DiskUsage) -> Vec<Kind> {
    let per_server = |bytes: fn(&ServerUsage) -> u64, colour: Rgb| {
        usage
            .servers
            .iter()
            .filter(|server| bytes(server) > 0)
            .enumerate()
            .map(|(index, server)| {
                (one_line(&server.name), bytes(server), colour.nth(index))
            })
            .collect()
    };
    vec![
        Kind {
            name: "Worlds",
            colour: draw::WORLD,
            parts: per_server(|server| server.world, draw::WORLD),
        },
        Kind {
            name: "Backups",
            colour: draw::BACKUP,
            parts: per_server(|server| server.backups, draw::BACKUP),
        },
        Kind {
            name: "Content",
            colour: draw::CONTENT,
            parts: content_parts(&usage.content),
        },
        Kind {
            name: "Sharing",
            colour: draw::SHARING,
            parts: vec![("stored".into(), usage.shared, draw::SHARING)],
        },
        Kind {
            name: "Server files",
            colour: draw::GAME,
            parts: per_server(|server| server.other_files, draw::GAME),
        },
    ]
}

/// Something `core-cli storage clean` can remove.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Freeable {
    /// Content no server uses.
    Unused { bytes: u64 },
    /// A server's backups made more than 30 days ago.
    OldBackups {
        id: String,
        name: String,
        bytes: u64,
        backups: Vec<String>,
    },
}

impl Freeable {
    fn bytes(&self) -> u64 {
        match self {
            Self::Unused { bytes } | Self::OldBackups { bytes, .. } => *bytes,
        }
    }

    fn what(&self) -> String {
        match self {
            Self::Unused { .. } => "Unused content".into(),
            Self::OldBackups { name, backups, .. } => format!(
                "{name}: {} over {OLD_BACKUP_DAYS} days old",
                plural(
                    u32::try_from(backups.len()).unwrap_or(u32::MAX),
                    "backup"
                )
            ),
        }
    }

    fn why(&self) -> &'static str {
        match self {
            Self::Unused { .. } => {
                "mods and Java no server uses; downloads again when needed"
            }
            Self::OldBackups { .. } => "the newest backup stays",
        }
    }
}

fn freeable(usage: &DiskUsage) -> Vec<Freeable> {
    let unused = usage.content.unused_cache_bytes;
    let unused = (unused > 0).then_some(Freeable::Unused { bytes: unused });
    unused
        .into_iter()
        .chain(
            usage
                .servers
                .iter()
                .filter(|server| !server.old_backup_ids.is_empty())
                .map(|server| Freeable::OldBackups {
                    id: server.id.clone(),
                    name: one_line(&server.name),
                    bytes: server.old_backups,
                    backups: server.old_backup_ids.clone(),
                }),
        )
        .collect()
}

/// A bar of `kinds` as long as its legend, with the legend under it.
fn kinds_bar(kinds: &[Kind], total: u64) -> [String; 2] {
    let mut parts = Vec::new();
    let mut legend = Vec::new();
    for kind in kinds.iter().filter(|kind| kind.bytes() > 0) {
        parts.extend(kind.parts.iter().map(|(_, bytes, colour)| Part {
            size: *bytes as f64,
            colour: *colour,
        }));
        legend.push(draw::key(kind.colour, kind.name, size(kind.bytes())));
    }
    draw::bar_with_legend(&parts, total as f64, &legend)
}

/// A line per kind, each part keyed by its colour in the bar.
fn kind_rows(kinds: &[Kind]) -> Vec<String> {
    let rows: Vec<Vec<String>> = kinds
        .iter()
        .filter(|kind| kind.bytes() > 0)
        .map(|kind| {
            let parts = kind
                .parts
                .iter()
                .filter(|(_, bytes, _)| *bytes > 0)
                .map(|(name, bytes, colour)| {
                    draw::key(*colour, name, size(*bytes))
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
    draw::columns(None, &rows)
}

/// `core-cli storage`: one bar of everything, a line per kind, then what can go.
async fn overview(ui: &Ui, client: &Client) -> Result<Done> {
    let usage = measure(ui, client).await?;
    let kinds = kinds(&usage);
    let core: u64 = kinds.iter().map(Kind::bytes).sum();
    let other = usage.total.saturating_sub(usage.free).saturating_sub(core);
    let freeable = freeable(&usage);
    let can_free: u64 = freeable.iter().map(Freeable::bytes).sum();
    if ui.terminal() {
        if let Some(done) =
            browse(ui, client, Tab::Overview, Some(usage.clone())).await?
        {
            return Ok(done);
        }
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
        lines.extend(freeable.iter().map(|item| {
            format!("Can free: {}, {}", item.what(), size(item.bytes()))
        }));
        ui.say(Mark::Done, lines.join("\n"));
    }
    // Through its parts, so the separators are this OS's own.
    let folder: std::path::PathBuf =
        crate::daemon::config::data_dir().components().collect();
    Ok(Done::ok(&Storage {
        usage: &usage,
        core,
        other,
        can_free,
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

fn server_total(server: &ServerUsage) -> u64 {
    server.world + server.other_files + server.backups
}

/// `core-cli storage servers`: one bar of every server, then each server's world and backups.
async fn servers(ui: &Ui, client: &Client) -> Result<Done> {
    let usage = measure(ui, client).await?;
    let mut servers: Vec<&ServerUsage> = usage.servers.iter().collect();
    servers.sort_by_key(|server| std::cmp::Reverse(server_total(server)));
    if servers.is_empty() {
        ui.outro(super::servers::NO_SERVERS);
        return Ok(Done::ok(&usage.servers));
    }
    if ui.terminal() {
        if let Some(done) =
            browse(ui, client, Tab::Servers, Some(usage.clone())).await?
        {
            return Ok(done);
        }
    } else {
        ui.say(
            Mark::Done,
            servers
                .iter()
                .map(|server| {
                    format!(
                        "{}\t{}\t{}\t{}",
                        one_line(&server.name),
                        server.world,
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

/// `core-cli storage content`: mods, packs, game files and Java, each kept once and linked into
/// every server that uses it.
async fn content(ui: &Ui, client: &Client) -> Result<Done> {
    let usage = measure(ui, client).await?;
    let content = &usage.content;
    if ui.terminal() {
        if let Some(done) =
            browse(ui, client, Tab::Content, Some(usage.clone())).await?
        {
            return Ok(done);
        }
    } else {
        ui.say(
            Mark::Done,
            format!(
                "Content: {}\nShared: {}\nUnused: {}\nKeep unused: {}",
                size(content.unique_bytes),
                size(content.shared_bytes),
                size(content.unused_cache_bytes),
                size(content.cache_limit_bytes)
            ),
        );
    }
    Ok(Done::ok(content))
}

/// `core-cli storage clean`: pick what goes from what can, then remove it.
async fn clean(ui: &Ui, client: &Client, yes: bool) -> Result<Done> {
    #[derive(Serialize)]
    struct Cleaned {
        freed: u64,
        free: u64,
    }
    let usage = measure(ui, client).await?;
    let freeable = freeable(&usage);
    if freeable.is_empty() {
        ui.outro("Nothing to clean. Every backup is under 30 days old and no content is unused.");
        return Ok(Done::ok(&Cleaned {
            freed: 0,
            free: usage.free,
        }));
    }
    let chosen: Vec<Freeable> = if yes {
        freeable
    } else {
        let items: Vec<(usize, String, String)> = freeable
            .iter()
            .enumerate()
            .map(|(index, item)| {
                (
                    index,
                    format!(
                        "{}  {}",
                        item.what(),
                        draw::strong(size(item.bytes()), draw::VALUE)
                    ),
                    item.why().to_owned(),
                )
            })
            .collect();
        ui.multiselect(
            "What should go? Space unticks one, Enter removes the rest.",
            &items,
            "Pass --yes to remove all of it",
        )?
        .into_iter()
        .map(|index| freeable[index].clone())
        .collect()
    };
    if chosen.is_empty() {
        ui.outro("Nothing was removed.");
        return Ok(Done::ok(&Cleaned {
            freed: 0,
            free: usage.free,
        }));
    }
    let spinner = ui.spinner("Removing");
    let mut freed = 0;
    for item in &chosen {
        let removed = match item {
            Freeable::Unused { .. } => {
                client.call(CleanStore {}).await.map(|freed| freed.0)
            }
            // Only the backups that were offered, though another may have aged since.
            Freeable::OldBackups {
                id, bytes, backups, ..
            } => client
                .call(DeleteBackups {
                    server_id: id.clone(),
                    backup_ids: backups.clone(),
                })
                .await
                .map(|_| *bytes),
        };
        match removed {
            Ok(bytes) => freed += bytes,
            Err(error) => {
                spinner.clear();
                return Err(error.wrap_err(format!(
                    "Could not remove {}",
                    item.what().to_lowercase()
                )));
            }
        }
    }
    spinner.done(format!("Freed {}", size(freed)));
    let free = crate::api::disk::space(&crate::daemon::config::data_dir())
        .map_or(usage.free + freed, |(_, free)| free);
    ui.outro(format!("{} free on this disk now.", size(free)));
    Ok(Done::ok(&Cleaned { freed, free }))
}

/// `core-cli storage limit`: how much unused content to keep, so reinstalling is fast.
async fn limit(
    ui: &Ui,
    client: &Client,
    size_given: Option<u64>,
) -> Result<Done> {
    let bytes = match size_given {
        Some(bytes) => bytes,
        None => {
            let usage = measure(ui, client).await?;
            ui.size(
                "Keep up to how much unused content, in GB?",
                &gb(usage.content.cache_limit_bytes),
                "Give it: core-cli storage limit 5",
            )?
        }
    };
    client.call(SetStoreCacheLimit { bytes }).await?;
    ui.outro(format!(
        "Keeping up to {} of unused content. Older unused content goes first.",
        size(bytes)
    ));
    Ok(Done::ok(&serde_json::json!({ "keep_limit": bytes })))
}

fn plural(count: u32, word: &str) -> String {
    match count {
        1 => format!("1 {word}"),
        count => format!("{count} {word}s"),
    }
}

/// Where a view draws: the command's frame, or the storage viewer.
trait Out {
    fn say(&self, mark: Mark, text: impl std::fmt::Display);
    fn outro(&self, text: impl std::fmt::Display);
}

impl Out for Ui {
    fn say(&self, mark: Mark, text: impl std::fmt::Display) {
        Ui::say(self, mark, text);
    }

    fn outro(&self, text: impl std::fmt::Display) {
        Ui::outro(self, text);
    }
}

/// `core-cli storage`'s overview, drawn.
fn draw_overview(out: &impl Out, usage: &DiskUsage) {
    let kinds = kinds(usage);
    let core: u64 = kinds.iter().map(Kind::bytes).sum();
    let freeable = freeable(usage);
    let can_free: u64 = freeable.iter().map(Freeable::bytes).sum();
    let mut block = vec![format!(
        "{}  {}",
        draw::figure(size(core), "used by Amberite"),
        draw::figure(size(usage.free), "free on this disk")
    )];
    if core > 0 {
        block.extend(kinds_bar(&kinds, core));
    }
    out.say(Mark::Done, block.join("\n"));
    let rows = kind_rows(&kinds);
    if !rows.is_empty() {
        out.say(Mark::Info, rows.join("\n"));
    }
    if can_free > 0 {
        let rows: Vec<Vec<String>> = freeable
            .iter()
            .map(|item| {
                vec![
                    draw::ink(item.what(), draw::VALUE),
                    draw::strong(size(item.bytes()), draw::VALUE),
                    draw::ink(item.why(), draw::LABEL),
                ]
            })
            .collect();
        let mut block = vec![draw::strong(
            format!("You can free {}", size(can_free)),
            draw::WHITE,
        )];
        block.extend(draw::columns(None, &rows));
        out.say(Mark::Warning, block.join("\n"));
        out.outro(draw::hint(
            "Choose what goes with",
            "core-cli storage clean",
        ));
    } else {
        out.outro(draw::hint(
            "Each server's world and backups:",
            "core-cli storage servers",
        ));
    }
}

/// `core-cli storage servers`, drawn.
fn draw_servers(out: &impl Out, usage: &DiskUsage) {
    let mut servers: Vec<&ServerUsage> = usage.servers.iter().collect();
    servers.sort_by_key(|server| std::cmp::Reverse(server_total(server)));
    if servers.is_empty() {
        out.outro(super::servers::NO_SERVERS);
        return;
    }
    let total: u64 = servers.iter().map(|server| server_total(server)).sum();
    let mut parts = Vec::new();
    let mut legend = Vec::new();
    for (index, server) in servers.iter().enumerate() {
        let colour = SERIES[index % SERIES.len()].nth(index / SERIES.len());
        parts.push(Part {
            size: server_total(server) as f64,
            colour,
        });
        legend.push(draw::key(
            colour,
            &fit(&server.name),
            size(server_total(server)),
        ));
    }
    let mut block = vec![draw::figure(size(total), "in servers")];
    block.extend(draw::bar_with_legend(&parts, total as f64, &legend));
    out.say(Mark::Done, block.join("\n"));
    let most = servers.first().map_or(0, |server| server_total(server));
    let now = chrono::Utc::now();
    let rows: Vec<Vec<String>> = servers
        .iter()
        .map(|server| {
            let backups = match server.backup_count {
                0 => draw::ink("no backups", draw::LABEL),
                count => draw::figure(size(server.backups), &backups(count)),
            };
            let oldest = server.oldest_backup.map(|oldest| {
                let days = (now - oldest.0).num_days();
                draw::ink(
                    match days {
                        0 => "oldest today".to_owned(),
                        1 => "oldest 1 day ago".to_owned(),
                        days => format!("oldest {days} days ago"),
                    },
                    if days > OLD_BACKUP_DAYS {
                        draw::WARN
                    } else {
                        draw::LABEL
                    },
                )
            });
            vec![
                draw::strong(fit(&server.name), draw::WHITE),
                split_meter(
                    &[
                        (server.world, draw::WORLD),
                        (server.backups, draw::BACKUP),
                        (server.other_files, draw::GAME),
                    ],
                    most,
                ),
                draw::figure(size(server.world), "world"),
                backups,
                draw::figure(size(server.other_files), "other files"),
                oldest.unwrap_or_default(),
            ]
        })
        .collect();
    let mut block = draw::columns(None, &rows);
    block.push(format!(
        "{}  {}  {}",
        draw::key(draw::WORLD, "world", ""),
        draw::key(draw::BACKUP, "backups", ""),
        draw::key(draw::GAME, "other files: settings, logs", "")
    ));
    out.say(Mark::Info, block.join("\n"));
    out.outro(
        if servers
            .iter()
            .any(|server| !server.old_backup_ids.is_empty())
        {
            draw::hint("Remove old backups with", "core-cli storage clean")
        } else {
            draw::hint(
                "Delete backups or servers in Amberite. Everything:",
                "core-cli storage",
            )
        },
    );
}

/// `core-cli storage content`, drawn.
fn draw_content(out: &impl Out, usage: &DiskUsage) {
    let content = &usage.content;
    let mut kind = Kind {
        name: "Content",
        colour: draw::CONTENT,
        parts: content_parts(content),
    };
    kind.parts.retain(|(_, bytes, _)| *bytes > 0);
    let legend: Vec<String> = kind
        .parts
        .iter()
        .map(|(name, bytes, colour)| draw::key(*colour, name, size(*bytes)))
        .collect();
    let parts: Vec<Part> = kind
        .parts
        .iter()
        .map(|(_, bytes, colour)| Part {
            size: *bytes as f64,
            colour: *colour,
        })
        .collect();
    let mut block = vec![format!(
        "{}  {}",
        draw::figure(size(content.unique_bytes), "of content"),
        draw::ink(
            "kept once, linked into every server that uses it",
            draw::LABEL
        )
    )];
    block.extend(draw::bar_with_legend(
        &parts,
        content.unique_bytes as f64,
        &legend,
    ));
    out.say(Mark::Done, block.join("\n"));
    let mut rows = vec![
        vec![
            draw::ink("Saved", draw::LABEL),
            draw::strong(size(content.estimated_saved_bytes), draw::VALUE),
            draw::ink("by linking instead of a copy per server", draw::LABEL),
        ],
        vec![
            draw::ink("Keep unused", draw::LABEL),
            draw::strong(size(content.cache_limit_bytes), draw::VALUE),
            draw::ink("so reinstalling is fast", draw::LABEL),
        ],
    ];
    if content.private_copy_bytes > 0 {
        rows.push(vec![
            draw::ink("Copied", draw::LABEL),
            draw::strong(size(content.private_copy_bytes), draw::VALUE),
            draw::ink("could not be linked on this disk", draw::LABEL),
        ]);
    }
    out.say(Mark::Info, draw::columns(None, &rows).join("\n"));
    if content.damaged_objects > 0 {
        out.say(
            Mark::Warning,
            match content.damaged_objects {
                1 => "1 file is damaged. It downloads again when a server needs it."
                    .to_owned(),
                count => format!(
                    "{count} files are damaged. They download again when a server needs them."
                ),
            },
        );
    }
    out.outro(if content.unused_cache_bytes > 0 {
        draw::hint("Remove unused content with", "core-cli storage clean")
    } else {
        draw::hint(
            "Change how much unused to keep with",
            "core-cli storage limit",
        )
    });
}

/// `core-cli sharing`, drawn.
fn draw_sharing(out: &impl Out, status: &StorageStatus) {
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
    out.say(
        if status.enabled { Mark::Up } else { Mark::Info },
        block.join("\n"),
    );
    out.outro(if status.enabled {
        draw::hint("Change the limits with", "core-cli sharing limit")
    } else {
        draw::hint("Lend space to friends' shares with", "core-cli sharing on")
    });
}

/// The storage viewer's views, in the order ←→ moves through them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Tab {
    Overview,
    Servers,
    Content,
    Sharing,
}

impl Tab {
    const ALL: [Self; 4] =
        [Self::Overview, Self::Servers, Self::Content, Self::Sharing];

    fn title(self) -> &'static str {
        match self {
            Self::Overview => "Overview",
            Self::Servers => "Servers",
            Self::Content => "Content",
            Self::Sharing => "Sharing",
        }
    }

    fn step(self, by: isize) -> Self {
        let index = Self::ALL
            .iter()
            .position(|tab| *tab == self)
            .expect("a tab");
        Self::ALL[(index as isize + by).rem_euclid(Self::ALL.len() as isize)
            as usize]
    }
}

/// A view drawn for the viewer instead of the frame: each block under its mark, a gap
/// between them, and the next step last.
#[derive(Default)]
struct Screen {
    lines: std::cell::RefCell<Vec<String>>,
}

impl Out for Screen {
    fn say(&self, mark: Mark, text: impl std::fmt::Display) {
        let mut lines = self.lines.borrow_mut();
        if !lines.is_empty() {
            lines.push(String::new());
        }
        let symbol = match mark {
            Mark::Done => draw::ink(ui::glyph("◇", "o"), draw::ACCENT),
            Mark::Info => draw::ink(ui::glyph("●", "*"), draw::HINT),
            Mark::Warning => draw::ink(ui::glyph("▲", "!"), draw::WARN),
            Mark::Problem => draw::ink(ui::glyph("■", "x"), draw::BAD),
            Mark::Up => draw::ink(ui::glyph("●", "*"), draw::OK),
        };
        for (index, line) in text.to_string().lines().enumerate() {
            lines.push(if index == 0 {
                format!("{symbol}  {line}")
            } else {
                format!("   {line}")
            });
        }
    }

    fn outro(&self, text: impl std::fmt::Display) {
        let mut lines = self.lines.borrow_mut();
        lines.push(String::new());
        lines.push(format!("   {text}"));
    }
}

/// Show storage one view at a time, ←→ between them, until q. `c` leaves for
/// `core-cli storage clean`, and is answered with what that did. What each view needs is measured
/// the first time it is shown.
async fn browse(
    ui: &Ui,
    client: &Client,
    start: Tab,
    mut usage: Option<DiskUsage>,
) -> Result<Option<Done>> {
    let term = console::Term::stderr();
    let mut sharing: Option<StorageStatus> = None;
    let mut tab = start;
    let mut scroll = 0;
    let mut drawn = 0;
    loop {
        let screen = Screen::default();
        if tab == Tab::Sharing {
            if sharing.is_none() {
                sharing = Some(client.call(GetStorage {}).await?);
            }
            draw_sharing(&screen, sharing.as_ref().expect("fetched"));
        } else {
            if usage.is_none() {
                usage = Some(client.call(GetDiskUsage {}).await?);
            }
            let usage = usage.as_ref().expect("measured");
            match tab {
                Tab::Overview => draw_overview(&screen, usage),
                Tab::Servers => draw_servers(&screen, usage),
                _ => draw_content(&screen, usage),
            }
        }
        let tabs = Tab::ALL
            .iter()
            .map(|each| {
                if *each == tab {
                    draw::strong(each.title(), draw::ACCENT)
                } else {
                    draw::ink(each.title(), draw::HINT)
                }
            })
            .collect::<Vec<_>>()
            .join("   ");
        let key = |key: &str, does: &str| {
            format!(
                "{} {}",
                draw::strong(key, draw::VALUE),
                draw::ink(does, draw::LABEL)
            )
        };
        // A view taller than the terminal scrolls, so a redraw leaves no rows it cannot clear.
        let body = screen.lines.into_inner();
        let (rows, width) = term.size();
        let width = usize::from(width).max(1);
        let height = usize::from(rows).saturating_sub(6).max(5);
        let fit = draw::fitting(&body[scroll..], height, width);
        let more = scroll > 0 || scroll + fit < body.len();
        let mut lines = vec![tabs, String::new()];
        lines.extend_from_slice(&body[scroll..scroll + fit]);
        lines.push(String::new());
        let mut keys = vec![key("←→", "view")];
        if more {
            keys.push(key("↑↓", "scroll"));
        }
        keys.extend([key("c", "clean"), key("q", "quit")]);
        lines.push(keys.join("   "));
        term.clear_last_lines(drawn)?;
        drawn = 0;
        for line in &lines {
            term.write_line(line)?;
            drawn += draw::rows(line, width);
        }
        let reader = term.clone();
        let pressed =
            tokio::task::spawn_blocking(move || reader.read_key()).await?;
        let was = tab;
        tab = match pressed {
            Ok(console::Key::ArrowRight | console::Key::Tab) => tab.step(1),
            Ok(console::Key::ArrowLeft | console::Key::BackTab) => tab.step(-1),
            Ok(console::Key::ArrowDown) if scroll + fit < body.len() => {
                scroll += 1;
                tab
            }
            Ok(console::Key::ArrowUp) => {
                scroll = scroll.saturating_sub(1);
                tab
            }
            Ok(console::Key::Char('c')) => {
                term.clear_last_lines(drawn)?;
                return clean(ui, client, false).await.map(Some);
            }
            Ok(
                console::Key::Char('q')
                | console::Key::Escape
                | console::Key::Enter
                | console::Key::CtrlC,
            )
            | Err(_) => return Ok(None),
            Ok(_) => tab,
        };
        if tab != was {
            scroll = 0;
        }
    }
}

/// A row meter of a server's parts, each in its colour, against the biggest server. A part
/// under a megabyte takes no cell.
fn split_meter(parts: &[(u64, Rgb)], most: u64) -> String {
    const WIDTH: usize = 24;
    let line = ui::glyph("━", "=");
    let mut left = WIDTH;
    let mut out = String::new();
    for &(bytes, colour) in parts {
        let cells = if bytes < MB || most == 0 {
            0
        } else {
            ((bytes as f64 / most as f64 * WIDTH as f64).round() as usize)
                .clamp(1, left.max(1))
                .min(left)
        };
        left -= cells;
        out.push_str(&draw::ink(line.repeat(cells), colour));
    }
    out.push_str(&draw::ink(ui::glyph("━", " ").repeat(left), draw::TRACK));
    out
}

/// The most of a server's name a row shows.
const NAME: usize = 24;

/// A server's name made safe and kept to one row, so a tab or newline in it splits nothing.
fn one_line(name: &str) -> String {
    super::safe(name).replace(['\t', '\n'], " ")
}

/// A server's name, made safe and cut to fit its column.
fn fit(name: &str) -> String {
    let name = one_line(name);
    if name.chars().count() <= NAME {
        return name;
    }
    let cut: String = name.chars().take(NAME - 1).collect();
    format!("{cut}…")
}

fn backups(count: u64) -> String {
    match count {
        1 => "in 1 backup".to_owned(),
        count => format!("in {count} backups"),
    }
}

/// What `core-cli sharing` changes: each given part.
#[derive(Default)]
struct Lending {
    enabled: Option<bool>,
    cap: Option<u64>,
    egress_cap: Option<u64>,
}

/// `core-cli sharing`: the disk space lent to friends' shares, and its limits.
pub async fn sharing(
    ui: &Ui,
    client: &Client,
    action: Option<SharingAction>,
) -> Result<Done> {
    ui.begin();
    let status = client.call(GetStorage {}).await?;
    let action_given = action.is_some();
    let change = match action {
        None => None,
        Some(SharingAction::On) => Some(Lending {
            enabled: Some(true),
            ..Lending::default()
        }),
        Some(SharingAction::Off) => Some(Lending {
            enabled: Some(false),
            ..Lending::default()
        }),
        Some(SharingAction::Limit { size, daily }) => {
            let (cap, egress_cap) = match (size, daily) {
                (None, None) => {
                    let how = "Give it: core-cli sharing limit 20 --daily 5";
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
            Some(Lending {
                enabled: None,
                cap,
                egress_cap,
            })
        }
    };
    let status = match change {
        Some(change) => {
            let mut settings = client.call(GetServerSettings {}).await?;
            if let Some(enabled) = change.enabled {
                settings.storage_enabled = enabled;
            }
            if let Some(cap) = change.cap {
                settings.storage_cap = Some(cap);
            }
            if let Some(egress_cap) = change.egress_cap {
                settings.storage_egress_cap = egress_cap;
            }
            client.call(SetServerSettings { settings }).await?;
            client.call(GetStorage {}).await?
        }
        None => status,
    };
    if action_given || !ui.terminal() {
        show_sharing(ui, &status);
    } else if let Some(done) = browse(ui, client, Tab::Sharing, None).await? {
        return Ok(done);
    }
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
    draw_sharing(ui, status);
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

    fn usage() -> DiskUsage {
        let server = |name: &str, world, backups, old_backups| ServerUsage {
            id: name.to_lowercase(),
            name: name.into(),
            world,
            other_files: MB,
            backups,
            backup_count: u64::from(backups > 0) * 3,
            oldest_backup: None,
            old_backups,
            old_backup_ids: if old_backups > 0 {
                vec!["a".into(), "b".into()]
            } else {
                Vec::new()
            },
        };
        DiskUsage {
            total: 100 * GB,
            free: 40 * GB,
            servers: vec![
                server("Creative", 5 * GB, 0, 0),
                server("Survival", 3 * GB, 9 * GB, 4 * GB),
            ],
            content: StoreUsage {
                unique_bytes: 4 * GB,
                shared_bytes: GB,
                unused_cache_bytes: GB,
                estimated_saved_bytes: 2 * GB,
                private_copy_bytes: 0,
                object_count: 10,
                damaged_objects: 0,
                cache_limit_bytes: 5 * GB,
            },
            shared: GB,
        }
    }

    #[test]
    fn kinds_keep_their_order_and_count_nothing_twice() {
        let usage = usage();
        let kinds = kinds(&usage);
        let names: Vec<&str> = kinds.iter().map(|kind| kind.name).collect();
        assert_eq!(
            names,
            ["Worlds", "Backups", "Content", "Sharing", "Server files"]
        );
        // A server without backups is no part of the backups.
        assert_eq!(kinds[1].parts.len(), 1);
        // Content's parts add up to what the store holds, game files included.
        assert_eq!(kinds[2].bytes(), 4 * GB);
        assert_eq!(kinds[2].parts[1].1, 2 * GB);
    }

    #[test]
    fn unused_content_and_old_backups_are_what_can_go() {
        let freeable = freeable(&usage());
        assert_eq!(
            freeable,
            [
                Freeable::Unused { bytes: GB },
                Freeable::OldBackups {
                    id: "survival".into(),
                    name: "Survival".into(),
                    bytes: 4 * GB,
                    backups: vec!["a".into(), "b".into()],
                }
            ]
        );
        assert_eq!(freeable[1].what(), "Survival: 2 backups over 30 days old");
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
