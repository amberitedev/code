//! The `copal` command line: managing Core on this machine. Servers are created and managed in
//! the App; here they are only listed, started and stopped.
//!
//! `setup`, `uninstall`, `run`, and the hidden `core`, `shim` and `store` work on this machine
//! directly; every other command talks to the running Core over the local socket (see `client`),
//! so it works the same on every OS and with the backend down. Every command draws for a
//! terminal, prints plain lines anywhere else, and prints one JSON document with `--json` (see
//! `ui`).

mod call;
pub mod client;
mod doctor;
#[allow(dead_code)] // Used by the commands as they move onto it.
mod draw;
mod home;
mod logs;
mod network;
mod pairing;
mod servers;
mod status;
mod storage;
#[cfg(test)]
mod tests;
pub mod ui;
mod update;

use std::path::PathBuf;

use clap::{Parser, Subcommand};
use color_eyre::eyre::Result;
use serde::Serialize;
use serde_json::Value;

pub use client::Client;
use ui::Ui;

// No about line: `copal` alone prints the commands and nothing else.
#[derive(Debug, Parser)]
#[command(
    name = "copal",
    bin_name = "copal",
    version,
    disable_version_flag = true,
    styles = ui::help_styles(),
    disable_help_subcommand = true
)]
pub struct Cli {
    /// Print one JSON document instead of text, for scripts.
    #[arg(long, global = true)]
    pub json: bool,
    /// Print without colours. NO_COLOR does the same.
    #[arg(long, global = true)]
    pub no_color: bool,
    /// Print the version.
    #[arg(short = 'V', short_alias = 'v', long, action = clap::ArgAction::Version)]
    version: Option<bool>,
    /// Write everything to this file instead of the terminal. `copal` passes it to itself when
    /// it reruns a command as admin.
    #[arg(long, hide = true)]
    pub elevated_output: Option<PathBuf>,
    #[command(subcommand)]
    pub command: Option<Command>,
}

#[derive(Debug, Subcommand)]
pub enum Command {
    /// How it's doing: CPU, memory, disk, network, and the servers that are on or need you.
    #[command(
        alias = "info",
        after_help = "\
Examples:
  copal status          Everything at a glance
  copal status --json   The same, for scripts and agents

Tips:
  Allocated is set aside for servers but not used yet: each server's memory limit, and the disk
  space you promised to sharing.
  Every server, on or off: copal list. Why one stopped: copal logs <server>."
    )]
    Status,
    /// Every server: online, with problems, and offline.
    #[command(
        alias = "ls",
        alias = "servers",
        alias = "ps",
        after_help = "\
Examples:
  copal list            Every server
  copal list --online   Only the ones that are on
  copal list --json     For scripts and agents

Tips:
  A server is named by its name or the start of its id; ids are in --json.
  Piped, each server is one line of tab-separated columns: name, state, what it runs, port,
  who is online, id."
    )]
    List {
        /// Only the servers that are on.
        #[arg(short, long, alias = "running")]
        online: bool,
    },
    /// Start servers. No name: pick from a list.
    #[command(after_help = "\
Examples:
  copal start Survival          Start one and wait until players can join
  copal start Survival Lobby    Start several, one after the other
  copal start --all             Start every server that is off
  copal start Survival --no-wait

Tips:
  The first start asks you to accept the Minecraft EULA; --accept-eula accepts it for scripts.")]
    Start {
        /// Each server's name, or the start of its id.
        #[arg(value_name = "NAME")]
        servers: Vec<String>,
        /// Start every server that is off.
        #[arg(short, long, conflicts_with = "servers")]
        all: bool,
        /// Accept the Minecraft EULA (https://aka.ms/MinecraftEULA) for every server.
        #[arg(long)]
        accept_eula: bool,
        /// Return once it starts, without waiting for its world to load.
        #[arg(long)]
        no_wait: bool,
    },
    /// Save and stop servers. No name: pick from a list.
    #[command(after_help = "\
Examples:
  copal stop Survival           Save the world and stop
  copal stop --all              Stop every server
  copal stop Survival --kill    End one that no longer answers, without saving

Tips:
  With players online it asks first; --yes stops it anyway.")]
    Stop {
        /// Each server's name, or the start of its id.
        #[arg(value_name = "NAME")]
        servers: Vec<String>,
        /// Stop every server that is on.
        #[arg(short, long, conflicts_with = "servers")]
        all: bool,
        /// End it now, without saving. For one that no longer answers.
        #[arg(short, long, alias = "force")]
        kill: bool,
        /// Stop it even while players are online, without asking.
        #[arg(short, long)]
        yes: bool,
    },
    /// Stop servers and start them again. No name: pick from a list.
    #[command(after_help = "\
Examples:
  copal restart Survival    Save, stop and start again
  copal restart --all

Tips:
  With players online it asks first; --yes restarts it anyway.")]
    Restart {
        /// Each server's name, or the start of its id.
        #[arg(value_name = "NAME")]
        servers: Vec<String>,
        /// Restart every server that is on.
        #[arg(short, long, conflicts_with = "servers")]
        all: bool,
        /// Restart it even while players are online, without asking.
        #[arg(short, long)]
        yes: bool,
    },
    /// The address players join a server at, copied for you in a terminal.
    #[command(
        alias = "ip",
        alias = "addr",
        alias = "join",
        after_help = "\
Examples:
  copal address Survival    Print it and copy it
  copal address             Pick a server

Tips:
  The address on your network works for players on the same Wi-Fi or cable. The one from the
  internet works for everyone, once your router lets them in: copal network."
    )]
    Address {
        /// The server's name, or the start of its id.
        #[arg(value_name = "NAME")]
        server: Option<String>,
    },
    /// Link it to your Amberite account.
    #[command(
        alias = "pair",
        alias = "link",
        after_help = "\
Examples:
  copal login             Show a one-time code and open Amberite to approve it
  copal login --no-wait   Show the code and leave

Tips:
  Only enter the code if you started this. It expires after 15 minutes."
    )]
    Login {
        /// Show the code and leave, without waiting for approval.
        #[arg(long)]
        no_wait: bool,
    },
    /// Unlink it from your Amberite account.
    #[command(
        alias = "unpair",
        alias = "unlink",
        after_help = "\
Tips:
  Servers, worlds and backups stay on this computer. Your App stops reaching it, and its shares
  disconnect."
    )]
    Logout {
        /// Do not ask first.
        #[arg(short, long)]
        yes: bool,
    },
    /// How players and the App reach this computer, and what is blocked.
    #[command(
        alias = "net",
        alias = "netcheck",
        after_help = "\
Examples:
  copal network        Who can reach it, and through what
  copal network fix    Open this computer's firewall and try the router again

Tips:
  Amberite Core asks your router to forward its ports by itself, every few minutes. When the
  router won't, copal network says why and what to change in the router."
    )]
    Network {
        #[command(subcommand)]
        action: Option<NetworkAction>,
    },
    /// Find problems, and fix the ones that can be fixed here.
    #[command(
        alias = "check",
        alias = "diagnose",
        after_help = "\
Examples:
  copal doctor        Every check, in short
  copal doctor -v     The full report, to paste when asking for help
  copal doctor fix    Fix what can be fixed, asking first

Tips:
  Exits with 1 when a check fails, and with 0 when there are only warnings."
    )]
    Doctor {
        #[command(subcommand)]
        action: Option<DoctorAction>,
        /// Print the full report, to paste when asking for help.
        #[arg(short, long, alias = "report")]
        verbose: bool,
        /// The same as copal doctor fix.
        #[arg(long, hide = true)]
        fix: bool,
        /// Apply only the fixes for these checks. `copal doctor` passes it when it reruns as
        /// admin.
        #[arg(long, hide = true)]
        only: Vec<String>,
    },
    /// The same as copal doctor fix.
    #[command(hide = true, alias = "repair")]
    Fix {
        /// Fix everything that can be fixed, without asking.
        #[arg(short, long)]
        yes: bool,
    },
    /// What takes disk space, and what can go.
    #[command(
        alias = "disk",
        alias = "df",
        after_help = "\
Examples:
  copal storage            Everything, by kind, and what you can free
  copal storage servers    Each server's world and backups
  copal storage content    Mods, packs and Java, kept once and shared by every server
  copal storage clean      Choose what to remove
  copal storage limit 5    Keep up to 5 GB of unused downloads

Tips:
  Sizes take GB by default: 5, 500MB and 1TB all work."
    )]
    Storage {
        #[command(subcommand)]
        view: Option<StorageView>,
    },
    /// The disk space you lend friends for their shares, and its limits.
    #[command(
        alias = "share",
        after_help = "\
Examples:
  copal sharing                Use, limits, and what it holds
  copal sharing off            Stop lending space to other people's shares
  copal sharing limit 20       Lend at most 20 GB
  copal sharing limit --daily 5    Send at most 5 GB a day

Tips:
  Your own shares are kept whether this is on or off."
    )]
    Sharing {
        #[command(subcommand)]
        action: Option<SharingAction>,
    },
    /// What happened: servers starting, crashing, players joining. --debug for everything.
    #[command(
        alias = "log",
        alias = "events",
        alias = "activity",
        after_help = "\
Examples:
  copal logs                What happened today, newest at the bottom
  copal logs Survival       Only Survival
  copal logs --problems     Only crashes, freezes and failures, each with what to do
  copal logs -f             Keep showing new events
  copal logs --debug        Everything Amberite Core wrote, for bug reports
  copal logs --last 2h --json    For scripts and agents

Tips:
  In a terminal, ←→ moves between days. Piped, it prints and leaves."
    )]
    Logs {
        /// Only this server's events. With --debug, its console.
        #[arg(value_name = "SERVER")]
        server: Option<String>,
        /// Everything Amberite Core wrote, not only what happened.
        #[arg(short, long)]
        debug: bool,
        /// Only crashes, freezes and failures.
        #[arg(short, long)]
        problems: bool,
        /// Keep showing new lines until Ctrl+C.
        #[arg(short, long)]
        follow: bool,
        /// Only the last while: 30m, 2h, 7d.
        #[arg(long, alias = "since", value_parser = status::since)]
        last: Option<std::time::Duration>,
        /// At most this many lines.
        #[arg(short = 'n', long)]
        lines: Option<usize>,
    },
    /// Install the newest version, or change how it updates.
    #[command(
        alias = "upgrade",
        args_conflicts_with_subcommands = true,
        after_help = "\
Examples:
  copal update                  Install the newest version
  copal update check            Only look; exits 100 when there is one
  copal update rollback         Go back to the version before
  copal update channel beta     Get beta versions
  copal update auto off         Stop updating by itself"
    )]
    Update {
        #[command(subcommand)]
        action: Option<UpdateAction>,
        #[command(flatten)]
        args: update::UpdateArgs,
    },
    /// Print the version.
    #[command(hide = true)]
    Version,
    /// Remove it from this computer. Needs admin.
    #[command(
        alias = "remove",
        after_help = "\
Tips:
  Without --remove-data or --keep-data, a terminal asks what to do with your servers, worlds
  and backups."
    )]
    Uninstall {
        /// Also delete the data folder (every server, world, and backup), and remove this
        /// Amberite Core from its Amberite account.
        #[arg(long, conflicts_with = "keep_data")]
        remove_data: bool,
        /// Keep the data folder. Without either flag, a terminal asks.
        #[arg(long)]
        keep_data: bool,
        /// Do not ask first. The data folder is kept unless --remove-data is passed.
        #[arg(short, long)]
        yes: bool,
        /// Leave PATH as it is.
        #[arg(long)]
        no_modify_path: bool,
    },
    /// Set Amberite Core up as a service on this machine. The installer runs this once, as admin.
    #[command(hide = true)]
    Setup {
        /// The account that may use the copal CLI. Defaults to the one running setup.
        #[arg(long)]
        owner: Option<String>,
        /// Set up this copal even when Amberite Core has updated itself to a newer version.
        #[arg(long)]
        allow_downgrade: bool,
        /// Do not add copal to PATH.
        #[arg(long)]
        no_modify_path: bool,
    },
    /// Run Amberite Core in the foreground. The service runs this.
    #[command(hide = true)]
    Run {
        /// Set by the Windows service manager.
        #[arg(long, hide = true)]
        service: bool,
    },
    /// Amberite Core itself, as `copal run` starts it. Not for people.
    #[command(hide = true)]
    Core,
    /// Supervise one run of a server. Amberite Core starts this; it is not for people.
    #[command(hide = true)]
    Shim {
        #[arg(long)]
        data_dir: PathBuf,
        server: String,
    },
    /// The shared file pool's store. Amberite Core starts this; it is not for people.
    #[command(hide = true)]
    Store(sharing_storage::Args),
}

#[derive(Debug, Subcommand)]
pub enum NetworkAction {
    /// Open this computer's firewall for Amberite Core, and ask the router again.
    #[command(alias = "repair")]
    Fix {
        /// Do not ask first.
        #[arg(short, long)]
        yes: bool,
    },
}

#[derive(Debug, Subcommand)]
pub enum DoctorAction {
    /// Fix what can be fixed here, asking first. Asks for admin when it needs it.
    #[command(alias = "repair")]
    Fix {
        /// Fix everything that can be fixed, without asking.
        #[arg(short, long)]
        yes: bool,
    },
}

#[derive(Debug, Subcommand)]
pub enum StorageView {
    /// Each server's world and backups.
    Servers,
    /// Mods, packs, game installs and Java, kept once and shared by every server.
    Content,
    /// Choose what to remove: unused downloads, old backups.
    #[command(alias = "prune", alias = "cleanup")]
    Clean {
        /// Remove everything listed, without asking.
        #[arg(short, long)]
        yes: bool,
    },
    /// How much unused downloaded content to keep, so reinstalling is fast. No value: asks.
    #[command(alias = "keep")]
    Limit {
        /// In GB, or with a unit: 500MB, 5GB.
        #[arg(value_parser = size)]
        size: Option<u64>,
    },
}

#[derive(Debug, Subcommand)]
pub enum SharingAction {
    /// Lend disk space to other people's shares.
    On,
    /// Stop lending disk space. Your own shares stay.
    Off,
    /// The most disk space to lend, and the most to send a day. No value: asks.
    Limit {
        /// In GB, or with a unit: 500MB, 20GB, 1TB.
        #[arg(value_parser = size)]
        size: Option<u64>,
        /// The most to send a day.
        #[arg(long, value_parser = size)]
        daily: Option<u64>,
    },
}

#[derive(Debug, Subcommand)]
pub enum UpdateAction {
    /// Only look for a newer version. Exits 100 when there is one.
    Check,
    /// Go back to the version before the last update.
    #[command(alias = "undo")]
    Rollback {
        /// Do not ask first.
        #[arg(short, long)]
        yes: bool,
    },
    /// Which versions to get: stable or beta. No value: asks.
    Channel {
        channel: Option<contracts::core::Channel>,
    },
    /// Update by itself: on or off. No value: asks.
    Auto { switch: Option<Switch> },
}

/// A size as typed: `20` is GB; `500MB`, `20G`, `1TB` say their unit. Bytes.
pub fn size(text: &str) -> Result<u64, String> {
    let text = text.trim().to_ascii_uppercase();
    let split = text
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(text.len());
    let (number, unit) = text.split_at(split);
    let number: f64 = number
        .parse()
        .map_err(|_| format!("{text} is not a size. Try 20, 500MB or 1TB"))?;
    let unit = match unit.trim().trim_end_matches('B') {
        "" | "G" => 1u64 << 30,
        "M" => 1 << 20,
        "T" => 1 << 40,
        "K" => 1 << 10,
        _ => return Err(format!("{text} is not a size. Try 20, 500MB or 1TB")),
    };
    Ok((number * unit as f64).round() as u64)
}

/// How a command ended, after it showed its output through [`Ui`].
pub struct Done {
    /// What `--json` prints. `None` for a command that printed its JSON as it went.
    pub json: Option<Value>,
    /// The process's exit code: 0 when it did what was asked, 1 when it did not.
    pub exit: u8,
}

impl Done {
    pub fn ok(json: &impl Serialize) -> Self {
        Self {
            json: Some(serde_json::to_value(json).expect("answers serialize")),
            exit: 0,
        }
    }

    /// It worked, and printed its JSON as it went.
    pub fn printed() -> Self {
        Self {
            json: None,
            exit: 0,
        }
    }

    pub fn failed(json: &impl Serialize) -> Self {
        Self {
            exit: 1,
            ..Self::ok(json)
        }
    }
}

/// Text a server or a mod wrote, made safe to print: every control character but newline and
/// tab is shown escaped, so it cannot move the cursor, clear the screen, or change the terminal.
/// `--json` escapes by itself.
pub fn safe(text: &str) -> String {
    text.chars()
        .map(|c| {
            if c.is_control() && c != '\n' && c != '\t' {
                c.escape_unicode().to_string()
            } else {
                c.to_string()
            }
        })
        .collect()
}

/// An error as `--json` prints it, in the shape of Core's own errors: `error` is a code and
/// `description` is ready to show. Core's code when Core refused, `core_unreachable` when it
/// could not be reached, `invalid_arguments` for the command line, `failed` otherwise.
pub fn json_error(code: &str, description: &str) -> Value {
    serde_json::json!({ "error": code, "description": description })
}

/// The `--json` form of an error a command returned.
pub fn json_for(error: &color_eyre::Report) -> Value {
    if let Some(client::Refused(refused)) = error.downcast_ref() {
        let code = serde_json::to_value(refused.error)
            .ok()
            .and_then(|code| code.as_str().map(str::to_owned))
            .unwrap_or_else(|| "failed".into());
        return json_error(&code, &refused.description);
    }
    let code = if error.downcast_ref::<client::Unreachable>().is_some() {
        "core_unreachable"
    } else {
        "failed"
    };
    let (what, next) = describe(error);
    let next = next.map(|next| format!(" {next}"));
    json_error(code, &format!("{what}{}", next.unwrap_or_default()))
}

/// Print how a command ended, and return its exit code. An error is shown where the person is
/// looking: inside the frame a terminal has open, as one line anywhere else, as JSON with
/// `--json`.
pub fn finish(ui: &Ui, json: bool, result: Result<Done>) -> u8 {
    match result {
        Ok(done) => {
            if json && let Some(value) = &done.json {
                let text = serde_json::to_string_pretty(value)
                    .expect("JSON values print");
                println!("{text}");
            }
            done.exit
        }
        Err(error) if error.is::<ui::Cancelled>() => 1,
        Err(error) => {
            if json {
                println!("{}", json_for(&error));
            } else {
                let (what, next) = describe(&error);
                if !ui.abort(&what, next.as_deref()) {
                    let next = next.map(|next| format!(" {next}"));
                    eprintln!("Error: {what}{}", next.unwrap_or_default());
                }
            }
            1
        }
    }
}

/// An error as a person reads it: what is wrong, and the next step when there is one. A Core
/// that does not answer is said the way `copal` alone says it.
fn describe(error: &color_eyre::Report) -> (String, Option<String>) {
    let unreachable = error
        .is::<client::Unreachable>()
        .then(client::why_unreachable);
    match unreachable.as_ref().or_else(|| error.downcast_ref()) {
        Some(client::Stuck { what, next }) => {
            (what.clone(), Some(next.clone()))
        }
        None => (ui::sentence(&format!("{error:#}")), None),
    }
}

/// Run a command that talks to Core, and return its exit code.
pub async fn run(command: Option<Command>, json: bool) -> u8 {
    let ui = Ui::new(json);
    let client = Client::new();
    let result = match command {
        None => home::run(&ui, &client).await,
        Some(Command::Status) => status::run(&ui, &client).await,
        Some(Command::Doctor {
            action,
            verbose,
            fix,
            only,
        }) => {
            let (fix, yes) = match action {
                Some(DoctorAction::Fix { yes }) => (true, yes),
                None => (fix, fix),
            };
            doctor::run(&ui, &client, fix, yes, verbose, &only).await
        }
        Some(Command::Fix { yes }) => {
            doctor::run(&ui, &client, true, yes, false, &[]).await
        }
        Some(Command::Network { action }) => match action {
            None => network::run(&ui, &client).await,
            Some(NetworkAction::Fix { yes }) => {
                network::fix(&ui, &client, yes).await
            }
        },
        Some(Command::Login { no_wait }) => {
            pairing::pair(&ui, &client, no_wait).await
        }
        Some(Command::Logout { yes }) => {
            pairing::unpair(&ui, &client, yes).await
        }
        Some(Command::List { online }) => {
            servers::list(&ui, &client, online).await
        }
        Some(Command::Start {
            servers,
            all,
            accept_eula,
            no_wait,
        }) => {
            servers::start(&ui, &client, &servers, all, accept_eula, no_wait)
                .await
        }
        Some(Command::Stop {
            servers,
            all,
            kill,
            yes,
        }) => servers::stop(&ui, &client, &servers, all, kill, yes).await,
        Some(Command::Restart { servers, all, yes }) => {
            servers::restart(&ui, &client, &servers, all, yes).await
        }
        Some(Command::Address { server }) => {
            servers::address(&ui, &client, server.as_deref()).await
        }
        Some(Command::Storage { view }) => {
            storage::run(&ui, &client, view).await
        }
        Some(Command::Sharing { action }) => {
            storage::sharing(&ui, &client, action).await
        }
        Some(Command::Logs {
            server,
            debug,
            problems,
            follow,
            last,
            lines,
        }) => {
            logs::run(
                &ui,
                &client,
                logs::Query {
                    server,
                    debug,
                    problems,
                    follow,
                    last,
                    lines,
                },
            )
            .await
        }
        Some(Command::Update { action, mut args }) => {
            match action {
                Some(UpdateAction::Check) => args.check = true,
                Some(UpdateAction::Rollback { yes }) => {
                    args.rollback = true;
                    args.yes |= yes;
                }
                Some(UpdateAction::Channel { channel }) => {
                    return finish(
                        &ui,
                        json,
                        update::set_channel(&ui, &client, channel).await,
                    );
                }
                Some(UpdateAction::Auto { switch }) => {
                    return finish(
                        &ui,
                        json,
                        update::set_auto(&ui, &client, switch).await,
                    );
                }
                None => {}
            }
            update::run(&ui, &client, args).await
        }
        Some(Command::Version) => {
            if !json {
                println!("copal {}", env!("CARGO_PKG_VERSION"));
            }
            Ok(Done::ok(
                &serde_json::json!({ "version": env!("CARGO_PKG_VERSION") }),
            ))
        }
        Some(
            Command::Uninstall { .. }
            | Command::Setup { .. }
            | Command::Run { .. }
            | Command::Core
            | Command::Shim { .. }
            | Command::Store(_),
        ) => {
            unreachable!(
                "main runs the commands that do not talk to Amberite Core"
            )
        }
    };
    finish(&ui, json, result)
}

/// `on` or `off`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
pub enum Switch {
    On,
    Off,
}

impl From<Switch> for bool {
    fn from(switch: Switch) -> Self {
        switch == Switch::On
    }
}

/// `true` as `on`, for showing settings.
fn on_off(on: bool) -> &'static str {
    if on { "on" } else { "off" }
}
