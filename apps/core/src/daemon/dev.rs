//! A Core that the dev runner (`scripts/dev-runner.ts`) runs. The dev shell sets
//! `COPAL_DEV_STACK` to the checkout's `.data`, and the runner then stands in for the service
//! manager: whether this Core is set up and running is what the runner's `runtime.json` says.

use std::{collections::HashMap, fs, path::PathBuf};

use serde::Deserialize;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

use super::config;

/// The dev stack's state, as far as this Core goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Program {
    /// No stack runs in this checkout.
    StackDown,
    /// What the runner says of this Core.
    Is(State),
}

/// A program's state in the runner, as `ProgramState` in `scripts/dev/protocol.ts` names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Starting,
    Running,
    Stopped,
    Failed,
}

impl std::fmt::Display for State {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Starting => "starting",
            Self::Running => "running",
            Self::Stopped => "stopped",
            Self::Failed => "failed",
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Runtime {
    pid: Option<u32>,
    #[serde(default)]
    programs: HashMap<String, State>,
    #[serde(default)]
    cores: Vec<RuntimeCore>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeCore {
    data_dir: PathBuf,
    index: u32,
}

/// Whether the dev shell started this copal.
pub fn active() -> bool {
    std::env::var_os("COPAL_DEV_STACK").is_some_and(|value| !value.is_empty())
}

/// This Core's state in the dev stack, or `None` outside one. A file the runner is rewriting,
/// or one a killed runner left, reads as a stack that is down.
pub fn program() -> Option<Program> {
    let data = PathBuf::from(
        std::env::var_os("COPAL_DEV_STACK")
            .filter(|value| !value.is_empty())?,
    );
    let runtime = fs::read(data.join("runtime.json"))
        .ok()
        .and_then(|text| serde_json::from_slice::<Runtime>(&text).ok())
        .filter(|runtime| runtime.pid.is_some_and(runs));
    let Some(runtime) = runtime else {
        return Some(Program::StackDown);
    };
    // The Core whose data folder this copal uses, as `CORE_DATA_DIR` names it.
    let folder = config::data_dir();
    let index = runtime
        .cores
        .iter()
        .find(|core| same_folder(&core.data_dir, &folder))
        .map_or(1, |core| core.index);
    let state = runtime
        .programs
        .get(&format!("core:{index}"))
        .copied()
        .unwrap_or(State::Stopped);
    Some(Program::Is(state))
}

fn runs(pid: u32) -> bool {
    let pid = Pid::from_u32(pid);
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[pid]),
        true,
        ProcessRefreshKind::nothing(),
    );
    system.process(pid).is_some()
}

fn same_folder(left: &std::path::Path, right: &std::path::Path) -> bool {
    match (dunce::canonicalize(left), dunce::canonicalize(right)) {
        (Ok(left), Ok(right)) => left == right,
        _ => left == right,
    }
}
