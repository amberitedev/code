//! `core-cli list`, `core-cli start` and `core-cli stop`. A server is named by its name, or the
//! start of its id. Everything else about a server is done in the App.

use std::time::Duration;

use color_eyre::eyre::{Report, Result, bail, eyre};
use futures::StreamExt;
use serde::Serialize;

use super::{
    Client, Done,
    call::{Refused, refused},
    draw,
    ui::{self, Mark, Tone, Ui},
};
use crate::core_rpcs::{AcceptEula, GetEula, SetPower, WatchServers};

rsfx::import!({ LinkedPackState, PowerAction, Server, ServerPower } from "@amberite/contracts/core");

/// `core-cli list`: every server, in three groups. With `online`, only the ones that are on.
pub async fn list(ui: &Ui, client: &Client, online: bool) -> Result<Done> {
    ui.begin();
    let mut servers = all(client).await?;
    if online {
        servers.retain(|server| group(server) == Group::Online);
    }
    if servers.is_empty() {
        // Piped, the output is one row per server: no servers, no rows.
        if ui.terminal() {
            ui.outro(if online { NONE_ONLINE } else { NO_SERVERS });
        }
        return Ok(Done::ok(&servers));
    }
    if ui.terminal() {
        let local = crate::network::public_ip::local_ipv4();
        for (group, block) in groups(&servers, true, local) {
            ui.say(group.mark(), block);
        }
        ui.outro(next_step(&servers));
    } else {
        ui.say(Mark::Done, table(&servers));
    }
    Ok(Done::ok(&servers))
}

pub const NO_SERVERS: &str = "No servers yet. Create one in Amberite.";
const NONE_ONLINE: &str = "No server is on. Start one with: core-cli start";

/// Which group a server is shown in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Group {
    /// On, starting or stopping.
    Online,
    /// Stopped without anyone asking. Each comes with what to do.
    Problems,
    /// Off, as someone left it.
    Offline,
}

impl Group {
    const ALL: [Self; 3] = [Self::Online, Self::Problems, Self::Offline];

    fn title(self) -> &'static str {
        match self {
            Self::Online => "Online",
            Self::Problems => "Problems",
            Self::Offline => "Offline",
        }
    }

    fn mark(self) -> Mark {
        match self {
            Self::Online => Mark::Up,
            Self::Problems => Mark::Problem,
            Self::Offline => Mark::Info,
        }
    }
}

pub fn group(server: &Server) -> Group {
    match server.power {
        ServerPower::Starting
        | ServerPower::Running
        | ServerPower::Stopping => Group::Online,
        ServerPower::Crashed => Group::Problems,
        ServerPower::Stopped | ServerPower::Killed => Group::Offline,
    }
}

/// Each group that has servers, as one block: its title, then a row per server, lined up
/// across every group. `columns` adds the column titles and the join address, for `core-cli list`;
/// `core-cli status` shows less.
pub fn groups(
    servers: &[Server],
    columns: bool,
    local: Option<std::net::Ipv4Addr>,
) -> Vec<(Group, String)> {
    let present: Vec<Group> = Group::ALL
        .into_iter()
        .filter(|group| {
            servers.iter().any(|server| self::group(server) == *group)
        })
        .collect();
    let mut rows = Vec::new();
    for &group in &present {
        for server in
            servers.iter().filter(|server| self::group(server) == group)
        {
            rows.push((group, row(server, group, columns, local)));
        }
    }
    let header = ["NAME", "LOADER", "PLAYERS", "MEMORY", "JOIN AT"];
    let cells: Vec<Vec<String>> =
        rows.iter().map(|(_, cells)| cells.clone()).collect();
    // Column titles name what the online rows show, so they come with them.
    let titled = columns && present.first() == Some(&Group::Online);
    let mut lines =
        draw::columns(titled.then_some(&header[..]), &cells).into_iter();
    let header = titled.then(|| lines.next()).flatten();
    let mut blocks = Vec::new();
    for (index, &group) in present.iter().enumerate() {
        let mut block = vec![draw::strong(group.title(), draw::WHITE)];
        if index == 0
            && let Some(header) = &header
        {
            block.push(header.clone());
        }
        let count = rows.iter().filter(|(of, _)| *of == group).count();
        block.extend(lines.by_ref().take(count));
        blocks.push((group, block.join("\n")));
    }
    blocks
}

/// One server's cells: its name, what it runs, then what its group cares about. On: who is
/// playing and its memory. A problem: what happened and the fix. Off: nothing more.
fn row(
    server: &Server,
    group: Group,
    columns: bool,
    local: Option<std::net::Ipv4Addr>,
) -> Vec<String> {
    let name = draw::strong(super::safe(&server.name), draw::WHITE);
    let mut cells = vec![name, runs_drawn(server)];
    match group {
        Group::Online => {
            cells.push(players(server));
            cells.push(memory(server));
            if columns {
                cells.push(
                    join_addresses(server, local)
                        .first()
                        .map(|(address, _)| draw::ink(address, draw::VALUE))
                        .unwrap_or_default(),
                );
            }
        }
        Group::Problems => cells.push(problem(server)),
        Group::Offline => cells.push(draw::ink(
            match server.power {
                ServerPower::Killed => "Ended without saving",
                _ => "Stopped",
            },
            draw::LABEL,
        )),
    }
    cells
}

/// `3 online`, or how far along it is while it starts or stops.
fn players(server: &Server) -> String {
    match server.power {
        ServerPower::Starting => draw::ink("starting", draw::WARN),
        ServerPower::Stopping => draw::ink("stopping", draw::WARN),
        _ => {
            let count = server.players.as_ref().map_or(0, Vec::len);
            draw::figure(count, "online")
        }
    }
}

/// `3 GB allocated`: the most it may use, which the App sets.
/// `━━━━━───── 1.6 used of 3 GB allocated`: what its Java uses now, of the most it may.
fn memory(server: &Server) -> String {
    let allocated = u64::from(server.memory_mb);
    let Some(used) = server.memory_used_mb.map(u64::from) else {
        return draw::figure(format!("{} GB", gb(allocated)), "allocated");
    };
    format!(
        "{} {} {}",
        draw::meter(used as f64, 0.0, allocated as f64, draw::OK, 10),
        draw::figure(gb(used), "used"),
        draw::ink(format!("of {} GB allocated", gb(allocated)), draw::LABEL),
    )
}

/// Megabytes as gigabytes to one decimal, without a trailing `.0`: `3`, `1.5`.
fn gb(mb: u64) -> String {
    let gb = format!("{:.1}", mb as f64 / 1024.0);
    gb.strip_suffix(".0").map(str::to_owned).unwrap_or(gb)
}

/// What went wrong with a server in the problems group, and what to do about it.
fn problem(server: &Server) -> String {
    let name = argument(&super::safe(&server.name), &server.server_id);
    format!(
        "{}  {}",
        draw::ink("Crashed", draw::BAD),
        draw::hint("Start it again:", &format!("core-cli start {name}"))
    )
}

/// What to do next, after a list: deal with a problem first, then start or stop one.
pub fn next_step(servers: &[Server]) -> String {
    if let Some(server) = servers
        .iter()
        .find(|server| group(server) == Group::Problems)
    {
        let name = argument(&super::safe(&server.name), &server.server_id);
        return draw::hint(
            "See why it crashed with",
            &format!("core-cli logs {name} -p"),
        );
    }
    if servers.iter().all(|server| group(server) == Group::Offline) {
        return draw::hint("Start one with", "core-cli start");
    }
    draw::hint("Where players join one:", "core-cli address <name>")
}

/// One line per server, for scripts: name, state, what it runs, its port, who is online, and its
/// id, separated by tabs so a name with a space in it is still one column.
pub fn table(servers: &[Server]) -> String {
    servers
        .iter()
        .map(|server| {
            [
                super::safe(&server.name).replace(['\t', '\n'], " "),
                state_name(&server.power).to_owned(),
                runs(server),
                server.net.game_port.to_string(),
                super::safe(
                    &server.players.as_deref().unwrap_or_default().join(","),
                ),
                server.server_id.clone(),
            ]
            .join("\t")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// What a server runs: `Fabric 1.21.1`.
fn runs(server: &Server) -> String {
    match (&server.loader, &server.game_version) {
        (Some(loader), Some(version)) => format!("{loader:?} {version}"),
        (None, Some(version)) => version.clone(),
        _ => "not set up".into(),
    }
}

/// What a server runs, its loader in the loader's colour.
fn runs_drawn(server: &Server) -> String {
    match (&server.loader, &server.game_version) {
        (Some(loader), Some(version)) => format!(
            "{} {}",
            draw::loader(&format!("{loader:?}")),
            draw::ink(version, draw::LABEL)
        ),
        _ => draw::ink(runs(server), draw::LABEL),
    }
}

/// `core-cli start`: each server named, every server that is off, or one picked from a list. One
/// server is answered with that server, several with a list.
pub async fn start(
    ui: &Ui,
    client: &Client,
    names: &[String],
    every: bool,
    accept_eula: bool,
    no_wait: bool,
) -> Result<Done> {
    ui.begin();
    let servers = all(client).await?;
    if servers.is_empty() {
        bail!(NO_SERVERS);
    }
    let chosen = if names.is_empty() {
        let stopped: Vec<Server> = servers
            .into_iter()
            .filter(|server| !is_up(&server.power))
            .collect();
        if stopped.is_empty() {
            ui.outro("Every server is already on.");
            return Ok(Done::ok(&None::<Server>));
        }
        if every {
            stopped
        } else {
            vec![choose(
                ui,
                "Which server do you want to start?",
                stopped,
                "start",
            )?]
        }
    } else {
        picks(&servers, names)?
    };
    let many = every || names.len() > 1;
    let last = chosen.len() - 1;
    let mut eula = Eula {
        flag: accept_eula,
        accepted: false,
    };
    let mut now = Vec::new();
    let mut failed = false;
    for (index, server) in chosen.into_iter().enumerate() {
        let started = start_one(ui, client, server, &mut eula, no_wait).await?;
        failed |= !started.ok;
        // The last server's next step ends the frame; the others' are said on the way.
        match started.next {
            Some(next) if index == last || started.interrupted => {
                ui.outro(next)
            }
            Some(next) => ui.say(Mark::Info, next),
            None if index == last => ui.close(),
            None => {}
        }
        now.push(started.server);
        if started.interrupted {
            break;
        }
    }
    let done = if many {
        Done::ok(&now)
    } else {
        Done::ok(&now[0])
    };
    Ok(if failed {
        Done { exit: 1, ..done }
    } else {
        done
    })
}

/// The Minecraft EULA as one `core-cli start` goes: accepted with its flag, or once asked.
struct Eula {
    flag: bool,
    accepted: bool,
}

/// What starting one server came to.
struct Started {
    /// As it is now.
    server: Server,
    /// What to say after it.
    next: Option<String>,
    ok: bool,
    /// The person stopped waiting: the servers after it are not started.
    interrupted: bool,
}

async fn start_one(
    ui: &Ui,
    client: &Client,
    server: Server,
    eula: &mut Eula,
    no_wait: bool,
) -> Result<Started> {
    let name = super::safe(&server.name);
    let ended = |server, next: String, ok| Started {
        server,
        next: Some(next),
        ok,
        interrupted: false,
    };
    if server.power == ServerPower::Stopping {
        bail!("{name} is still stopping. Start it once it has stopped");
    }
    if server.power == ServerPower::Running {
        let next = format!("{name} is already running. {}", join_at(&server));
        return Ok(ended(server, next, true));
    }
    let loading = format!("Loading {name}'s world");
    // One that is already starting is waited for like one this started.
    let spinner = if server.power == ServerPower::Starting {
        if no_wait {
            return Ok(ended(
                server,
                format!("{name} is already starting."),
                true,
            ));
        }
        ui.spinner(&loading)
    } else {
        if !server.eula_accepted && !eula.accepted {
            accept(ui, client, eula.flag).await?;
            eula.accepted = true;
        }
        let spinner = ui.spinner(format!("Starting {name}"));
        if let Err(error) = power(client, &server, PowerAction::Start).await {
            spinner.clear();
            return Err(error.wrap_err(format!("{name} did not start")));
        }
        if no_wait {
            let server = match get(client, &server).await {
                Ok(server) => server,
                Err(error) => {
                    spinner.clear();
                    return Err(error);
                }
            };
            spinner.done(format!("{name} is starting"));
            return Ok(Started {
                server,
                next: ui
                    .terminal()
                    .then(|| "Check on it with: core-cli status".to_owned()),
                ok: true,
                interrupted: false,
            });
        }
        spinner.message(&loading);
        spinner
    };
    // No time limit: a modded world can take minutes to load.
    let waited = tokio::select! {
        waited = wait_while(client, &server, |state| *state == ServerPower::Starting) => waited,
        _ = tokio::signal::ctrl_c() => {
            spinner.clear();
            let now = get(client, &server).await;
            // Said as it is now, which may no longer be starting; unread, it most likely is.
            let state = match now.as_ref().map(|now| &now.power) {
                Ok(ServerPower::Running) => "is running",
                Ok(ServerPower::Crashed) => "crashed",
                Ok(ServerPower::Starting) | Err(_) => "is still starting",
                Ok(_) => "is not running",
            };
            return Ok(Started {
                server: now.unwrap_or(server),
                next: Some(format!(
                    "Stopped waiting. {name} {state}. Check on it with: core-cli status"
                )),
                ok: true,
                interrupted: true,
            });
        }
    };
    let now = match waited {
        Ok(now) => now,
        Err(error) => {
            spinner.clear();
            return Err(error);
        }
    };
    let next = match now.power {
        ServerPower::Running => {
            spinner.done(format!("{name} is running"));
            let next = join_at(&now);
            return Ok(ended(now, next, true));
        }
        ServerPower::Crashed => {
            spinner.failed(format!("{name} crashed while starting"));
            format!(
                "See why with: core-cli logs {} -p",
                argument(&name, &now.server_id)
            )
        }
        ServerPower::Killed => {
            spinner.failed(format!("{name} was ended before it was ready"));
            format!(
                "Start it again with: core-cli start {}",
                argument(&name, &now.server_id)
            )
        }
        _ => {
            spinner.failed(format!("{name} stopped before it was ready"));
            format!(
                "See why with: core-cli logs {} -p",
                argument(&name, &now.server_id)
            )
        }
    };
    Ok(ended(now, next, false))
}

/// `Join at 192.168.1.20:25565 (your network) or 84.12.3.4:25565 (the internet)`.
fn join_at(server: &Server) -> String {
    let at = join_addresses(server, crate::network::public_ip::local_ipv4());
    if at.is_empty() {
        return format!("Players join on port {}", server.net.game_port);
    }
    let at: Vec<String> = at
        .iter()
        .map(|(address, place)| format!("{address} ({})", place.short()))
        .collect();
    format!(
        "Join at {}. Copy it with: core-cli address",
        at.join(" or ")
    )
}

/// Where a join address works.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Place {
    /// Only on the computer Core runs on.
    ThisComputer,
    /// Players on the same Wi-Fi or cable.
    YourNetwork,
    /// Everyone.
    Internet,
}

impl Place {
    fn short(self) -> &'static str {
        match self {
            Self::ThisComputer => "this computer",
            Self::YourNetwork => "your network",
            Self::Internet => "the internet",
        }
    }

    /// Who the address is for, said for someone who has never seen an IP address.
    fn who(self) -> &'static str {
        match self {
            Self::ThisComputer => "only Minecraft on this same computer",
            Self::YourNetwork => {
                "players on the same Wi-Fi or cable as this computer"
            }
            Self::Internet => "everyone else, from anywhere",
        }
    }
}

/// Where players join `server`: on this network, then from the internet when it is reachable
/// there. `local` is this computer's address on its network.
pub fn join_addresses(
    server: &Server,
    local: Option<std::net::Ipv4Addr>,
) -> Vec<(String, Place)> {
    use std::net::{IpAddr, SocketAddr};
    let port = server.net.game_port;
    // Core's own address when it listens on one, otherwise this computer's on its network.
    let ip = server
        .net
        .ip
        .as_deref()
        .and_then(|ip| ip.parse::<IpAddr>().ok());
    let near = match ip {
        Some(ip) if ip.is_loopback() => {
            Some((SocketAddr::new(ip, port).to_string(), Place::ThisComputer))
        }
        Some(ip) if on_a_network(ip) => {
            Some((SocketAddr::new(ip, port).to_string(), Place::YourNetwork))
        }
        _ => local.map(|ip| {
            (
                SocketAddr::new(IpAddr::V4(ip), port).to_string(),
                Place::YourNetwork,
            )
        }),
    };
    let outside = server.net.outside.as_ref().map(|outside| {
        let address = match outside.ip.parse::<IpAddr>() {
            Ok(ip) => SocketAddr::new(ip, outside.port).to_string(),
            Err(_) => format!("{}:{}", outside.ip, outside.port),
        };
        (address, Place::Internet)
    });
    near.into_iter().chain(outside).collect()
}

/// An address that only reaches this network: a private or link-local one.
fn on_a_network(ip: std::net::IpAddr) -> bool {
    use std::net::IpAddr;
    match ip {
        IpAddr::V4(ip) => ip.is_private() || ip.is_link_local(),
        IpAddr::V6(ip) => ip.is_unique_local() || ip.is_unicast_link_local(),
    }
}

/// `core-cli address`: where players join a server, each address with who it is for. In a
/// terminal the one most people need is copied, since a terminal cannot copy on a click.
pub async fn address(
    ui: &Ui,
    client: &Client,
    name: Option<&str>,
) -> Result<Done> {
    #[derive(Serialize)]
    struct Address {
        address: String,
        place: Place,
    }
    ui.begin();
    let servers = all(client).await?;
    if servers.is_empty() {
        bail!(NO_SERVERS);
    }
    let server = match name {
        Some(name) => pick(&servers, name)?,
        None if servers.len() == 1 => {
            servers.into_iter().next().expect("one server")
        }
        None => choose(ui, "Which server?", servers, "address")?,
    };
    let mut at =
        join_addresses(&server, crate::network::public_ip::local_ipv4());
    if !at.is_empty()
        && server.net.on_this_computer
        && !at.iter().any(|(_, place)| *place == Place::ThisComputer)
    {
        let here = format!("localhost:{}", server.net.game_port);
        at.insert(0, (here, Place::ThisComputer));
    }
    let json: Vec<Address> = at
        .iter()
        .map(|(address, place)| Address {
            address: address.clone(),
            place: *place,
        })
        .collect();
    if !ui.terminal() {
        // Piped, the addresses alone, the internet one last when there is one.
        ui.say(
            Mark::Info,
            at.iter()
                .map(|(address, _)| address.as_str())
                .collect::<Vec<_>>()
                .join("\n"),
        );
        return Ok(Done::ok(&json));
    }
    let name = super::safe(&server.name);
    if at.is_empty() {
        ui.outro(format!(
            "Players join {name} on port {}. Find this computer's address with: core-cli network",
            server.net.game_port
        ));
        return Ok(Done::ok(&json));
    }
    let rows: Vec<Vec<String>> = at
        .iter()
        .map(|(address, place)| {
            vec![
                draw::ink(place.short(), draw::LABEL),
                draw::strong(address, draw::VALUE),
                draw::ink(place.who(), draw::LABEL),
            ]
        })
        .collect();
    let mut block = vec![draw::strong(&name, draw::WHITE)];
    block.extend(draw::columns(None, &rows));
    ui.say(Mark::Done, block.join("\n"));
    // The internet one works everywhere, so it is the one to send a friend.
    let (best, _) = at.last().expect("an address");
    let copy = if draw::copy(best) {
        format!(
            "Copied {best}. In Minecraft: Multiplayer, Add Server, paste it."
        )
    } else {
        format!("In Minecraft: Multiplayer, Add Server, enter {best}.")
    };
    let offline = if is_up(&server.power) {
        String::new()
    } else {
        format!(
            " {name} is off. Start it with: core-cli start {}",
            argument(&name, &server.server_id)
        )
    };
    ui.outro(format!("{copy}{offline}"));
    Ok(Done::ok(&json))
}

/// No server starts before the owner accepts the Minecraft EULA, once for every server.
async fn accept(ui: &Ui, client: &Client, flag: bool) -> Result<()> {
    if !flag {
        let eula = client.call(GetEula {}).await?;
        if !ui.terminal() {
            bail!(
                "servers start once you accept the Minecraft EULA ({}). Pass --accept-eula to accept it, or accept it in Amberite",
                eula.url
            );
        }
        ui.say(
            Mark::Info,
            format!(
                "Minecraft servers need you to accept the Minecraft EULA first.\n{}",
                eula.url
            ),
        );
        let question = "Do you accept the Minecraft EULA, for every server on this Amberite Core?";
        if !ui.confirm(question, "--accept-eula")? {
            bail!(
                "the server was not started: the Minecraft EULA is not accepted"
            );
        }
    }
    client.call(AcceptEula {}).await?;
    Ok(())
}

/// `core-cli stop`: each server named, every running one, or one picked from a list. One server
/// named or picked is answered with that server as it is now, more with the ones it stopped.
pub async fn stop(
    ui: &Ui,
    client: &Client,
    names: &[String],
    every: bool,
    kill: bool,
    yes: bool,
) -> Result<Done> {
    ui.begin();
    let servers = all(client).await?;
    let asked = match names {
        [_, ..] => picks(&servers, names)?,
        [] if every => servers,
        [] => {
            let mut running = servers;
            running.retain(|server| is_up(&server.power));
            if running.is_empty() {
                ui.outro("No server is running.");
                return Ok(Done::ok(&None::<Server>));
            }
            vec![choose(
                ui,
                "Which server do you want to stop?",
                running,
                "stop",
            )?]
        }
    };
    let (chosen, down): (Vec<Server>, Vec<Server>) =
        asked.into_iter().partition(|server| is_up(&server.power));
    let mut off = Vec::new();
    let mut exit = 0;
    for server in &down {
        let name = super::safe(&server.name);
        // Core only takes this for one that was to start again, after an update or a crash.
        match power(client, server, PowerAction::Stop).await {
            Ok(()) => off.push(format!("{name} is off, and now stays off.")),
            Err(error) if is_busy(&error) => {
                if !every {
                    off.push(format!("{name} is already stopped."));
                }
            }
            // The ones that run still have to stop.
            Err(error) if every => {
                off.push(format!("{name}: {error}"));
                exit = 1;
            }
            Err(error) => return Err(error),
        }
    }
    let answer = |stopped: &[Server], kept: &[Server]| {
        let done = if every || names.len() > 1 {
            Done::ok(&stopped)
        } else {
            Done::ok(&stopped.first().or(kept.first()))
        };
        Done { exit, ..done }
    };
    if chosen.is_empty() {
        if off.is_empty() {
            off.push("No server is running.".to_owned());
        }
        ui.outro(off.join("\n"));
        return Ok(answer(&[], &down));
    }
    for line in off {
        ui.say(Mark::Info, line);
    }
    let (action, doing) = if kill {
        (PowerAction::Kill, "Ending")
    } else {
        (PowerAction::Stop, "Stopping")
    };
    // Stopping throws the players out, so someone has to mean it: asked of every server before
    // any is stopped, so a no, or nobody to ask, leaves them all as they were.
    let mut confirmed = Vec::new();
    for server in &chosen {
        let name = super::safe(&server.name);
        if let Some(players) = server.players.as_deref()
            && !players.is_empty()
            && !yes
        {
            let question = format!(
                "{} on {name} now: {}. Stop it anyway?",
                match players.len() {
                    1 => "1 player is".to_owned(),
                    count => format!("{count} players are"),
                },
                super::safe(&players.join(", "))
            );
            if !ui.confirm(&question, "--yes")? {
                continue;
            }
        }
        confirmed.push(server);
    }
    if confirmed.is_empty() {
        ui.outro(match chosen.as_slice() {
            [server] => {
                format!("{} keeps running.", super::safe(&server.name))
            }
            _ => "Nothing was stopped.".to_owned(),
        });
        return Ok(answer(&[], &chosen));
    }
    let mut stopped = Vec::new();
    // Left running because someone joined while the others were asked about.
    let mut joined = Vec::new();
    for (index, server) in confirmed.iter().copied().enumerate() {
        let name = super::safe(&server.name);
        // Nobody is thrown out that nobody was asked about: anyone who joined since the
        // question leaves the server running.
        if !yes {
            let now = get(client, server).await?;
            let asked = server.players.as_deref().unwrap_or_default();
            if now
                .players
                .iter()
                .flatten()
                .any(|player| !asked.contains(player))
            {
                joined.push(now);
                continue;
            }
        }
        let spinner = ui.spinner(if kill {
            format!("{doing} {name} without saving")
        } else {
            format!("Saving and stopping {name}")
        });
        let began = std::time::Instant::now();
        if let Err(error) = power(client, server, action.clone()).await {
            spinner.clear();
            return Err(error.wrap_err(format!("{name} did not stop")));
        }
        // No time limit, so no world is lost: one that takes long is told the way out.
        let offline = wait_while(client, server, is_up);
        tokio::pin!(offline);
        let slow = tokio::time::sleep(Duration::from_secs(30));
        tokio::pin!(slow);
        let mut hinted = kill;
        let waited = loop {
            tokio::select! {
                waited = &mut offline => break Some(waited),
                () = &mut slow, if !hinted => {
                    hinted = true;
                    let command = format!(
                        "core-cli stop {} --kill",
                        argument(&name, &server.server_id)
                    );
                    let hint = |command: String| {
                        format!("Still stopping {name}. To end it now: {command}")
                    };
                    if ui.terminal() {
                        spinner.message(hint(ui::paint(command, Tone::Accent)));
                    } else {
                        ui.say(Mark::Info, hint(command));
                    }
                }
                _ = tokio::signal::ctrl_c() => break None,
            }
        };
        let now = match waited {
            Some(Ok(now)) => now,
            Some(Err(error)) => {
                spinner.clear();
                return Err(error);
            }
            None => {
                spinner.clear();
                // This one is still stopping, and the confirmed ones after it were not stopped.
                let left: Vec<String> = confirmed[index..]
                    .iter()
                    .map(|server| super::safe(&server.name))
                    .collect();
                let kept = if joined.is_empty() {
                    String::new()
                } else {
                    format!(
                        " Still running, because someone joined: {}.",
                        joined
                            .iter()
                            .map(|server| super::safe(&server.name))
                            .collect::<Vec<_>>()
                            .join(", ")
                    )
                };
                ui.outro(format!(
                    "Stopped waiting. Not stopped yet: {}.{kept} Check with: core-cli status",
                    left.join(", ")
                ));
                return Ok(Done {
                    exit: 1,
                    ..answer(&stopped, std::slice::from_ref(server))
                });
            }
        };
        spinner.done(if kill {
            format!("Ended {name} without saving")
        } else {
            format!("Stopped {name} in {}", took(began.elapsed()))
        });
        stopped.push(now);
    }
    let names = |servers: &[Server]| -> String {
        servers
            .iter()
            .map(|server| super::safe(&server.name))
            .collect::<Vec<_>>()
            .join(", ")
    };
    if stopped.is_empty() {
        let (keeps, them, again) = match joined.as_slice() {
            [server] => (
                "keeps",
                "it",
                format!(
                    "core-cli stop {}",
                    argument(&super::safe(&server.name), &server.server_id)
                ),
            ),
            _ if every => ("keep", "them", "core-cli stop --all".to_owned()),
            _ => (
                "keep",
                "them",
                format!("core-cli stop {}", arguments(&joined)),
            ),
        };
        let kill = if kill { " --kill" } else { "" };
        ui.outro(format!(
            "{} {keeps} running: someone joined. Stop {them} anyway with: {again}{kill} --yes",
            names(&joined)
        ));
        return Ok(Done {
            exit: 1,
            ..answer(&[], &joined)
        });
    }
    // The ones the person said no to.
    let declined: Vec<Server> = chosen
        .into_iter()
        .filter(|server| {
            !stopped
                .iter()
                .chain(&joined)
                .any(|done| done.server_id == server.server_id)
        })
        .collect();
    if !declined.is_empty() {
        ui.say(Mark::Info, format!("Still running: {}", names(&declined)));
    }
    if !joined.is_empty() {
        ui.say(
            Mark::Warning,
            format!(
                "Still running, because someone joined: {}",
                names(&joined)
            ),
        );
    }
    if ui.terminal() {
        let again = arguments(&stopped);
        ui.outro(if stopped.len() == 1 {
            format!("Start it again with: core-cli start {again}")
        } else {
            format!("Start them again with: core-cli start {again}")
        });
    }
    let done = answer(&stopped, &[]);
    Ok(if joined.is_empty() {
        done
    } else {
        Done { exit: 1, ..done }
    })
}

/// `core-cli restart`: save, stop and start each server again, asking first where players are on.
pub async fn restart(
    ui: &Ui,
    client: &Client,
    names: &[String],
    every: bool,
    yes: bool,
) -> Result<Done> {
    ui.begin();
    let servers = all(client).await?;
    let on: Vec<Server> = servers
        .iter()
        .filter(|server| can_restart(&server.power))
        .cloned()
        .collect();
    let chosen = match names {
        [] if on.is_empty() => {
            ui.outro(NONE_ONLINE);
            return Ok(Done::ok(&Vec::<Server>::new()));
        }
        [] if every => on,
        [] => vec![choose(
            ui,
            "Which server do you want to restart?",
            on,
            "restart",
        )?],
        names => picks(&servers, names)?,
    };
    let mut now = Vec::new();
    let mut failed = false;
    let one = chosen.len() == 1;
    for server in chosen {
        let name = super::safe(&server.name);
        // Read again: a player may have joined while an earlier one restarted.
        let server = if yes {
            server
        } else {
            match get(client, &server).await {
                Ok(server) => server,
                Err(error) if one => return Err(error),
                Err(error) => {
                    ui.say(Mark::Warning, format!("Skipped {name}: {error:#}"));
                    failed = true;
                    continue;
                }
            }
        };
        if !can_restart(&server.power) {
            ui.say(
                Mark::Info,
                format!(
                    "{name} is not on. Start it with: core-cli start {}",
                    argument(&name, &server.server_id)
                ),
            );
            now.push(server);
            continue;
        }
        if let Some(players) = server.players.as_deref()
            && !players.is_empty()
            && !yes
        {
            let question = format!(
                "{} online on {name}. They will be dropped for a minute. Restart it?",
                match players.len() {
                    1 => "1 player is".to_owned(),
                    count => format!("{count} players are"),
                },
            );
            if !ui.confirm(&question, "--yes")? {
                ui.say(Mark::Info, format!("{name} keeps running."));
                now.push(server);
                continue;
            }
        }
        let spinner = ui.spinner(format!("Saving and restarting {name}"));
        let began = std::time::Instant::now();
        if let Err(error) = power(client, &server, PowerAction::Restart).await {
            spinner.clear();
            return Err(error.wrap_err(format!("{name} did not restart")));
        }
        let waited = wait_while(client, &server, |state| {
            matches!(state, ServerPower::Starting | ServerPower::Stopping)
        })
        .await;
        let server = match waited {
            Ok(server) => server,
            Err(error) => {
                spinner.clear();
                return Err(error);
            }
        };
        if server.power == ServerPower::Running {
            spinner
                .done(format!("Restarted {name} in {}", took(began.elapsed())));
        } else if server.linked_instance.as_ref().is_some_and(|linked| {
            matches!(
                linked.state,
                LinkedPackState::Pending | LinkedPackState::Applying
            )
        }) {
            spinner.done(format!(
                "{name} stopped to take a new version, and starts again after it"
            ));
        } else {
            failed = true;
            spinner.failed(format!(
                "{name} did not come back. See why with: core-cli logs {} -p",
                argument(&name, &server.server_id)
            ));
        }
        now.push(server);
    }
    match now.as_slice() {
        [server] if server.power == ServerPower::Running => {
            ui.outro(join_at(server))
        }
        _ => ui.close(),
    }
    let done = if now.len() == 1 && names.len() <= 1 && !every {
        Done::ok(&now[0])
    } else {
        Done::ok(&now)
    };
    Ok(if failed {
        Done { exit: 1, ..done }
    } else {
        done
    })
}

/// Pick one of `servers` from a list. Outside a terminal there is nobody to pick, so the
/// answer names them.
fn choose(
    ui: &Ui,
    question: &str,
    servers: Vec<Server>,
    command: &str,
) -> Result<Server> {
    let items: Vec<(usize, String, String)> = servers
        .iter()
        .enumerate()
        .map(|(index, server)| {
            // What tells two servers apart is on every row, not only the one in focus.
            (
                index,
                format!(
                    "{}  {}",
                    super::safe(&server.name),
                    ui::dim(format!(
                        "{} · port {}{}",
                        runs(server),
                        server.net.game_port,
                        server.players.as_deref().map_or_else(
                            String::new,
                            |players| {
                                format!(" · {} online", players.len())
                            }
                        )
                    ))
                ),
                String::new(),
            )
        })
        .collect();
    let names: Vec<String> = servers
        .iter()
        .map(|server| super::safe(&server.name))
        .collect();
    let how = match command {
        "stop" | "restart" => format!(
            "Name the server: core-cli {command} <server>, or all of them: core-cli {command} --all. On: {}",
            names.join(", ")
        ),
        "start" => format!(
            "Name the server: core-cli start <server>, or all of them: core-cli start --all. Off: {}",
            names.join(", ")
        ),
        _ => format!(
            "Name the server: core-cli {command} <server>. Servers: {}",
            names.join(", ")
        ),
    };
    let index = ui.select(question, &items, &how)?;
    Ok(servers
        .into_iter()
        .nth(index)
        .expect("an index from the list"))
}

/// Every server.
pub async fn all(client: &Client) -> Result<Vec<Server>> {
    let mut servers = client.stream(WatchServers {}).await?;
    servers
        .next()
        .await
        .ok_or_else(|| eyre!("Amberite Core closed the connection"))?
        .map_err(refused)
}

/// The server as it is now.
async fn get(client: &Client, server: &Server) -> Result<Server> {
    all(client)
        .await?
        .into_iter()
        .find(|now| now.server_id == server.server_id)
        .ok_or_else(|| eyre!("there is no server {}", server.server_id))
}

/// The servers `queries` name, each once, in the order named.
fn picks(servers: &[Server], queries: &[String]) -> Result<Vec<Server>> {
    let mut picked: Vec<Server> = Vec::new();
    for query in queries {
        let server = pick(servers, query)?;
        if !picked
            .iter()
            .any(|other| other.server_id == server.server_id)
        {
            picked.push(server);
        }
    }
    Ok(picked)
}

/// The server `query` names: its id or name, else the unique start of its id. A whole name wins
/// over the start of another server's id, so a server named `mc` stays reachable.
pub fn pick(servers: &[Server], query: &str) -> Result<Server> {
    // An empty start of an id would name every server.
    if query.trim().is_empty() {
        bail!("the server name is empty. See core-cli list");
    }
    let query_lower = query.to_lowercase();
    let exact: Vec<&Server> = servers
        .iter()
        .filter(|server| {
            server.server_id == query_lower
                || server.name.to_lowercase() == query_lower
        })
        .collect();
    let mut matches: Vec<Server> = if exact.is_empty() {
        servers
            .iter()
            .filter(|server| server.server_id.starts_with(&query_lower))
            .cloned()
            .collect()
    } else {
        exact.into_iter().cloned().collect()
    };
    match matches.len() {
        1 => Ok(matches.remove(0)),
        0 => bail!("there is no server named {query}. See core-cli list"),
        _ => bail!(
            "{query} names more than one server. Use the start of its id from core-cli list instead"
        ),
    }
}

pub fn state_name(state: &ServerPower) -> &'static str {
    match state {
        ServerPower::Stopped => "stopped",
        ServerPower::Starting => "starting",
        ServerPower::Running => "running",
        ServerPower::Stopping => "stopping",
        ServerPower::Crashed => "crashed",
        ServerPower::Killed => "ended",
    }
}

pub fn is_up(state: &ServerPower) -> bool {
    matches!(
        state,
        ServerPower::Starting | ServerPower::Running | ServerPower::Stopping
    )
}

/// One that loads its world finishes that first.
fn can_restart(state: &ServerPower) -> bool {
    matches!(state, ServerPower::Starting | ServerPower::Running)
}

/// Whether Core refused because of what the server is doing, such as nothing.
fn is_busy(error: &Report) -> bool {
    error
        .downcast_ref::<Refused>()
        .is_some_and(|refused| refused.tag == "ServerBusy")
}

async fn power(
    client: &Client,
    server: &Server,
    action: PowerAction,
) -> Result<()> {
    client
        .call(SetPower {
            server_id: server.server_id.clone(),
            action,
        })
        .await
}

/// Wait, with no time limit, while the server's state is `still`.
async fn wait_while(
    client: &Client,
    server: &Server,
    still: fn(&ServerPower) -> bool,
) -> Result<Server> {
    let mut servers = client.stream(WatchServers {}).await?;
    while let Some(list) = servers.next().await {
        let now = list
            .map_err(refused)?
            .into_iter()
            .find(|now| now.server_id == server.server_id)
            .ok_or_else(|| eyre!("there is no server {}", server.server_id))?;
        if !still(&now.power) {
            return Ok(now);
        }
    }
    bail!("Amberite Core closed the connection")
}

/// A server as the command line takes it: its name, quoted when it is more than one plain
/// word, or its id when the name holds what a shell reads even inside quotes.
pub fn argument(name: &str, id: &str) -> String {
    // A name like `--all` would be read as a flag, quoted or not.
    if name.is_empty() || name.starts_with('-') {
        return id.to_owned();
    }
    if name
        .chars()
        .all(|c| c.is_alphanumeric() || c == '-' || c == '_')
    {
        return name.to_owned();
    }
    let unquotable = |c: char| {
        matches!(c, '"' | '$' | '`' | '\\' | '!' | '%') || c.is_control()
    };
    if name.chars().any(unquotable) {
        id.to_owned()
    } else {
        format!("\"{name}\"")
    }
}

/// Each server's name as the command line takes it: `Survival "My World"`.
fn arguments(servers: &[Server]) -> String {
    servers
        .iter()
        .map(|server| argument(&super::safe(&server.name), &server.server_id))
        .collect::<Vec<_>>()
        .join(" ")
}

/// How long something took, to the second: `12s`, `2m 5s`.
fn took(elapsed: Duration) -> String {
    let seconds = elapsed.as_secs_f64().round().max(1.0) as u64;
    match seconds {
        0..60 => format!("{seconds}s"),
        _ => format!("{}m {}s", seconds / 60, seconds % 60),
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn server(id: &str, name: &str) -> Server {
        rsfx::schema::JsonCodec::from_json(serde_json::json!({
            "serverId": id, "name": name, "ownerId": null, "installing": false,
            "needsSetup": true, "loader": null, "loaderVersion": null, "gameVersion": null,
            "upstream": null, "icon": null,
            "net": {"ip": null, "port": 25565, "outside": null, "gamePort": 25565,
                "onThisComputer": false},
            "power": "stopped", "runningSince": null, "linkedInstance": null,
            "uploadedModpack": null, "sharedInstanceId": null, "reachability": null,
            "players": null, "memoryMb": 2048, "memoryUsedMb": null, "cpuPercent": null,
            "createdAt": "1970-01-01T00:00:00Z", "updateChannel": "release",
            "eulaAccepted": false
        }))
        .unwrap()
    }

    #[test]
    fn a_server_is_named_by_id_start_or_name() {
        let servers = || {
            vec![
                server("a1b2c3d4", "Survival"),
                server("a1b2ffff", "Creative"),
                server("mcq4n7xz", "Lobby"),
                server("k7m2p9qx", "mc"),
            ]
        };
        assert_eq!(pick(&servers(), "a1b2c").unwrap().name, "Survival");
        assert_eq!(pick(&servers(), "creative").unwrap().name, "Creative");
        assert!(pick(&servers(), "a1b2").is_err(), "ambiguous");
        assert_eq!(
            pick(&servers(), "mc").unwrap().name,
            "mc",
            "a name beats an id start"
        );
        assert_eq!(pick(&servers(), "mcq").unwrap().name, "Lobby");
        assert!(pick(&servers(), "nope").is_err());
        assert!(pick(&servers()[..1], "").is_err(), "empty");
        assert!(pick(&servers()[..1], " ").is_err(), "blank");
        // Named twice is one server, in the order named.
        let names = ["creative", "survival", "a1b2c"].map(String::from);
        let picked: Vec<String> = picks(&servers(), &names)
            .unwrap()
            .into_iter()
            .map(|server| server.name)
            .collect();
        assert_eq!(picked, ["Creative", "Survival"]);
    }

    #[test]
    fn the_plain_table_names_each_server_by_the_start_of_its_id() {
        let mut running =
            server("a1b2c3d4-0000-4000-8000-000000000001", "Survival");
        running.power = ServerPower::Running;
        running.game_version = Some("1.21.1".into());
        running.players = Some(vec!["Steve".into(), "Alex".into()]);
        let servers = [
            running,
            server("ffff0000-0000-4000-8000-000000000002", "Mini"),
        ];
        assert_eq!(
            table(&servers),
            "Survival\trunning\t1.21.1\t25565\tSteve,Alex\ta1b2c3d4-0000-4000-8000-000000000001\n\
             Mini\tstopped\tnot set up\t25565\t\tffff0000-0000-4000-8000-000000000002"
        );
    }

    #[test]
    fn a_hint_names_the_server_as_the_command_line_takes_it() {
        assert_eq!(argument("Survival", "s1"), "Survival");
        assert_eq!(argument("My World", "s1"), "\"My World\"");
        assert_eq!(argument("My \"Creative\" World", "s1"), "s1");
        assert_eq!(argument("$HOME", "s1"), "s1");
        assert_eq!(argument("--all", "s1"), "s1");
        assert_eq!(took(Duration::from_millis(200)), "1s");
        assert_eq!(took(Duration::from_secs(12)), "12s");
        assert_eq!(took(Duration::from_secs(125)), "2m 5s");
    }
}
