//! The Core, Amberite's self-hosted Minecraft server manager.
#![cfg_attr(
    test,
    allow(
        clippy::disallowed_methods,
        reason = "no crash cuts off a test's files"
    )
)]
// The engine's share and install futures nest deeper than the default allows.
#![recursion_limit = "256"]

// What the App reaches on this Core. Its Rust code lives in this crate, so the root brings it.
rsfx::import!({ CoreRpcs } from "@amberite/contracts/core-rpcs");

mod access;
mod api;
mod backups;
mod cli;
mod daemon;
mod db;
mod network;
mod servers;
mod settings;
mod storage;
mod update;
mod util;

use std::process::ExitCode;

use clap::{CommandFactory, FromArgMatches, error::ErrorKind};

use cli::{Cli, Command};

fn main() -> ExitCode {
    // `core-cli run` starts the Core itself, whose servers outlive both.
    #[cfg(windows)]
    copal_run::never_hand_on_our_output();
    // A copy of this program looks after the sandboxes on Windows.
    match copal_sandbox::helper::run_default() {
        Ok(true) => return ExitCode::SUCCESS,
        Ok(false) => {}
        Err(error) => {
            eprintln!("Error: the sandbox helper failed: {error:#}");
            return ExitCode::FAILURE;
        }
    }
    // Read before parsing, so a command line clap refuses still answers in JSON, and its
    // help has no colour.
    let json = std::env::args_os().any(|arg| arg == "--json");
    let no_color = cli::ui::without_color(
        std::env::args_os().any(|arg| arg == "--no-color"),
    );
    let mut command = Cli::command();
    if no_color {
        cli::ui::no_color();
        command = command.color(clap::ColorChoice::Never);
    }
    let parsed = command
        .try_get_matches_from_mut(std::env::args_os())
        .and_then(|mut matches| Cli::from_arg_matches_mut(&mut matches));
    let cli = match parsed {
        Ok(cli) => cli,
        Err(error)
            if json
                && !matches!(
                    error.kind(),
                    ErrorKind::DisplayHelp | ErrorKind::DisplayVersion
                ) =>
        {
            println!(
                "{}",
                cli::json_error(
                    "invalid_arguments",
                    error.render().to_string().trim()
                )
            );
            return ExitCode::from(2);
        }
        Err(error) => error.exit(),
    };
    let _ = color_eyre::install();
    #[cfg(windows)]
    if let Some(path) = &cli.elevated_output
        && let Err(error) = daemon::win::redirect_output(path)
    {
        eprintln!("Error: could not write to {}: {error}", path.display());
        return ExitCode::FAILURE;
    }
    match run(cli) {
        Ok(code) => ExitCode::from(code),
        Err(error) => {
            if json {
                println!("{}", cli::json_for(&error));
            } else {
                // The message and its causes on one line, without color-eyre's source location
                // and backtrace hint, which mean nothing to someone running the CLI.
                eprintln!("Error: {error:#}");
            }
            ExitCode::FAILURE
        }
    }
}

/// Run a command, and return its exit code once it printed how it ended.
fn run(Cli { json, command, .. }: Cli) -> color_eyre::Result<u8> {
    let small_runtime = || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
    };
    match command {
        Some(Command::Setup {
            owner,
            allow_downgrade,
            no_modify_path,
        }) => {
            let ui = cli::ui::Ui::new(json);
            let done = daemon::install::setup(
                &ui,
                owner.as_deref(),
                allow_downgrade,
                !no_modify_path,
            );
            Ok(cli::finish(&ui, json, done))
        }
        Some(Command::Uninstall {
            remove_data,
            keep_data,
            yes,
            no_modify_path,
        }) => {
            let ui = cli::ui::Ui::new(json);
            let done = daemon::install::uninstall(
                &ui,
                daemon::install::Removal {
                    remove_data,
                    keep_data,
                    yes,
                    path: !no_modify_path,
                },
            );
            Ok(cli::finish(&ui, json, done))
        }
        Some(Command::Run { service }) => daemon::run(service).map(|()| 0),
        Some(Command::Core) => daemon::core().map(|()| 0),
        Some(Command::Store(args)) => tokio::runtime::Runtime::new()?
            .block_on(sharing_storage::main(args))
            .map(|()| 0),
        command => Ok(small_runtime()?.block_on(cli::run(command, json))),
    }
}
