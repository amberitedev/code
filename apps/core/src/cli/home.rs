//! `core-cli` typed alone: the commands. With `--json`, where this Core is on the way to being
//! used, and the one next step, for scripts.

use crate::core_rpcs::{CheckHealth, GetPairing};
use color_eyre::eyre::Result;
use serde::Serialize;

use super::{Client, Done, ui::Ui};
use crate::daemon::service;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Place {
    NotSetUp,
    NotRunning,
    NotPaired,
    Running,
}

#[derive(Serialize)]
struct Home {
    state: Place,
    /// The running version.
    version: Option<String>,
    /// Null when Core did not say.
    paired: Option<bool>,
    /// The one next command. `core-cli setup` takes an admin.
    next: &'static str,
}

pub async fn run(ui: &Ui, client: &Client) -> Result<Done> {
    if !ui.json() {
        ui.help(<super::Cli as clap::CommandFactory>::command().render_help());
        return Ok(Done::printed());
    }
    Ok(Done::ok(&look(client).await))
}

async fn look(client: &Client) -> Home {
    let Ok(health) = client.call(CheckHealth {}).await else {
        let (state, next) = match service::state() {
            service::State::NotRegistered => {
                (Place::NotSetUp, "core-cli setup")
            }
            service::State::Stopped | service::State::Running => {
                (Place::NotRunning, "core-cli doctor")
            }
        };
        return Home {
            state,
            version: None,
            paired: None,
            next,
        };
    };
    let version = Some(health.version);
    match client.call(GetPairing {}).await {
        Ok(pairing) if pairing.paired => Home {
            state: Place::Running,
            version,
            paired: Some(true),
            next: "core-cli status",
        },
        Ok(_) => Home {
            state: Place::NotPaired,
            version,
            paired: Some(false),
            next: "core-cli login",
        },
        // It runs: health said so. What it would not say is whether it is paired.
        Err(_) => Home {
            state: Place::Running,
            version,
            paired: None,
            next: "core-cli doctor",
        },
    }
}
