//! Install steps a test decides, so the engine's and Core's workflow tests download nothing.

use std::collections::{BTreeMap, VecDeque};
use std::sync::Mutex;

use crate::api::metadata::VersionManifest;
use crate::{Engine, ErrorKind};

pub enum Install {
    Hang,
    Fail,
    Succeed,
}

static INSTALLS: Mutex<BTreeMap<String, VecDeque<Install>>> =
    Mutex::new(BTreeMap::new());

static FAILED_REMOVALS: Mutex<BTreeMap<String, usize>> =
    Mutex::new(BTreeMap::new());

/// Makes `versions` the Minecraft versions `engine` knows, so it downloads no list.
pub async fn minecraft_versions(engine: &Engine, versions: VersionManifest) {
    engine.games.versions.save_minecraft(versions).await;
}

/// Fails the next `times` deletions of `instance_id` by its cleanup.
pub fn fail_removals(instance_id: &str, times: usize) {
    removals().insert(instance_id.to_owned(), times);
}

/// The deletions of `instance_id` that will still fail.
pub fn failing_removals(instance_id: &str) -> usize {
    removals().get(instance_id).copied().unwrap_or(0)
}

pub(super) fn removal(instance_id: &str) -> crate::Result<()> {
    let mut removals = removals();
    match removals.get_mut(instance_id) {
        Some(left) if *left > 0 => {
            *left -= 1;
            Err(ErrorKind::LauncherError(
                "the stubbed deletion failed".to_owned(),
            )
            .into())
        }
        _ => Ok(()),
    }
}

fn removals() -> std::sync::MutexGuard<'static, BTreeMap<String, usize>> {
    FAILED_REMOVALS
        .lock()
        .unwrap_or_else(|poison| poison.into_inner())
}

/// The install steps of `instance_id`, one per attempt.
pub fn installs(instance_id: &str, steps: impl IntoIterator<Item = Install>) {
    lock().insert(instance_id.to_owned(), steps.into_iter().collect());
}

/// The attempts of `instance_id` that have not run.
pub fn left(instance_id: &str) -> usize {
    lock().get(instance_id).map_or(0, VecDeque::len)
}

/// The next attempt a test gave `instance_id`, or none to install for real.
pub(super) fn next(instance_id: &str) -> Option<Install> {
    lock().get_mut(instance_id)?.pop_front()
}

fn lock() -> std::sync::MutexGuard<'static, BTreeMap<String, VecDeque<Install>>>
{
    INSTALLS.lock().unwrap_or_else(|poison| poison.into_inner())
}

impl Install {
    pub(super) async fn run(self) -> crate::Result<()> {
        match self {
            Self::Hang => std::future::pending().await,
            Self::Fail => Err(ErrorKind::LauncherError(
                "the stubbed install failed".to_owned(),
            )
            .into()),
            Self::Succeed => Ok(()),
        }
    }
}
