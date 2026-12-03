//! `copal list`, `copal start` and `copal stop`. A server is named by its name, or the start of
//! its id. Everything else about a server is done in the App.

use std::time::Duration;

use color_eyre::eyre::{Result, bail};
use contracts::{
    Empty, Json,
    core::{
        AcceptEula, ChangePower, GetEula, GetServer, ListServers, PowerAction,
        PowerChange, Server, ServerId, ServerPower,
    },
};

use super::{
    Client, Done,
    call::call,
    ui::{self, Mark, Tone, Ui},
};

/// `copal list`. With `running`, only the servers that are up.
pub async fn list(ui: &Ui, client: &Client, running: bool) -> Result<Done> {
    ui.begin();
    let mut servers = all(client).await?;
    if running {
        servers.retain(|server| is_up(server.power_state));
    }
    if servers.is_empty() {
        // Piped, the output is one row per server: no servers, no rows.
        if ui.terminal() {
            ui.outro(if running { NONE_RUNNING } else { NO_SERVERS });
        }
        return Ok(Done::ok(&servers));
    }
    if ui.terminal() {
        ui.say(
            Mark::Done,
            format!("{}\n{}", count(&servers), table(&servers, true)),
        );
        let up = servers
            .iter()
            .filter(|server| is_up(server.power_state))
            .count();
        ui.outro(if up == 0 {
            START_ONE.to_owned()
        } else if up == servers.len() {
            STOP_ONE.to_owned()
        } else {
            format!("{START_ONE}\n{STOP_ONE}")
        });
    } else {
        ui.say(Mark::Done, table(&servers, false));
    }
    Ok(Done::ok(&servers))
}

pub const NO_SERVERS: &str = "No servers yet. Create one in Amberite.";
const NONE_RUNNING: &str = "No server is running.";
pub const START_ONE: &str = "Start one: copal start <name>";
const STOP_ONE: &str = "Stop one: copal stop <name>";

/// `2 servers, 1 running`.
pub fn count(servers: &[Server]) -> String {
    let running = servers
        .iter()
        .filter(|server| is_up(server.power_state))
        .count();
    let total = servers.len();
    format!(
        "{total} server{}, {running} running",
        if total == 1 { "" } else { "s" }
    )
}

/// One line per server: name, state, what it runs, its port, and who is online. `drawn` is for a
/// terminal: a heading, and a coloured dot for each state. Without it the columns are
/// separated by tabs and end with the id, whose start names the server on the command line.
pub fn table(servers: &[Server], drawn: bool) -> String {
    let width = |title: &str, of: fn(&Server) -> String| {
        servers
            .iter()
            .map(|server| of(server).chars().count())
            .chain([title.len()])
            .max()
            .unwrap_or(0)
    };
    let name_width = width("NAME", |server| super::safe(&server.name));
    let runs_width = width("RUNS", runs);
    let mut lines = Vec::new();
    if drawn {
        lines.push(ui::dim(format!(
            "  {:<name_width$}  {:<8}  {:<runs_width$}  PORT   ONLINE",
            "NAME", "STATE", "RUNS"
        )));
    }
    lines.extend(servers.iter().map(|server| {
        let name = super::safe(&server.name);
        let state = state_name(server.power_state);
        let runs = runs(server);
        let port = server.net.game_port;
        if drawn {
            let online = match server.players.as_deref() {
                None => String::new(),
                Some([]) => ui::dim("0 online"),
                // A full server's names would run off the screen.
                Some([first, second, _, rest @ ..]) => super::safe(&format!(
                    "{first}, {second} +{}",
                    rest.len() + 1
                )),
                Some(players) => super::safe(&players.join(", ")),
            };
            format!(
                "{} {name:<name_width$}  {state:<8}  {runs:<runs_width$}  {port:<5}  {online}",
                dot(server.power_state),
            )
        } else {
            // Tabs, so a name or a loader with a space in it is still one column, and a name
            // with a tab or a line break in it is still one row of six.
            [
                name.replace(['\t', '\n'], " ").as_str(),
                state,
                runs.as_str(),
                &port.to_string(),
                &super::safe(
                    &server.players.as_deref().unwrap_or_default().join(","),
                ),
                server.server_id.as_str(),
            ]
            .join("\t")
        }
    }));
    lines.join("\n")
}

/// What a server runs: `Fabric 1.21.1`.
fn runs(server: &Server) -> String {
    match (&server.loader, &server.mc_version) {
        (Some(loader), Some(version)) => format!("{loader:?} {version}"),
        (None, Some(version)) => version.clone(),
        _ => "not set up".into(),
    }
}

fn dot(state: ServerPower) -> String {
    let on = ui::glyph("●", "*");
    match state {
        ServerPower::Running => ui::green(on),
        ServerPower::Starting | ServerPower::Stopping => ui::yellow(on),
        ServerPower::Crashed => ui::red(ui::glyph("✖", "x")),
        // The same dot, faint: a hollow one is what a list to pick from marks its rows with.
        ServerPower::Stopped | ServerPower::Killed => {
            ui::paint(ui::glyph("●", "-"), Tone::Faint)
        }
    }
}

/// `copal start`: each server named, one after the other, or one picked from a list. One
/// server is answered with that server, several with a list.
pub async fn start(
    ui: &Ui,
    client: &Client,
    names: &[String],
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
            .filter(|server| !is_up(server.power_state))
            .collect();
        if stopped.is_empty() {
            ui.outro("Every server is already running.");
            return Ok(Done::ok(&None::<Server>));
        }
        vec![choose(
            ui,
            "Which server do you want to start?",
            stopped,
            "start",
        )?]
    } else {
        picks(&servers, names)?
    };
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
    let done = if names.len() > 1 {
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

/// The Minecraft EULA as one `copal start` goes: accepted with its flag, or once asked.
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
    if server.power_state == ServerPower::Stopping {
        bail!("{name} is still stopping. Start it once it has stopped");
    }
    if server.power_state == ServerPower::Running {
        let next = format!("{name} is already running. {}", join_at(&server));
        return Ok(ended(server, next, true));
    }
    let loading = format!("Loading {name}'s world");
    // One that is already starting is waited for like one this started.
    let spinner = if server.power_state == ServerPower::Starting {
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
            let server =
                match call::<GetServer>(client, &id(&server), &(), Empty).await
                {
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
                    .then(|| "Check on it with: copal status".to_owned()),
                ok: true,
                interrupted: false,
            });
        }
        spinner.message(&loading);
        spinner
    };
    // No time limit: a modded world can take minutes to load.
    let waited = tokio::select! {
        waited = wait_while(client, &server, |state| state == ServerPower::Starting) => waited,
        _ = tokio::signal::ctrl_c() => {
            spinner.clear();
            let now = call::<GetServer>(client, &id(&server), &(), Empty).await;
            return Ok(Started {
                server: now.unwrap_or(server),
                next: Some(format!(
                    "Stopped waiting. {name} is still starting. Check on it with: copal status"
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
    let next = match now.power_state {
        ServerPower::Running => {
            spinner.done(format!("{name} is running"));
            let next = join_at(&now);
            return Ok(ended(now, next, true));
        }
        ServerPower::Crashed => {
            spinner.failed(format!("{name} crashed while starting"));
            "See why in Amberite.".to_owned()
        }
        ServerPower::Killed => {
            spinner.failed(format!("{name} was ended before it was ready"));
            format!("Start it again with: copal start {}", argument(&name))
        }
        _ => {
            spinner.failed(format!("{name} stopped before it was ready"));
            "See why in Amberite.".to_owned()
        }
    };
    Ok(ended(now, next, false))
}

/// `Join at 192.168.1.5:25565 on this network, 203.0.113.4:25565 from the internet`.
fn join_at(server: &Server) -> String {
    let at = super::status::addresses(
        server,
        crate::network::public_ip::local_ipv4(),
    );
    if at.is_empty() {
        return format!("Join on port {}", server.net.game_port);
    }
    format!("Join at {}", at.join(", "))
}

/// No server starts before the owner accepts the Minecraft EULA, once for every server.
async fn accept(ui: &Ui, client: &Client, flag: bool) -> Result<()> {
    if !flag {
        let eula = call::<GetEula>(client, &(), &(), Empty).await?;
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
    call::<AcceptEula>(client, &(), &(), Empty).await?;
    Ok(())
}

/// `copal stop`: each server named, every running one, or one picked from a list. One server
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
    let running = |servers: Vec<Server>| -> Vec<Server> {
        servers
            .into_iter()
            .filter(|server| is_up(server.power_state))
            .collect()
    };
    let many = every || names.len() > 1;
    let answer = |stopped: &[Server], kept: &[Server]| {
        if many {
            Done::ok(&stopped)
        } else {
            Done::ok(&stopped.first().or(kept.first()))
        }
    };
    let chosen = match names {
        [_, ..] => {
            let (up, down): (Vec<Server>, Vec<Server>) =
                picks(&servers, names)?
                    .into_iter()
                    .partition(|server| is_up(server.power_state));
            let stopped = |server: &Server| {
                format!("{} is already stopped.", super::safe(&server.name))
            };
            if up.is_empty() {
                ui.outro(
                    down.iter().map(stopped).collect::<Vec<_>>().join("\n"),
                );
                return Ok(answer(&[], &down));
            }
            for server in &down {
                ui.say(Mark::Info, stopped(server));
            }
            up
        }
        [] => {
            let running = running(servers);
            if running.is_empty() {
                ui.outro("No server is running.");
                return Ok(answer(&[], &[]));
            }
            if every {
                running
            } else {
                vec![choose(
                    ui,
                    "Which server do you want to stop?",
                    running,
                    "stop",
                )?]
            }
        }
    };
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
    for server in confirmed {
        let name = super::safe(&server.name);
        // Nobody is thrown out that nobody was asked about.
        let asked = server
            .players
            .as_deref()
            .is_some_and(|players| !players.is_empty());
        if !yes && !asked {
            let now =
                call::<GetServer>(client, &id(server), &(), Empty).await?;
            if now
                .players
                .as_ref()
                .is_some_and(|players| !players.is_empty())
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
        if let Err(error) = power(client, server, action).await {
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
                    let command = format!("copal stop {} --kill", argument(&name));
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
                ui.outro(format!(
                    "Stopped waiting. {name} is still stopping. Check on it with: copal status"
                ));
                let now = call::<GetServer>(client, &id(server), &(), Empty)
                    .await
                    .unwrap_or_else(|_| server.clone());
                stopped.push(now);
                return Ok(answer(&stopped, &[]));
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
                format!("copal stop {}", argument(&super::safe(&server.name))),
            ),
            _ if every => ("keep", "them", "copal stop --all".to_owned()),
            _ => ("keep", "them", format!("copal stop {}", arguments(&joined))),
        };
        ui.outro(format!(
            "{} {keeps} running: someone joined. Stop {them} anyway with: {again} --yes",
            names(&joined)
        ));
        return Ok(Done {
            exit: 1,
            ..answer(&[], &joined)
        });
    }
    // The ones the person said no to, and the ones someone joined.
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
            format!("Start it again with: copal start {again}")
        } else {
            format!("Start them again with: copal start {again}")
        });
    }
    let done = answer(&stopped, &[]);
    Ok(if joined.is_empty() {
        done
    } else {
        Done { exit: 1, ..done }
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
    let how = if command == "stop" {
        format!(
            "Name the server: copal stop <server>, or stop them all: copal stop --all. Running: {}",
            names.join(", ")
        )
    } else {
        format!(
            "Name the server: copal start <server>. Stopped: {}",
            names.join(", ")
        )
    };
    let index = ui.select(question, &items, &how)?;
    Ok(servers
        .into_iter()
        .nth(index)
        .expect("an index from the list"))
}

fn id(server: &Server) -> ServerId {
    ServerId {
        id: server.server_id.clone(),
    }
}

/// Every server.
pub async fn all(client: &Client) -> Result<Vec<Server>> {
    call::<ListServers>(client, &(), &(), Empty).await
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

/// The server `query` names: its name, its id, or the unique start of its id.
fn pick(servers: &[Server], query: &str) -> Result<Server> {
    // An empty start of an id would name every server.
    if query.trim().is_empty() {
        bail!("the server name is empty. See copal list");
    }
    let query_lower = query.to_lowercase();
    let mut matches: Vec<Server> = servers
        .iter()
        .filter(|server| {
            server.server_id.starts_with(&query_lower)
                || server.name.to_lowercase() == query_lower
        })
        .cloned()
        .collect();
    match matches.len() {
        1 => Ok(matches.remove(0)),
        0 => bail!("there is no server named {query}. See copal list"),
        _ => bail!(
            "{query} names more than one server. Use the start of its id from copal list instead"
        ),
    }
}

pub fn state_name(state: ServerPower) -> &'static str {
    match state {
        ServerPower::Stopped => "stopped",
        ServerPower::Starting => "starting",
        ServerPower::Running => "running",
        ServerPower::Stopping => "stopping",
        ServerPower::Crashed => "crashed",
        ServerPower::Killed => "ended",
    }
}

pub fn is_up(state: ServerPower) -> bool {
    matches!(
        state,
        ServerPower::Starting | ServerPower::Running | ServerPower::Stopping
    )
}

async fn power(
    client: &Client,
    server: &Server,
    action: PowerAction,
) -> Result<()> {
    let target = id(server);
    client
        .op(|op| {
            call::<ChangePower>(
                client,
                &target,
                &(),
                Json(PowerChange { action, op }),
            )
        })
        .await
}

/// Wait, with no time limit, while the server's state is `still`.
async fn wait_while(
    client: &Client,
    server: &Server,
    still: fn(ServerPower) -> bool,
) -> Result<Server> {
    loop {
        let now = call::<GetServer>(client, &id(server), &(), Empty).await?;
        if !still(now.power_state) {
            return Ok(now);
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

/// `name` as the command line takes it: quoted when it is more than one plain word.
fn argument(name: &str) -> String {
    if !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || c == '-' || c == '_')
    {
        name.to_owned()
    } else {
        format!("\"{name}\"")
    }
}

/// Each server's name as the command line takes it: `Survival "My World"`.
fn arguments(servers: &[Server]) -> String {
    servers
        .iter()
        .map(|server| argument(&super::safe(&server.name)))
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
        serde_json::from_value(serde_json::json!({
            "server_id": id, "name": name, "owner_id": null, "status": "available",
            "loader": null, "loader_version": null, "mc_version": null, "upstream": null,
            "flows": {"intro": true}, "icon": null,
            "net": {"ip": null, "port": 25565, "outside": null, "game_port": 25565},
            "power_state": "stopped", "linked_instance": null, "uploaded_modpack": null,
            "shared_instance_id": null,
            "reachability": null, "players": null, "memory_mb": 2048,
            "created_at": "1970-01-01T00:00:00Z", "update_channel": "release",
            "eula_accepted": false
        }))
        .unwrap()
    }

    #[test]
    fn a_server_is_named_by_id_start_or_name() {
        let servers = || {
            vec![
                server("a1b2c3d4-0000-4000-8000-000000000001", "Survival"),
                server("a1b2ffff-0000-4000-8000-000000000002", "Creative"),
            ]
        };
        assert_eq!(pick(&servers(), "a1b2c").unwrap().name, "Survival");
        assert_eq!(pick(&servers(), "creative").unwrap().name, "Creative");
        assert!(pick(&servers(), "a1b2").is_err(), "ambiguous");
        assert!(pick(&servers(), "nope").is_err());
        assert!(pick(&servers()[..1], " ").is_err(), "empty");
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
        running.power_state = ServerPower::Running;
        running.mc_version = Some("1.21.1".into());
        running.players = Some(vec!["Steve".into(), "Alex".into()]);
        let servers = [
            running,
            server("ffff0000-0000-4000-8000-000000000002", "Mini"),
        ];
        assert_eq!(
            table(&servers, false),
            "Survival\trunning\t1.21.1\t25565\tSteve,Alex\ta1b2c3d4-0000-4000-8000-000000000001\n\
             Mini\tstopped\tnot set up\t25565\t\tffff0000-0000-4000-8000-000000000002"
        );
        assert_eq!(count(&servers), "2 servers, 1 running");
    }

    #[test]
    fn a_hint_names_the_server_as_the_command_line_takes_it() {
        assert_eq!(argument("Survival"), "Survival");
        assert_eq!(argument("My World"), "\"My World\"");
        assert_eq!(took(Duration::from_millis(200)), "1s");
        assert_eq!(took(Duration::from_secs(12)), "12s");
        assert_eq!(took(Duration::from_secs(125)), "2m 5s");
    }
}
