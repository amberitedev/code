//! `copal logs`: what happened, and with `--debug` everything Core wrote.

use std::time::Duration;

use color_eyre::eyre::{Result, bail};

use super::{Client, Done, status, ui::Ui};

/// What `copal logs` was asked for.
#[derive(Debug, Default)]
pub struct Query {
    pub server: Option<String>,
    pub debug: bool,
    pub problems: bool,
    pub follow: bool,
    pub last: Option<Duration>,
    pub lines: Option<usize>,
}

/// `copal logs`. Until Core keeps an event log, every view reads its debug log.
pub async fn run(ui: &Ui, client: &Client, query: Query) -> Result<Done> {
    if query.server.is_some() {
        bail!(
            "this Amberite Core can't show one server's events yet. Update it with: copal update"
        );
    }
    status::logs(
        ui,
        client,
        query.lines,
        query.last,
        query.follow,
        query.problems,
    )
    .await
}
