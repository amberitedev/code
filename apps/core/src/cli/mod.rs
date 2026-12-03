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
mod home;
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
    /// Is it running, which account, which servers.
    #[command(
        after_help = "For a script, copal list prints the servers alone, and --json prints everything."
    )]
    Status,
    /// Find and fix problems.
    #[command(
        after_help = "Exits with 1 when a check fails, and with 0 when there are only warnings."
    )]
    Doctor {
        /// Apply every fix that can be applied, without asking.
        #[arg(long)]
        fix: bool,
        /// Print a full report to paste when asking for help.
        #[arg(short, long)]
        verbose: bool,
        /// Apply only the fixes for these checks. `copal doctor` passes it when it reruns as
        /// admin.
        #[arg(long, hide = true, requires = "fix")]
        only: Vec<String>,
    },
    /// Link it to your Amberite account.
    Pair {
        /// Show the code and leave, without waiting for approval.
        #[arg(long)]
        no_wait: bool,
    },
    /// Unlink it from your Amberite account.
    Unpair {
        /// Do not ask first.
        #[arg(short, long)]
        yes: bool,
    },
    /// List servers.
    #[command(
        after_help = "Piped, each server is one line of tab-separated columns: name, state, what it runs, port, who is online (empty when nobody is), id."
    )]
    List {
        /// Only the servers that are up.
        #[arg(long)]
        running: bool,
    },
    /// Start servers. No name: pick from a list.
    Start {
        /// Each server's name, or the start of its id.
        #[arg(value_name = "NAME")]
        servers: Vec<String>,
        /// Accept the Minecraft EULA (https://aka.ms/MinecraftEULA) for every server.
        #[arg(long)]
        accept_eula: bool,
        /// Return once Amberite Core starts it, without waiting for its world to load.
        #[arg(long)]
        no_wait: bool,
    },
    /// Save and stop servers. No name: pick from a list.
    Stop {
        /// Each server's name, or the start of its id.
        #[arg(value_name = "NAME")]
        servers: Vec<String>,
        /// Stop every running server.
        #[arg(long, conflicts_with = "servers")]
        all: bool,
        /// End the server now, without saving. For one that no longer answers.
        #[arg(long)]
        kill: bool,
        /// Stop it even while players are online, without asking.
        #[arg(short, long)]
        yes: bool,
    },
    /// What takes disk space.
    Storage {
        /// List every server, not only the biggest.
        #[arg(long)]
        all: bool,
    },
    /// Show recent logs.
    #[command(
        after_help = "A terminal shows this computer's time. Piped, each line is as Amberite Core wrote it, in UTC.\nWith --follow, --json prints one {\"line\": ...} object per line."
    )]
    Logs {
        /// How many lines, up to 1000. 100 unless --since is given.
        #[arg(short = 'n', long)]
        lines: Option<usize>,
        /// Only lines from the last while: 30s, 10m, 2h or 1d.
        #[arg(long, value_parser = status::since)]
        since: Option<std::time::Duration>,
        /// Keep printing new lines until Ctrl+C.
        #[arg(short, long)]
        follow: bool,
    },
    /// Update, or change how it updates.
    #[command(
        after_help = "With --check, exits with 100 when a newer release is available, and with 0 when there is none."
    )]
    Update(update::UpdateArgs),
    /// Remove it from this computer. Needs admin.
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
        Some(Command::Doctor { fix, verbose, only }) => {
            doctor::run(&ui, &client, fix, verbose, &only).await
        }
        Some(Command::Pair { no_wait }) => {
            pairing::pair(&ui, &client, no_wait).await
        }
        Some(Command::Unpair { yes }) => {
            pairing::unpair(&ui, &client, yes).await
        }
        Some(Command::List { running }) => {
            servers::list(&ui, &client, running).await
        }
        Some(Command::Start {
            servers,
            accept_eula,
            no_wait,
        }) => {
            servers::start(&ui, &client, &servers, accept_eula, no_wait).await
        }
        Some(Command::Stop {
            servers,
            all,
            kill,
            yes,
        }) => servers::stop(&ui, &client, &servers, all, kill, yes).await,
        Some(Command::Storage { all }) => storage::run(&ui, &client, all).await,
        Some(Command::Logs {
            lines,
            since,
            follow,
        }) => status::logs(&ui, &client, lines, since, follow).await,
        Some(Command::Update(args)) => update::run(&ui, &client, args).await,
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
