//! `core-cli update`: install a newer Core, go back to the one before, or change how it updates.

use std::time::Duration;

use crate::{
    core_rpcs::{
        CheckForUpdate, CheckHealth, GetServerSettings, GetUpdate,
        InstallUpdate, RollBack, SetServerSettings,
    },
    update::release::Channel,
};
use color_eyre::eyre::Result;
rsfx::import!({ UpdateStatus } from "@amberite/contracts/core");
use serde::Serialize;

use super::{
    Client, Done, Switch,
    client::Refused,
    on_off,
    ui::{Mark, Ui},
};
use crate::update::{launcher, versions::describe_failure};

/// What `core-cli update check` exits with when a newer release is available, as rustup's does.
const UPDATE_AVAILABLE: u8 = 100;

/// What cannot go with a change of settings, which installs nothing.
const SETTINGS_ONLY: [&str; 5] =
    ["check", "yes", "rollback", "retry", "allow_downgrade"];

#[derive(Debug, clap::Args)]
pub struct UpdateArgs {
    /// Only look for a newer release, without installing it. `core-cli update check`.
    #[arg(long, hide = true, conflicts_with_all = ["yes", "rollback"])]
    pub check: bool,
    /// Install without asking first.
    #[arg(short, long)]
    pub yes: bool,
    /// Change the release channel. `core-cli update channel`.
    #[arg(long, hide = true, conflicts_with_all = SETTINGS_ONLY)]
    pub channel: Option<Channel>,
    /// Turn automatic updates on or off. `core-cli update auto`.
    #[arg(long, hide = true, conflicts_with_all = SETTINGS_ONLY)]
    pub auto: Option<Switch>,
    /// Go back to the version before the last update. `core-cli update rollback`.
    #[arg(long, hide = true, conflicts_with_all = ["retry", "allow_downgrade"])]
    pub rollback: bool,
    /// Install the newest release even when it was tried here and rolled back.
    #[arg(long)]
    pub retry: bool,
    /// Install the channel's release even when it is older than this Amberite Core.
    #[arg(long)]
    pub allow_downgrade: bool,
}

/// `core-cli update channel`: change it, or with no channel ask which, or outside a terminal say
/// which it is.
pub async fn set_channel(
    ui: &Ui,
    client: &Client,
    channel: Option<Channel>,
) -> Result<Done> {
    ui.begin();
    let channel = match channel {
        Some(channel) => channel,
        None => {
            let status = client.call(GetUpdate {}).await?;
            if !ui.terminal() {
                ui.say(Mark::Info, self::channel(&status));
                return Ok(Done::ok(&status));
            }
            let items = [
                (
                    Channel::Stable,
                    "Stable".to_owned(),
                    "tested releases".to_owned(),
                ),
                (
                    Channel::Beta,
                    "Beta".to_owned(),
                    "new things first, less tested".to_owned(),
                ),
            ];
            ui.select_from(
                "Which versions should it get?",
                &items,
                status.channel.into(),
            )?
        }
    };
    change(ui, client, Some(channel), None).await
}

/// `core-cli update auto`: as `channel`, for updating by itself.
pub async fn set_auto(
    ui: &Ui,
    client: &Client,
    switch: Option<Switch>,
) -> Result<Done> {
    ui.begin();
    let on = match switch {
        Some(switch) => bool::from(switch),
        None => {
            let status = client.call(GetUpdate {}).await?;
            if !ui.terminal() {
                ui.say(Mark::Info, on_off(status.auto_update));
                return Ok(Done::ok(&status));
            }
            let items = [
                (
                    true,
                    "On".to_owned(),
                    "installs new versions by itself".to_owned(),
                ),
                (
                    false,
                    "Off".to_owned(),
                    "only core-cli update installs them".to_owned(),
                ),
            ];
            ui.select_from("Update by itself?", &items, status.auto_update)?
        }
    };
    change(ui, client, None, Some(on)).await
}

async fn change(
    ui: &Ui,
    client: &Client,
    channel: Option<Channel>,
    auto_update: Option<bool>,
) -> Result<Done> {
    let status = save(client, channel, auto_update).await?;
    ui.outro(format!("Saved: {}", settings(&status)));
    Ok(Done::ok(&status))
}

/// Change the channel or auto-update, keeping the rest of the Core's settings.
async fn save(
    client: &Client,
    channel: Option<Channel>,
    auto_update: Option<bool>,
) -> Result<UpdateStatus> {
    let mut settings = client.call(GetServerSettings {}).await?;
    if let Some(channel) = channel {
        settings.update_channel = channel.into();
    }
    if let Some(auto_update) = auto_update {
        settings.auto_update = auto_update;
    }
    client.call(SetServerSettings { settings }).await?;
    client.call(GetUpdate {}).await
}

/// `core-cli update`.
pub async fn run(ui: &Ui, client: &Client, args: UpdateArgs) -> Result<Done> {
    ui.begin();
    if args.channel.is_some() || args.auto.is_some() {
        let status =
            save(client, args.channel, args.auto.map(bool::from)).await?;
        ui.outro(format!("Saved: {}", settings(&status)));
        return Ok(Done::ok(&status));
    }
    if args.rollback {
        return roll_back(ui, client, args.yes).await;
    }

    let spinner = ui.spinner("Checking for updates");
    let status = match client.call(CheckForUpdate {}).await {
        Ok(status) => status,
        // Nothing released on the channel is nothing to do, not a failure.
        Err(error)
            if error
                .downcast_ref::<Refused>()
                .is_some_and(|refused| refused.tag == "UpdateUnavailable") =>
        {
            let status = client.call(GetUpdate {}).await;
            let status = match status {
                Ok(status) => status,
                Err(error) => {
                    spinner.clear();
                    return Err(error);
                }
            };
            spinner.done(format!(
                "Running {}. Nothing is released on this channel yet",
                v(&status.version)
            ));
            ui.outro(super::ui::dim(settings(&status)));
            return Ok(Done::ok(&status));
        }
        Err(error) => {
            spinner.clear();
            return Err(error.wrap_err("Could not check for updates"));
        }
    };
    if let Some(error) = &status.check_error {
        spinner.failed(format!("Could not check for updates: {error}"));
        ui.outro("It tries again by itself. More in: core-cli logs");
        return Ok(Done::failed(&status));
    }
    // A check reports only what is available; the overrides decide what an install takes.
    // `--retry` lifts only the failed-release check, so it offers a newer release, never an
    // older one, which Core would refuse without `--allow-downgrade`.
    let newer = |latest: &str| {
        semver::Version::parse(latest).ok()
            > semver::Version::parse(&status.version).ok()
    };
    let Some(latest) = status.latest.clone().filter(|latest| {
        status.update_available
            || (!args.check
                && (args.allow_downgrade || (args.retry && newer(latest))))
    }) else {
        // Running the newest release, or kept off it by a trial that went back.
        spinner.done(
            if status.latest.as_deref() == Some(status.version.as_str()) {
                format!("Running the latest, {}", v(&status.version))
            } else {
                format!("Running {}", v(&status.version))
            },
        );
        if let Some((_, text)) = news(&status) {
            ui.say(Mark::Warning, text);
        }
        ui.outro(super::ui::dim(settings(&status)));
        return Ok(Done::ok(&status));
    };
    let available =
        format!("{} available (you have {})", v(&latest), v(&status.version));
    // With nobody to ask, say so before anything is printed as if it had worked.
    if !args.check && !args.yes && !ui.terminal() {
        spinner.clear();
        color_eyre::eyre::bail!(
            "{available}. Pass --yes to install it, or --check to only look"
        );
    }
    spinner.done(available);
    if args.check {
        ui.say(Mark::Info, super::ui::dim(settings(&status)));
        ui.outro("Install it with: core-cli update");
        return Ok(Done {
            exit: UPDATE_AVAILABLE,
            ..Done::ok(&status)
        });
    }
    let latest = v(&latest);
    let question = format!("Install {latest} now? Servers keep running.");
    if !args.yes && !ui.confirm_expected(&question, "--yes")? {
        ui.outro("Not installed. Install it later with: core-cli update");
        return Ok(Done::ok(&status));
    }
    let spinner = ui.spinner(format!("Installing {latest}"));
    let apply = InstallUpdate {
        allow_downgrade: Some(args.allow_downgrade),
        retry: Some(args.retry),
    };
    let restarting = match client.call(apply).await {
        Ok(restarting) => restarting,
        Err(error) => {
            spinner.clear();
            return Err(error.wrap_err(format!("Could not install {latest}")));
        }
    };
    spinner.message(format!("Restarting into {}", v(&restarting.version)));
    Ok(restarted(ui, client, spinner, restarting.version, "Updated to").await)
}

/// `core-cli update rollback`.
async fn roll_back(ui: &Ui, client: &Client, yes: bool) -> Result<Done> {
    let status = client.call(GetUpdate {}).await?;
    let Some(previous) = &status.previous else {
        ui.outro(format!(
            "No earlier version to go back to. Running {}",
            v(&status.version)
        ));
        return Ok(Done::failed(&status));
    };
    let previous = v(previous);
    if !yes {
        if ui.terminal() {
            ui.say(
                Mark::Warning,
                format!(
                    "Going back to {previous} restores the database from before the update.\nChanges since then are lost. Worlds are not touched."
                ),
            );
        }
        let question = format!("Go back to {previous}?");
        if !ui.confirm(&question, "--yes")? {
            ui.outro("Nothing changed.");
            return Ok(Done::ok(&status));
        }
    }
    let spinner = ui.spinner(format!("Going back to {previous}"));
    let restarting = match client.call(RollBack {}).await {
        Ok(restarting) => restarting,
        Err(error) => {
            spinner.clear();
            return Err(
                error.wrap_err(format!("Could not go back to {previous}"))
            );
        }
    };
    Ok(
        restarted(ui, client, spinner, restarting.version, "Went back to")
            .await,
    )
}

/// `stable · auto updates on`.
fn settings(status: &UpdateStatus) -> String {
    format!(
        "{} · auto updates {}",
        channel(status),
        on_off(status.auto_update)
    )
}

/// `v0.1.0`.
fn v(version: &str) -> String {
    format!("v{}", version.trim_start_matches('v'))
}

/// `stable`.
pub(super) fn channel(status: &UpdateStatus) -> String {
    format!("{:?}", status.channel).to_lowercase()
}

/// What `core-cli status` says about updates, when there is something to say, and whether it is
/// a warning: a newer release, or one that was tried and rolled back.
pub fn news(status: &UpdateStatus) -> Option<(bool, String)> {
    if status.update_available
        && let Some(latest) = &status.latest
    {
        return Some((
            false,
            format!(
                "{} available. Install it with: core-cli update",
                v(latest)
            ),
        ));
    }
    let failed = status.failed.as_deref()?;
    let newer = semver::Version::parse(failed).ok()?
        > semver::Version::parse(&status.version).ok()?;
    if !newer {
        return None;
    }
    let how = status
        .failed_reason
        .clone()
        .map_or("did not prove healthy", |trial| {
            describe_failure(trial.into())
        });
    Some((
        true,
        format!(
            "{} was tried and rolled back: it {how}.\nStaying on {} until a newer release. Try again with: core-cli update --retry",
            v(failed),
            v(&status.version)
        ),
    ))
}

/// How a restart into another version went, as the CLI saw it.
#[derive(Debug, Serialize)]
pub struct Restarted {
    /// The version Core restarted into.
    pub requested: String,
    /// The version that answered last, `None` when none did.
    pub running: Option<String>,
    pub outcome: RestartOutcome,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RestartOutcome {
    /// `requested` answers.
    Running,
    /// Another version answers: the launcher went back to it.
    WentBack,
    /// No version answered in time.
    Unreachable,
}

/// Wait while Core restarts into `requested`, and say how it went. Anything but `requested`
/// answering in the end is a failure.
async fn restarted(
    ui: &Ui,
    client: &Client,
    spinner: super::ui::Spinner<'_>,
    requested: String,
    done: &str,
) -> Done {
    let running = wait_for(client, &requested).await;
    let outcome = match &running {
        Some(running) if *running == requested => RestartOutcome::Running,
        Some(_) => RestartOutcome::WentBack,
        None => RestartOutcome::Unreachable,
    };
    // The launcher records how a trial failed; ask the version that took over, briefly, since
    // the outcome is known without it.
    let how = match outcome {
        RestartOutcome::WentBack => tokio::time::timeout(
            Duration::from_secs(5),
            client.call(GetUpdate {}),
        )
        .await
        .ok()
        .and_then(Result::ok)
        .filter(|status| status.failed.as_deref() == Some(&*requested))
        .and_then(|status| status.failed_reason),
        _ => None,
    }
    .map_or("did not prove healthy", |trial| {
        describe_failure(trial.into())
    });
    match (outcome, &running) {
        (RestartOutcome::Running, _) => {
            spinner.done(format!(
                "{done} {}. Servers kept running.",
                v(&requested)
            ));
            ui.close();
        }
        (RestartOutcome::WentBack, Some(running)) => {
            spinner.failed(format!(
                "{} {how}. Went back to {}",
                v(&requested),
                v(running)
            ));
            ui.outro("Nothing was lost. More in: core-cli logs");
        }
        _ => {
            spinner.failed(format!(
                "No answer after restarting into {}",
                v(&requested)
            ));
            ui.outro("Find out why with: core-cli doctor");
        }
    }
    let restarted = Restarted {
        requested,
        running,
        outcome,
    };
    if outcome == RestartOutcome::Running {
        Done::ok(&restarted)
    } else {
        Done::failed(&restarted)
    }
}

/// Wait while Core restarts, until it answers as `version` or its trial is over, and return the
/// version that answered last.
async fn wait_for(client: &Client, version: &str) -> Option<String> {
    let mut seen = None;
    let deadline = std::time::Instant::now()
        + launcher::HEALTH_TIMEOUT
        + Duration::from_secs(30);
    while std::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_secs(1)).await;
        // What answers now, not what answered once: a version that answered and then died
        // did not take over.
        seen = tokio::time::timeout(
            Duration::from_secs(5),
            client.call(CheckHealth {}),
        )
        .await
        .ok()
        .and_then(Result::ok)
        .map(|health| health.version);
        if seen.as_deref() == Some(version) {
            return seen;
        }
    }
    seen
}
