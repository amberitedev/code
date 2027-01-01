//! `core-cli doctor`: everything Core needs to work, checked now. Problems come first, each with
//! its fix, and `--fix` applies the ones a program can apply.
//!
//! Core checks what only it can see (pairing, the backend, the router, Java) and answers over
//! the local socket. The service, the firewall and the disk are checked here, because they are
//! what is wrong when Core does not answer, and repairing the first two takes an admin. With
//! `--verbose` it prints a plain report of everything, to paste where someone helps.

use std::time::Duration;

use crate::core_rpcs::{
    CheckHealth, GetDoctor, GetLogs, GetPairing, GetUpdate,
};
use color_eyre::eyre::Result;
rsfx::import!({ CheckDetail, CheckState, Doctor, DoctorCheck, UpdateStatus } from "@amberite/contracts/core");
use serde::{Deserialize, Serialize};

use super::{
    Client, Done,
    client::Unreachable,
    status,
    ui::{self, Mark, Ui},
};
use crate::{
    daemon::{
        config::{self, Config},
        install::{self, admin_step, as_admin},
        paths::Paths,
        sandbox, service,
    },
    network::firewall,
};

/// The port a Core listens on unless its settings say otherwise.
const DEFAULT_PORT: u16 = 16662;
/// The checks Core answers, for naming them when it does not.
/// In the order their groups are shown.
const CORE_CHECKS: [&str; 7] = [
    "java", "sandbox", "version", "pairing", "backend", "router", "ports",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Group {
    Computer,
    Amberite,
    Network,
}

impl Group {
    const ALL: [Self; 3] = [Self::Computer, Self::Amberite, Self::Network];

    fn title(self) -> &'static str {
        match self {
            Self::Computer => "This computer",
            Self::Amberite => "Amberite",
            Self::Network => "Network",
        }
    }

    fn of(check: &str) -> Self {
        match check {
            "pairing" | "backend" => Self::Amberite,
            "router" | "ports" => Self::Network,
            _ => Self::Computer,
        }
    }
}

/// Why Core's own checks are missing.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Silent {
    /// Nothing answers on the local socket.
    Down,
    /// Core answers only the user who set it up, and this is root: `sudo core-cli doctor`, which
    /// is how the firewall is read and repaired on Linux.
    Root,
    /// Core answers only the user who set it up, and this is someone else.
    Foreign,
    /// Core answered, with an error, or with something this CLI cannot read.
    Other(String),
}

impl Silent {
    fn why(&self) -> String {
        match self {
            Self::Down => "They need Amberite Core running".into(),
            Self::Root | Self::Foreign => {
                "Amberite Core answers only the user who set it up".into()
            }
            Self::Other(why) => format!("Amberite Core did not answer: {why}"),
        }
    }
}

/// Something `--fix` can do. All take an admin.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Repair {
    StartService,
    OpenFirewall(u16),
    AllowSandbox,
}

impl Repair {
    fn label(self) -> String {
        match self {
            Self::StartService => "Start Amberite Core's service".into(),
            Self::OpenFirewall(port) => format!(
                "Let Amberite Core's ports through this computer's firewall (TCP and UDP {port}, and the server ports)"
            ),
            Self::AllowSandbox => {
                "Let Amberite Core run servers in a sandbox".into()
            }
        }
    }
}

#[derive(Debug, Clone, Serialize)]
struct Check {
    #[serde(flatten)]
    check: DoctorCheck,
    group: Group,
    /// `core-cli doctor fix` can repair it.
    fixable: bool,
    #[serde(skip)]
    repair: Option<Repair>,
    /// Skipped because Core did not answer. Said once for all of them, not once each.
    #[serde(skip)]
    unanswered: bool,
}

#[derive(Serialize)]
struct Report {
    /// In the order they are shown.
    checks: Vec<Check>,
    problems: usize,
    warnings: usize,
    ok: usize,
    skipped: usize,
    /// The checks `--fix` repaired.
    fixed: Vec<String>,
}

/// `core-cli doctor`, and with `fix` `core-cli doctor fix`. It fails, and exits non-zero, when a
/// check failed; warnings do not. `only` is the checks to repair, when this runs again as admin
/// to apply them.
pub async fn run(
    ui: &Ui,
    client: &Client,
    fix: bool,
    yes: bool,
    verbose: bool,
    only: &[String],
) -> Result<Done> {
    examine_and_fix(ui, client, fix, yes, verbose, only, |_| true).await
}

/// `core-cli network fix`: the repairs for the network alone.
pub async fn fix_network(ui: &Ui, client: &Client, yes: bool) -> Result<Done> {
    examine_and_fix(ui, client, true, yes, false, &[], |repair| {
        matches!(repair, Repair::OpenFirewall(_))
    })
    .await
}

/// Look, then, with `fix`, repair what `scope` takes: every repair with `yes`, otherwise the
/// ones picked from a list. A plain `core-cli doctor` only looks, and says what fixing would do.
async fn examine_and_fix(
    ui: &Ui,
    client: &Client,
    fix: bool,
    yes: bool,
    verbose: bool,
    only: &[String],
    scope: fn(&Repair) -> bool,
) -> Result<Done> {
    ui.begin();
    let admin = install::is_admin();
    if !only.is_empty() {
        install::require_admin("core-cli doctor fix")?;
        return repair_only(ui, client, only).await;
    }
    // Repairs take an admin, which Windows asks for from a terminal.
    let can_repair = admin || install::elevates(ui);
    let report = verbose && !ui.json();
    let mut found = examine(ui, client, admin).await;
    let mut fixed = Vec::new();
    let repairs: Vec<(String, Repair)> = repairs(&found.checks)
        .into_iter()
        .filter(|(_, repair)| scope(repair))
        .collect();
    if fix && can_repair && !repairs.is_empty() {
        let chosen = if yes {
            repairs.clone()
        } else {
            show(ui, &found.checks);
            let items: Vec<(usize, String, String)> = repairs
                .iter()
                .enumerate()
                .map(|(index, (name, repair))| {
                    (index, repair.label(), format!("fixes {name}"))
                })
                .collect();
            ui.multiselect(
                "Fix these? Space unticks one, Enter goes on.",
                &items,
                "Pass --yes to apply them all",
            )?
            .into_iter()
            .map(|index| repairs[index].clone())
            .collect()
        };
        if !chosen.is_empty() {
            fixed = repair(ui, client, admin, &chosen).await?;
            found = examine(ui, client, admin).await;
        }
    }
    if !report && (!fix || yes || !fixed.is_empty() || repairs.is_empty()) {
        show(ui, &found.checks);
    }

    let Tally {
        problems,
        warnings,
        ok,
        skipped,
        line,
        needs_admin,
    } = tally(&found.checks, fix, admin);
    if report {
        ui.close();
        let text = full_report(client, &found, &line).await;
        println!("{text}");
        if ui.terminal() {
            println!("\n{}", ui::dim("Copy everything above to share it."));
        }
    } else {
        ui.outro(line);
    }
    let report = Report {
        checks: found.checks,
        problems,
        warnings,
        ok,
        skipped,
        fixed,
    };
    Ok(if problems > 0 || needs_admin {
        Done::failed(&report)
    } else {
        Done::ok(&report)
    })
}

/// How one repair went, as the admin run tells the one that started it.
#[derive(Debug, Serialize, Deserialize)]
struct Repaired {
    check: String,
    /// Why it failed. `None` when it worked.
    error: Option<String>,
}

/// Apply `repairs` here as admin, or on Windows through this program run again as admin, and
/// return the checks that were repaired.
async fn repair(
    ui: &Ui,
    client: &Client,
    admin: bool,
    repairs: &[(String, Repair)],
) -> Result<Vec<String>> {
    let repaired = if admin {
        apply(ui, client, repairs).await
    } else {
        let mut args =
            vec!["--json".to_owned(), "doctor".into(), "--fix".into()];
        // `--only` names what was picked: the admin run applies those and asks nothing.
        for (name, _) in repairs {
            args.extend(["--only".to_owned(), name.clone()]);
        }
        let (_, printed) = install::run_as_admin(ui, &args)?;
        let repaired: Vec<Repaired> = match serde_json::from_str(&printed) {
            Ok(repaired) => repaired,
            // An error, in the shape `--json` gives every error.
            Err(_) => {
                let error: serde_json::Value =
                    serde_json::from_str(&printed).unwrap_or_default();
                color_eyre::eyre::bail!(
                    "{}",
                    error["description"].as_str().unwrap_or(
                        "the fixes ran as admin and did not say how they went"
                    )
                );
            }
        };
        for Repaired { check, error } in &repaired {
            match error {
                None => ui.say(Mark::Done, format!("Fixed {check}")),
                Some(error) => ui.say(
                    Mark::Problem,
                    format!("Could not fix {check}: {error}"),
                ),
            }
        }
        repaired
    };
    Ok(repaired
        .into_iter()
        .filter(|repaired| repaired.error.is_none())
        .map(|repaired| repaired.check)
        .collect())
}

/// `core-cli doctor fix --only <check>`, as admin: apply those repairs and answer how each went.
async fn repair_only(
    ui: &Ui,
    client: &Client,
    only: &[String],
) -> Result<Done> {
    let found = examine(ui, client, true).await;
    let chosen: Vec<(String, Repair)> = repairs(&found.checks)
        .into_iter()
        .filter(|(name, _)| only.contains(name))
        .collect();
    let repaired = apply(ui, client, &chosen).await;
    let failed = repaired.iter().any(|repaired| repaired.error.is_some());
    ui.close();
    Ok(if failed {
        Done::failed(&repaired)
    } else {
        Done::ok(&repaired)
    })
}

/// The counts, and the report's last line.
struct Tally {
    problems: usize,
    warnings: usize,
    ok: usize,
    skipped: usize,
    line: String,
    /// `--fix` without an admin repaired nothing, and that is why the run failed.
    needs_admin: bool,
}

fn tally(checks: &[Check], fix: bool, admin: bool) -> Tally {
    let count = |state| {
        checks
            .iter()
            .filter(|check| check.check.state == state)
            .count()
    };
    let (problems, warnings, ok, skipped) = (
        count(CheckState::Fail),
        count(CheckState::Warn),
        count(CheckState::Ok),
        count(CheckState::Skip),
    );
    // Worst first, the order the report itself goes in.
    let mut totals = Vec::new();
    if problems > 0 {
        totals.push(plural(problems, "problem"));
    }
    if warnings > 0 {
        totals.push(plural(warnings, "warning"));
    }
    totals.push(format!("{ok} ok"));
    if skipped > 0 {
        totals.push(format!("{skipped} skipped"));
    }
    let totals = ui::sentence(&totals.join(", "));
    let left: Vec<String> =
        repairs(checks).into_iter().map(|(name, _)| name).collect();
    let left = left.join(" and ");
    let needs_admin = fix && !admin && !left.is_empty();
    // On Windows `--fix` asks for admin rights by itself.
    let fixes_here = admin || cfg!(windows);
    // A check skipped for want of rights carries how to have it made.
    let unchecked = checks.iter().find_map(|check| {
        (check.check.state == CheckState::Skip)
            .then(|| check.check.fix.first())
            .flatten()
    });
    // A skip is expected where something is switched off: forwarding, or the backend. One on
    // this computer, or one Core never answered, is no clean bill.
    let all_checked = checks.iter().all(|check| {
        check.check.state != CheckState::Skip
            || (!check.unanswered && check.group != Group::Computer)
    });
    let line = if needs_admin {
        // How is under the problem itself, where the fix always is.
        format!(
            "{totals}. Nothing was fixed: fixing the {left} needs an admin."
        )
    } else if !left.is_empty() {
        format!(
            "{totals}. {} the {left} with: core-cli doctor fix",
            if fixes_here {
                "Fix"
            } else {
                "As an admin, fix"
            }
        )
    } else if let Some(step) = unchecked {
        format!("{totals}. {step}")
    } else if problems + warnings == 0 && all_checked {
        format!("{totals}. Everything works.")
    } else {
        format!("{totals}.")
    };
    Tally {
        problems,
        warnings,
        ok,
        skipped,
        line,
        needs_admin,
    }
}

fn plural(count: usize, word: &str) -> String {
    format!("{count} {word}{}", if count == 1 { "" } else { "s" })
}

/// What the checks found, and the facts a full report adds.
struct Found {
    checks: Vec<Check>,
    /// Core's port.
    port: u16,
    /// Whether Core runs from its service. `None` when it did not answer.
    installed: Option<bool>,
}

/// Run every check, showing a bar in a terminal while they run.
async fn examine(ui: &Ui, client: &Client, admin: bool) -> Found {
    let progress =
        ui.progress(CORE_CHECKS.len() as u64 + 3, "Checking the service");
    let service = service::state();
    progress.step();
    progress.message("Asking Amberite Core, the router and the backend");
    let core = async {
        let doctor = client.call(GetDoctor {}).await?;
        // What the last check found: doctor does not wait on the release server. Not knowing
        // it leaves out the version alone.
        let update = client.call(GetUpdate {}).await.ok();
        color_eyre::eyre::Ok((doctor, update))
    }
    .await;
    for _ in CORE_CHECKS {
        progress.step();
    }
    progress.message("Checking the firewall and the disk");
    let port = core
        .as_ref()
        .map(|(doctor, _)| doctor.port)
        .ok()
        .or_else(|| Config::load().ok().map(|config| config.port))
        .unwrap_or(DEFAULT_PORT);
    let rules = firewall::check(port);
    progress.step();
    // The data folder's disk, or the one it will be made on where Core was never set up.
    let folder = config::data_dir();
    let disk = crate::api::doctor::disk_check(
        folder
            .ancestors()
            .find(|folder| folder.exists())
            .unwrap_or(&folder),
    );
    progress.step();
    let core = core.map_err(|error| {
        if error.is::<Unreachable>() {
            Silent::Down
        // Only on Linux and macOS does Core take a connection to refuse it; on Windows the
        // pipe itself keeps other users out, and a closed connection is a Core that died.
        } else if cfg!(unix) && error.is::<super::client::Closed>() {
            if admin { Silent::Root } else { Silent::Foreign }
        } else {
            Silent::Other(format!("{error:#}"))
        }
    });
    progress.clear();
    let installed = core.as_ref().ok().map(|(doctor, _)| doctor.installed);
    Found {
        checks: checks(
            service,
            core,
            rules,
            disk,
            port,
            admin,
            crate::daemon::dev::active(),
            sandbox::needs_permission(&Paths::new(&folder)),
        ),
        port,
        installed,
    }
}

/// Every check in the order it is shown, from what was found.
fn checks(
    service: service::State,
    core: Result<(Doctor, Option<UpdateStatus>), Silent>,
    rules: firewall::Rules,
    disk: DoctorCheck,
    port: u16,
    admin: bool,
    // In the dev shell, where the dev runner stands in for the service: see `daemon::dev`.
    dev: bool,
    // The system wants an admin to let our sandbox work, and no one has: see `daemon::sandbox`.
    sandbox_forbidden: bool,
) -> Vec<Check> {
    // Named for what it does, so `fix: Open it with` reads as one thing in plain output.
    let fix_with = |verb: &str| {
        if admin {
            format!("{verb} it with: core-cli doctor fix")
        } else {
            admin_step(&format!("{verb} it with"), "core-cli doctor fix")
        }
    };
    let wrap = |check: DoctorCheck, repair: Option<Repair>| Check {
        group: Group::of(&check.name),
        check,
        fixable: repair.is_some(),
        repair,
        unanswered: false,
    };
    let own = |name: &str,
               state,
               summary: String,
               fix: Vec<String>,
               repair: Option<Repair>| {
        wrap(
            DoctorCheck {
                name: name.into(),
                state,
                summary,
                details: Vec::new(),
                fix,
            },
            repair,
        )
    };
    let set_up = admin_step("Set it up with", "core-cli setup");
    let service_check = match (&core, service) {
        (Ok(_), _) if dev => own(
            "service",
            CheckState::Ok,
            "runs in the dev stack".into(),
            vec![],
            None,
        ),
        (Err(Silent::Other(why)), _) if dev => own(
            "service",
            CheckState::Fail,
            format!("Amberite Core answered with an error: {why}"),
            vec!["See why with: devlog".into()],
            None,
        ),
        (Err(_), _) if dev => {
            let stuck = super::client::why_unreachable();
            own(
                "service",
                CheckState::Fail,
                stuck.what.trim_end_matches('.').into(),
                vec![stuck.next],
                None,
            )
        }
        (Ok((doctor, _)), service::State::Running) if doctor.installed => own(
            "service",
            CheckState::Ok,
            "running, and starts with this computer".into(),
            vec![],
            None,
        ),
        (Ok((doctor, _)), _) if doctor.installed => own(
            "service",
            CheckState::Warn,
            "Amberite Core runs, but not from its service, so it will not start with this computer".into(),
            vec![as_admin(
                "Stop the Amberite Core that runs by hand, then start its service with",
                if cfg!(windows) {
                    "sc start amberite-core"
                } else if cfg!(target_os = "macos") {
                    "launchctl kickstart system/dev.amberite.core"
                } else {
                    "systemctl start amberite-core"
                },
            )],
            None,
        ),
        (Ok(_), _) => own(
            "service",
            CheckState::Warn,
            "Amberite Core runs by hand, not as a service, so it stops when its terminal closes".into(),
            vec![set_up.clone()],
            None,
        ),
        (Err(_), service::State::NotRegistered) => own(
            "service",
            CheckState::Fail,
            "Amberite Core is not set up on this computer yet".into(),
            vec![set_up.clone()],
            None,
        ),
        (Err(_), service::State::Stopped) => own(
            "service",
            CheckState::Fail,
            "Amberite Core's service is stopped".into(),
            vec![fix_with("Start")],
            Some(Repair::StartService),
        ),
        // Root cannot ask Core, but the service manager says it runs.
        (Err(Silent::Root), service::State::Running) => own(
            "service",
            CheckState::Ok,
            "the service is running. Amberite Core does not answer root".into(),
            vec![],
            None,
        ),
        (Err(Silent::Other(why)), service::State::Running) => own(
            "service",
            CheckState::Fail,
            format!("Amberite Core answered with an error: {why}"),
            vec!["See why with: core-cli logs".into()],
            None,
        ),
        (Err(_), service::State::Running) => own(
            "service",
            CheckState::Fail,
            "the service runs, but Amberite Core does not answer this user".into(),
            vec![
                "Use the user account that set Amberite Core up.".into(),
                as_admin("Read Amberite Core's log with", "core-cli logs"),
            ],
            None,
        ),
    };
    let ports = format!(
        "TCP {port}, UDP {port} and the server ports {}-{}",
        firewall::SERVER_PORTS.start(),
        firewall::SERVER_PORTS.end()
    );
    // Setup is what opens the firewall: where it never ran, that is the one thing to fix.
    let never_set_up = match &core {
        Ok((doctor, _)) => !doctor.installed,
        Err(_) => service == service::State::NotRegistered || dev,
    };
    let mut firewall_check = match rules {
        _ if never_set_up => own(
            "firewall",
            CheckState::Skip,
            if dev {
                "a dev Core leaves it as it is"
            } else {
                "setting Amberite Core up opens it"
            }
            .into(),
            vec![],
            None,
        ),
        firewall::Rules::Open => own(
            "firewall",
            CheckState::Ok,
            "lets Amberite Core and its servers in".into(),
            vec![],
            None,
        ),
        firewall::Rules::Missing { found } => own(
            "firewall",
            CheckState::Fail,
            found,
            vec![fix_with("Open")],
            Some(Repair::OpenFirewall(port)),
        ),
        // Not a problem, and not a clean bill either: its fix is how to have it checked.
        firewall::Rules::Unknown { why } => own(
            "firewall",
            CheckState::Skip,
            why,
            // More rights can read it; an admin who could not has nothing further to try.
            if admin {
                vec![]
            } else {
                vec![as_admin("Check the firewall with", "core-cli doctor")]
            },
            None,
        ),
    };
    firewall_check.check.details = vec![CheckDetail {
        label: "Amberite Core needs".into(),
        value: ports,
    }];
    let mut checks = vec![service_check, firewall_check, wrap(disk, None)];
    match core {
        Ok((doctor, update)) => {
            checks.extend(
                doctor.checks.into_iter().map(|check| wrap(check, None)),
            );
            checks.extend(update.map(|update| wrap(version(&update), None)));
        }
        Err(silent) => {
            // Root is whom the firewall is read as, and whom Core does not answer: the rest
            // is one more run away.
            let fix = match silent {
                Silent::Root => {
                    vec![
                        "Check the rest, without sudo, with: core-cli doctor"
                            .to_owned(),
                    ]
                }
                Silent::Down | Silent::Foreign | Silent::Other(_) => vec![],
            };
            checks.extend(CORE_CHECKS.iter().map(|name| Check {
                unanswered: true,
                ..own(name, CheckState::Skip, silent.why(), fix.clone(), None)
            }));
        }
    }
    // Core, which tries it, is right when it says that it works. It does not answer root, who can
    // repair it.
    let sandbox = checks.iter_mut().find(|check| {
        check.check.name == "sandbox" && check.check.state != CheckState::Ok
    });
    if let Some(sandbox) = sandbox
        && sandbox_forbidden
    {
        if !never_set_up {
            *sandbox = own(
                "sandbox",
                CheckState::Warn,
                sandbox::FORBIDDEN.into(),
                vec![fix_with("Allow")],
                Some(Repair::AllowSandbox),
            );
            sandbox.check.details = vec![CheckDetail {
                label: "A sandbox".into(),
                value: sandbox::MEANING.into(),
            }];
        } else if sandbox.check.state == CheckState::Warn {
            // Setup is what allows it.
            sandbox.check.fix = vec![set_up];
        }
    }
    // Stable, so a group keeps the order its checks came in.
    checks.sort_by_key(|check| {
        Group::ALL.iter().position(|group| *group == check.group)
    });
    checks
}

/// The running version, and a newer release when the last check found one: a warning only
/// when it does not install by itself. A release that is not there, or a check that failed, is
/// not this Core's problem.
fn version(update: &UpdateStatus) -> DoctorCheck {
    let UpdateStatus { version, .. } = update;
    let (state, summary, fix) = match &update.latest {
        Some(latest) if update.update_available && update.auto_update => (
            CheckState::Ok,
            format!("{latest} is available, it installs by itself"),
            vec![],
        ),
        Some(latest) if update.update_available => (
            CheckState::Warn,
            format!("{latest} is available (current {version})"),
            vec!["Install it with: core-cli update".to_owned()],
        ),
        Some(_) => (CheckState::Ok, format!("{version}, up to date"), vec![]),
        None => (CheckState::Ok, version.clone(), vec![]),
    };
    DoctorCheck {
        name: "version".into(),
        state,
        summary,
        details: update
            .check_error
            .iter()
            .map(|error| CheckDetail {
                label: "Last update check".into(),
                value: error.clone(),
            })
            .collect(),
        fix,
    }
}

/// The repairs the checks call for, each with the check it fixes.
fn repairs(checks: &[Check]) -> Vec<(String, Repair)> {
    checks
        .iter()
        .filter_map(|check| Some((check.check.name.clone(), check.repair?)))
        .collect()
}

/// Apply `repairs`, saying how each went.
async fn apply(
    ui: &Ui,
    client: &Client,
    repairs: &[(String, Repair)],
) -> Vec<Repaired> {
    let mut repaired = Vec::new();
    for (name, repair) in repairs {
        let spinner = ui.spinner(repair.label());
        let result = match *repair {
            Repair::StartService => match service::start() {
                Ok(()) => started(client).await,
                Err(error) => Err(format!("{error:#}")),
            },
            Repair::OpenFirewall(port) => firewall::open(port)
                .map(|_| ())
                .map_err(|error| format!("{error:#}")),
            Repair::AllowSandbox => {
                install::refuse_data_dir_override("doctor fix")
                    .and_then(|()| {
                        sandbox::allow(&Paths::new(config::data_dir()))
                    })
                    .map(|_| ())
                    .map_err(|error| format!("{error:#}"))
            }
        };
        match &result {
            Ok(()) => spinner.done(format!("Fixed {name}")),
            Err(error) => {
                spinner.failed(format!("Could not fix {name}: {error}"));
            }
        }
        repaired.push(Repaired {
            check: name.clone(),
            error: result.err(),
        });
    }
    repaired
}

/// Wait for a Core that was just started to answer. On Linux and macOS this runs as root,
/// whom Core hears and then refuses: that too says it is up and listening.
async fn started(client: &Client) -> Result<(), String> {
    for _ in 0..30 {
        match client.call(CheckHealth {}).await {
            Ok(_) => return Ok(()),
            Err(error) if cfg!(unix) && error.is::<super::client::Closed>() => {
                return Ok(());
            }
            Err(_) => tokio::time::sleep(Duration::from_secs(1)).await,
        }
    }
    Err(
        "the service started, but Amberite Core does not answer yet. See why with: core-cli logs"
            .into(),
    )
}

/// The summary for a terminal: what is wrong first, then the rest under their groups.
fn show(ui: &Ui, checks: &[Check]) {
    if !ui.terminal() {
        ui.say(Mark::Done, plain(checks));
        return;
    }
    let problems = problems(checks, true);
    if !problems.is_empty() {
        let failed = checks
            .iter()
            .any(|check| check.check.state == CheckState::Fail);
        ui.say(if failed { Mark::Problem } else { Mark::Warning }, problems);
    }
    for group in Group::ALL {
        let rows = rows(checks, group, true);
        if !rows.is_empty() {
            ui.say(Mark::Done, format!("{}\n{rows}", group.title()));
        }
    }
    if let Some(unanswered) = unanswered(checks) {
        ui.say(Mark::Info, ui::dim(unanswered));
    }
}

/// The checks a Core that did not answer left out, and why, in one line for all of them.
fn unanswered(checks: &[Check]) -> Option<String> {
    let unanswered = || checks.iter().filter(|check| check.unanswered);
    let why = &unanswered().next()?.check.summary;
    let names: Vec<&str> = unanswered()
        .map(|check| check.check.name.as_str())
        .collect();
    Some(format!("Skipped: {}. {why}.", names.join(", ")))
}

/// The summary as plain lines, each check once: what is wrong, then the rest by group.
fn plain(checks: &[Check]) -> String {
    let mut blocks = Vec::new();
    let problems = problems(checks, false);
    if !problems.is_empty() {
        blocks.push(problems);
    }
    for group in Group::ALL {
        let rows = rows(checks, group, false);
        if !rows.is_empty() {
            blocks.push(format!("{}:\n{rows}", group.title()));
        }
    }
    blocks.extend(unanswered(checks));
    blocks.join("\n")
}

fn wrong(check: &Check) -> bool {
    matches!(check.check.state, CheckState::Fail | CheckState::Warn)
}

/// What is wrong, worst first, each with the facts behind it and its fix. Empty when nothing
/// is.
fn problems(checks: &[Check], drawn: bool) -> String {
    let of = |state| {
        checks
            .iter()
            .filter(move |check| check.check.state == state)
    };
    let found: Vec<&Check> =
        of(CheckState::Fail).chain(of(CheckState::Warn)).collect();
    if found.is_empty() {
        return String::new();
    }
    let failed = of(CheckState::Fail).count();
    let heading = match (failed, found.len() - failed) {
        (0, warnings) => plural(warnings, "warning"),
        (failed, 0) => plural(failed, "problem"),
        (failed, warnings) => format!(
            "{} and {}",
            plural(failed, "problem"),
            plural(warnings, "warning")
        ),
    };
    let heading = if drawn {
        ui::bold(heading)
    } else {
        format!("{heading}:")
    };
    let each: Vec<String> = found
        .into_iter()
        .map(|check| {
            let mut lines = vec![row(&check.check, drawn)];
            lines.extend(facts(&check.check, drawn));
            let arrow = if drawn {
                ui::glyph("→", "->")
            } else {
                "fix:".to_owned()
            };
            lines.extend(
                check
                    .check
                    .fix
                    .iter()
                    .map(|step| format!("    {arrow} {step}")),
            );
            lines.join("\n")
        })
        .collect();
    // In a terminal each one stands apart; plain lines stay one to a line.
    let gap = if drawn { "\n\n" } else { "\n" };
    format!("{heading}\n{}", each.join(gap))
}

/// The rows of one group, but for the checks the problems already listed.
fn rows(checks: &[Check], group: Group, drawn: bool) -> String {
    checks
        .iter()
        .filter(|check| {
            check.group == group && !check.unanswered && !wrong(check)
        })
        .map(|check| row(&check.check, drawn))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The facts behind a check, one to a line.
fn facts(check: &DoctorCheck, drawn: bool) -> Vec<String> {
    let width = check
        .details
        .iter()
        .map(|detail| detail.label.chars().count())
        .max()
        .unwrap_or(0);
    check
        .details
        .iter()
        .map(|CheckDetail { label, value }| {
            let line = format!("    {label:<width$}  {value}");
            if drawn { ui::dim(line) } else { line }
        })
        .collect()
}

/// `✔ service   running`, or `ok   service: running` as plain text.
fn row(check: &DoctorCheck, drawn: bool) -> String {
    let DoctorCheck { name, summary, .. } = check;
    if drawn {
        let mark = match check.state {
            CheckState::Ok => ui::green(ui::glyph("✔", "ok")),
            CheckState::Warn => ui::yellow(ui::glyph("⚠", "!")),
            CheckState::Fail => ui::red(ui::glyph("✖", "x")),
            CheckState::Skip => ui::dim(ui::glyph("–", "-")),
        };
        let summary = match check.state {
            CheckState::Skip => ui::dim(format!("skipped: {summary}")),
            _ => summary.clone(),
        };
        format!("{mark} {name:<9} {summary}")
    } else {
        let mark = match check.state {
            CheckState::Ok => "ok",
            CheckState::Warn => "warn",
            CheckState::Fail => "fail",
            CheckState::Skip => "skip",
        };
        format!("{mark:<4} {name}: {summary}")
    }
}

/// Log lines a full report ends with: the last warnings and errors.
const REPORT_LOG_LINES: usize = 20;

/// `core-cli doctor --verbose`: this computer, this Core, every check with its facts and fix, and
/// the log's last warnings and errors, as plain text to paste where someone helps.
async fn full_report(client: &Client, found: &Found, summary: &str) -> String {
    let health = client.call(CheckHealth {}).await.ok();
    let update = client.call(GetUpdate {}).await.ok();
    let pairing = client.call(GetPairing {}).await.ok();
    let config = Config::load().ok();

    let os = format!(
        "{} (kernel {}), {}",
        sysinfo::System::long_os_version()
            .unwrap_or_else(|| std::env::consts::OS.into()),
        sysinfo::System::kernel_version().unwrap_or_else(|| "unknown".into()),
        std::env::consts::ARCH
    );
    let core = match (&health, &update) {
        (Some(health), Some(update)) => format!(
            "v{} · {} · auto updates {}",
            health.version,
            super::update::channel(update),
            super::on_off(update.auto_update)
        ),
        (Some(health), None) => format!("v{}", health.version),
        _ => "not answering".into(),
    };
    let dev = crate::daemon::dev::active();
    let runs = match (found.installed, service::state()) {
        (Some(_), _) if dev => "in the dev stack",
        (None, _) if dev => "not answering in the dev stack",
        (Some(true), service::State::Running) => "as a service",
        (Some(true), _) => "by hand, though its service is set up",
        (Some(false), _) => "by hand, not set up",
        (None, service::State::NotRegistered) => "not set up",
        (None, service::State::Stopped) => {
            "not running, its service is stopped"
        }
        (None, service::State::Running) => {
            "service running, not answering this user"
        }
    };
    let bind = config
        .as_ref()
        .map_or_else(|| "0.0.0.0".to_owned(), |config| config.bind.to_string());
    let account = match &pairing {
        Some(pairing) if pairing.paired => pairing
            .owner
            .as_deref()
            .map_or_else(|| "paired".to_owned(), super::safe),
        Some(_) => "not paired".into(),
        None => "unknown".into(),
    };
    let system = [
        ("OS", os),
        ("Amberite Core", core),
        ("core-cli", format!("v{}", crate::update::current())),
        ("Runs", runs.to_owned()),
        (
            "Data folder",
            config::data_dir()
                .components()
                .collect::<std::path::PathBuf>()
                .display()
                .to_string(),
        ),
        ("Listens on", format!("{bind}:{} (TCP and UDP)", found.port)),
        (
            "Server ports",
            format!(
                "{}-{}",
                firewall::SERVER_PORTS.start(),
                firewall::SERVER_PORTS.end()
            ),
        ),
        ("Account", account),
    ];
    let width = system
        .iter()
        .map(|(label, _)| label.len())
        .max()
        .unwrap_or(0);
    let mut lines = vec![
        "Amberite Core doctor report".to_owned(),
        chrono::Utc::now().format("%Y-%m-%d %H:%M UTC").to_string(),
        String::new(),
        "System".to_owned(),
    ];
    lines.extend(
        system
            .iter()
            .map(|(label, value)| format!("  {label:<width$}  {value}")),
    );
    lines.extend([String::new(), format!("Checks: {summary}")]);
    for check in &found.checks {
        lines.push(format!("  {}", row(&check.check, false)));
        lines.extend(
            facts(&check.check, false)
                .into_iter()
                .map(|fact| format!("  {fact}")),
        );
        lines.extend(
            check
                .check
                .fix
                .iter()
                .map(|step| format!("      fix: {step}")),
        );
    }
    lines.extend([String::new(), "Recent warnings and errors".to_owned()]);
    let log = trouble(client).await;
    if log.is_empty() {
        lines.push("  none".into());
    }
    lines.extend(log.iter().map(|line| format!("  {}", super::safe(line))));
    lines.join("\n")
}

/// The last warnings and errors in Core's log: from Core, or from the file when it does not
/// answer.
async fn trouble(client: &Client) -> Vec<String> {
    let query = GetLogs {
        lines: Some(1000),
        from: None,
        to: None,
    };
    let lines = match client.call(query).await {
        Ok(logs) => logs.lines,
        Err(_) => {
            crate::api::logs::tail(Paths::new(config::data_dir()).logs(), 1000)
        }
    };
    let mut wrong: Vec<String> = lines
        .into_iter()
        .filter(|line| matches!(status::level(line), Some("WARN" | "ERROR")))
        .collect();
    let first = wrong.len().saturating_sub(REPORT_LOG_LINES);
    wrong.drain(..first);
    wrong
}

#[cfg(test)]
mod tests {
    use super::*;

    fn core(checks: Vec<DoctorCheck>) -> (Doctor, Option<UpdateStatus>) {
        let doctor = Doctor {
            port: 16662,
            installed: true,
            checks,
        };
        (doctor, Some(update(None)))
    }

    /// The running 0.1.0, and `latest` as the last check found it.
    fn update(latest: Option<&str>) -> UpdateStatus {
        UpdateStatus {
            version: "0.1.0".into(),
            target: None,
            channel: crate::update::release::Channel::Stable.into(),
            auto_update: true,
            latest: latest.map(Into::into),
            update_available: latest.is_some_and(|latest| latest != "0.1.0"),
            checked_at: None,
            check_error: None,
            previous: None,
            failed: None,
            failed_reason: None,
        }
    }

    fn check(name: &str, state: CheckState, summary: &str) -> DoctorCheck {
        DoctorCheck {
            name: name.into(),
            state,
            summary: summary.into(),
            details: vec![],
            fix: vec![],
        }
    }

    fn disk() -> DoctorCheck {
        check("disk", CheckState::Ok, "plenty")
    }

    /// The case doctor exists for: a Core set up before Connect has no UDP rule.
    #[test]
    fn a_missing_firewall_rule_is_a_problem_that_fix_repairs() {
        let checks = checks(
            service::State::Running,
            Ok(core(vec![check("pairing", CheckState::Ok, "paired")])),
            firewall::Rules::Missing {
                found: "the rule allows TCP but not UDP 16662".into(),
            },
            disk(),
            16662,
            true,
            false,
            false,
        );
        assert_eq!(
            repairs(&checks),
            [("firewall".to_owned(), Repair::OpenFirewall(16662))]
        );
        // Every check is there once: what is wrong first, then the rest.
        assert_eq!(
            plain(&checks),
            "1 problem:\n\
             fail firewall: the rule allows TCP but not UDP 16662\n    \
             Amberite Core needs  TCP 16662, UDP 16662 and the server ports 25565-25664\n    \
             fix: Open it with: core-cli doctor fix\n\
             This computer:\n\
             ok   service: running, and starts with this computer\n\
             ok   disk: plenty\n\
             ok   version: 0.1.0\n\
             Amberite:\n\
             ok   pairing: paired"
        );
    }

    /// A newer release that waits for someone is a warning with its fix, said once, above the
    /// groups. One that installs by itself is fine.
    #[test]
    fn an_available_update_is_a_warning_shown_once() {
        let with = |auto_update| {
            let (doctor, _) = core(vec![]);
            let update = UpdateStatus {
                auto_update,
                ..update(Some("0.2.0"))
            };
            checks(
                service::State::Running,
                Ok((doctor, Some(update))),
                firewall::Rules::Open,
                disk(),
                16662,
                true,
                false,
                false,
            )
        };
        let automatic = plain(&with(true));
        assert!(
            automatic.contains(
                "ok   version: 0.2.0 is available, it installs by itself"
            ),
            "{automatic}"
        );
        let checks = with(false);
        let report = plain(&checks);
        assert!(
            report.starts_with(
                "1 warning:\n\
                 warn version: 0.2.0 is available (current 0.1.0)\n    \
                 fix: Install it with: core-cli update\n"
            ),
            "{report}"
        );
        assert_eq!(report.matches("version").count(), 1, "{report}");
        assert_eq!(tally(&checks, false, true).problems, 0);
    }

    #[test]
    fn a_stopped_core_is_one_problem_and_what_it_left_out_is_said_once() {
        let checks = checks(
            service::State::Stopped,
            Err(Silent::Down),
            firewall::Rules::Open,
            disk(),
            16662,
            false,
            false,
            false,
        );
        assert_eq!(
            repairs(&checks),
            [("service".to_owned(), Repair::StartService)]
        );
        let skipped = checks
            .iter()
            .filter(|check| check.check.state == CheckState::Skip)
            .count();
        assert_eq!(skipped, CORE_CHECKS.len());
        assert!(plain(&checks).ends_with(
            "ok   disk: plenty\n\
             Skipped: java, sandbox, version, pairing, backend, router, ports. They need Amberite Core running."
        ));
    }

    /// `sudo core-cli doctor` is how the firewall is read on Linux, and Core does not answer
    /// root: that is not the service failing.
    #[test]
    fn under_sudo_a_running_service_is_fine_and_the_firewall_is_what_gets_checked()
     {
        let checks = checks(
            service::State::Running,
            Err(Silent::Root),
            firewall::Rules::Missing {
                found: "ufw allows TCP but not UDP 16662".into(),
            },
            disk(),
            16662,
            true,
            false,
            false,
        );
        assert_eq!(checks[0].check.state, CheckState::Ok);
        assert_eq!(
            repairs(&checks),
            [("firewall".to_owned(), Repair::OpenFirewall(16662))]
        );
        assert!(
            plain(&checks).ends_with(
                "Amberite Core answers only the user who set it up."
            )
        );
    }

    /// Core says that it does not work, and root, whom Core does not answer, can repair it. When
    /// Core says that it works, it does.
    #[test]
    fn a_sandbox_the_system_forbids_is_one_warning_that_fix_repairs() {
        let said = |state| Ok(core(vec![check("sandbox", state, "said")]));
        let repair = [("sandbox".to_owned(), Repair::AllowSandbox)];
        for (core, expected) in [
            (said(CheckState::Warn), repair.as_slice()),
            (Err(Silent::Root), repair.as_slice()),
            (said(CheckState::Ok), [].as_slice()),
        ] {
            let checks = checks(
                service::State::Running,
                core,
                firewall::Rules::Open,
                disk(),
                16662,
                true,
                false,
                true,
            );
            assert_eq!(repairs(&checks), expected);
            assert_eq!(plain(&checks).matches("sandbox:").count(), 1);
            let skipped = unanswered(&checks).unwrap_or_default();
            assert!(!skipped.contains("sandbox"), "{skipped}");
        }
    }

    /// Another user than the one who set Core up is told so, not that Core has an error.
    #[test]
    fn a_user_core_does_not_answer_is_told_to_use_the_one_it_does() {
        let checks = checks(
            service::State::Running,
            Err(Silent::Foreign),
            firewall::Rules::Open,
            disk(),
            16662,
            false,
            false,
            false,
        );
        assert_eq!(checks[0].check.state, CheckState::Fail);
        assert_eq!(
            checks[0].check.fix[0],
            "Use the user account that set Amberite Core up."
        );
    }

    #[test]
    fn the_last_line_never_calls_unchecked_things_fine() {
        let healthy = |core, rules| {
            checks(
                service::State::Running,
                core,
                rules,
                disk(),
                16662,
                false,
                false,
                false,
            )
        };
        let line = |checks: &[Check], fix| tally(checks, fix, false).line;
        // Everything answered, and what is switched off is expected to be skipped.
        let all = healthy(
            Ok(core(vec![
                check("pairing", CheckState::Ok, "paired"),
                check("router", CheckState::Skip, "forwarding is off"),
            ])),
            firewall::Rules::Open,
        );
        assert_eq!(line(&all, false), "5 ok, 1 skipped. Everything works.");
        // Under sudo Core answers nothing: the rest is one more run away.
        let root = healthy(Err(Silent::Root), firewall::Rules::Open);
        assert_eq!(
            line(&root, false),
            "3 ok, 7 skipped. Check the rest, without sudo, with: core-cli doctor"
        );
        // A firewall nobody could read is not fine either.
        let unread = healthy(
            Ok(core(vec![])),
            firewall::Rules::Unknown {
                why: "only root can read the firewall".into(),
            },
        );
        assert!(
            line(&unread, false)
                .to_lowercase()
                .contains("check the firewall with"),
            "{}",
            line(&unread, false)
        );
        // What `--fix` can repair is named, and without an admin it says why it did not.
        let broken = healthy(
            Ok(core(vec![])),
            firewall::Rules::Missing {
                found: "no UDP rule".into(),
            },
        );
        assert!(
            line(&broken, false)
                .to_lowercase()
                .ends_with("fix the firewall with: core-cli doctor fix")
        );
        let refused = tally(&broken, true, false);
        assert!(refused.needs_admin);
        assert!(refused.line.ends_with("needs an admin."));
    }

    #[test]
    fn a_core_run_by_hand_is_a_warning_with_no_repair() {
        let (mut doctor, update) = core(vec![]);
        doctor.installed = false;
        let checks = checks(
            service::State::NotRegistered,
            Ok((doctor, update)),
            // Whatever the firewall says: setup, which opens it, never ran.
            firewall::Rules::Missing {
                found: "no rule".into(),
            },
            disk(),
            16662,
            true,
            false,
            false,
        );
        assert_eq!(checks[0].check.state, CheckState::Warn);
        assert_eq!(checks[1].check.state, CheckState::Skip);
        assert!(repairs(&checks).is_empty());
    }
}
