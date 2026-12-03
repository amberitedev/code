//! `copal network`: how players, friends and the App reach this computer, one route a line,
//! each with one state, and the first thing blocked with its fix. `copal network fix` repairs
//! what can be repaired here: the firewall. The router Core asks by itself, every few minutes.

use color_eyre::eyre::Result;
use contracts::{
    Empty,
    core::{
        CheckState, DoctorCheck, GetDoctor, GetMachine, Reach,
        ReachabilityReport,
    },
};
use serde::Serialize;

use super::{
    Client, Done,
    call::call,
    doctor, draw, servers,
    ui::{self, Mark, Ui},
};
use crate::network::firewall;

/// One way in.
#[derive(Debug, Serialize)]
struct Route {
    /// Where it comes from: the internet, your network or Amberite.
    from: &'static str,
    /// What it passes on the way: the router.
    via: Option<String>,
    /// What it reaches on this computer.
    to: String,
    state: State,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum State {
    Open,
    /// Forwarded, but nothing from outside has come in to prove it.
    Unverified,
    Closed,
    /// Core does not know, or does not use this route.
    Unknown,
}

impl State {
    fn of(reach: Reach) -> Self {
        match reach {
            Reach::Reachable => Self::Open,
            Reach::Unverified => Self::Unverified,
            Reach::Unreachable => Self::Closed,
        }
    }

    fn drawn(self, open: &str) -> String {
        match self {
            Self::Open => format!(
                "{} {}",
                draw::ink(ui::glyph("✔", "ok"), draw::OK),
                draw::ink(open, draw::VALUE)
            ),
            Self::Unverified => format!(
                "{} {}",
                draw::ink(ui::glyph("◒", "?"), draw::WARN),
                draw::ink("not proven yet", draw::WARN)
            ),
            Self::Closed => format!(
                "{} {}",
                draw::ink(ui::glyph("✖", "x"), draw::BAD),
                draw::ink("blocked", draw::BAD)
            ),
            Self::Unknown => format!(
                "{} {}",
                draw::ink(ui::glyph("·", "-"), draw::HINT),
                draw::ink("not checked", draw::HINT)
            ),
        }
    }

    fn word(self, open: &str) -> &str {
        match self {
            Self::Open => open,
            Self::Unverified => "not proven yet",
            Self::Closed => "blocked",
            Self::Unknown => "not checked",
        }
    }
}

/// The first thing blocked, and what to do.
#[derive(Debug, Serialize)]
struct Problem {
    what: String,
    /// What still works despite it.
    still: Option<String>,
    fix: Vec<String>,
    /// `copal network fix` repairs it.
    fixable: bool,
}

#[derive(Serialize)]
struct Network {
    /// This computer's address on its network.
    address: Option<String>,
    /// The router's address on the internet.
    internet_address: Option<String>,
    routes: Vec<Route>,
    problem: Option<Problem>,
}

/// `copal network`.
pub async fn run(ui: &Ui, client: &Client) -> Result<Done> {
    ui.begin();
    let spinner = ui.spinner("Asking the router and Amberite");
    let found = async {
        let doctor = call::<GetDoctor>(client, &(), &(), Empty).await?;
        let machine = call::<GetMachine>(client, &(), &(), Empty).await?;
        let servers = servers::all(client).await?;
        color_eyre::eyre::Ok((doctor, machine, servers))
    }
    .await;
    spinner.clear();
    let (doctor, machine, servers) = found?;
    let check =
        |name: &str| doctor.checks.iter().find(|check| check.name == name);
    let detail = |check: Option<&DoctorCheck>, label: &str| {
        check?
            .details
            .iter()
            .find(|detail| detail.label == label)
            .map(|detail| detail.value.clone())
    };
    let router = check("router");
    let internet_address =
        detail(router, "Internet address").filter(|ip| ip != "not given");
    let address =
        crate::network::public_ip::local_ipv4().map(|ip| ip.to_string());
    let via = Some(match &internet_address {
        Some(ip) => format!("Router {ip}"),
        None => "Router".to_owned(),
    });
    let firewall = firewall::check(doctor.port);

    let mut routes = Vec::new();
    let mut problem = None;
    for server in servers
        .iter()
        .filter(|server| servers::group(server) == servers::Group::Online)
    {
        let name = super::safe(&server.name);
        let report = server.reachability.as_ref();
        let state =
            report.map_or(State::Unknown, |report| State::of(report.state));
        if state == State::Closed && problem.is_none() {
            problem = report.map(|report| {
                from_report(
                    report,
                    &format!("Players can't join {name} from the internet"),
                )
            });
        }
        routes.push(Route {
            from: "Internet",
            via: via.clone(),
            to: format!("{name} :{}", server.net.game_port),
            state,
        });
    }
    if let Some(report) = &machine.store_reachability {
        let state = State::of(report.state);
        if state == State::Closed && problem.is_none() {
            problem =
                Some(from_report(report, "Friends can't download your shares"));
        }
        routes.push(Route {
            from: "Internet",
            via: via.clone(),
            to: format!("Sharing :{}", doctor.port),
            state,
        });
    }
    let lan = match &firewall {
        firewall::Rules::Open => State::Open,
        firewall::Rules::Missing { .. } => State::Closed,
        firewall::Rules::Unknown { .. } => State::Unknown,
    };
    if let firewall::Rules::Missing { found } = &firewall {
        // The firewall blocks every route, so it goes first.
        problem = Some(Problem {
            what: format!("This computer's firewall blocks Amberite: {found}"),
            still: None,
            fix: vec!["Open it with: copal network fix".into()],
            fixable: true,
        });
    }
    routes.push(Route {
        from: "Your network",
        via: None,
        to: match &address {
            Some(ip) => format!("This computer {ip}"),
            None => "This computer".into(),
        },
        state: lan,
    });
    let backend = check("backend");
    let amberite = match backend.map(|check| check.state) {
        Some(CheckState::Ok) => State::Open,
        Some(CheckState::Fail) => State::Closed,
        Some(CheckState::Warn) => State::Unverified,
        _ => State::Unknown,
    };
    if amberite == State::Closed && problem.is_none() {
        let backend = backend.expect("a state means a check");
        problem = Some(Problem {
            what: ui::sentence(&backend.summary),
            still: Some("Servers keep running and players still join. Your App reaches it only from your network.".into()),
            fix: backend.fix.clone(),
            fixable: false,
        });
    }
    routes.push(Route {
        from: "Amberite",
        via: None,
        to: "Core".into(),
        state: amberite,
    });
    if problem.is_none()
        && let Some(router) =
            router.filter(|router| router.state == CheckState::Fail)
    {
        problem = Some(Problem {
            what: ui::sentence(&router.summary),
            still: Some(
                "Players on your network and your App still work.".into(),
            ),
            fix: router.fix.clone(),
            fixable: false,
        });
    }

    if ui.terminal() {
        // Every edge has one shape: a line ending in an arrow, through the router where the
        // route passes it, all as long as the longest so the states line up.
        let edge = |cells: usize| {
            draw::ink(
                ui::glyph(
                    &format!("{}▶", "─".repeat(cells - 1)),
                    &format!("{}>", "-".repeat(cells - 1)),
                ),
                draw::HINT,
            )
        };
        let through = |via: &str| {
            format!("{} {} {}", edge(3), draw::ink(via, draw::VALUE), edge(3))
        };
        let width = routes
            .iter()
            .filter_map(|route| route.via.as_deref())
            .map(|via| console::measure_text_width(&through(via)))
            .max()
            .unwrap_or(3);
        let rows: Vec<Vec<String>> = routes
            .iter()
            .map(|route| {
                let open = if route.from == "Amberite" {
                    "connected"
                } else {
                    "open"
                };
                vec![
                    draw::ink(route.from, draw::VALUE),
                    route.via.as_deref().map_or_else(|| edge(width), through),
                    draw::ink(&route.to, draw::VALUE),
                    route.state.drawn(open),
                ]
            })
            .collect();
        ui.say(Mark::Done, draw::columns(None, &rows).join("\n"));
        match &problem {
            None if routes.iter().all(|route| route.state == State::Open) => {
                ui.outro("Players, friends and your App can reach everything.");
            }
            None => ui.outro(draw::hint(
                "Everything Core could check works. More detail:",
                "copal doctor",
            )),
            Some(problem) => {
                let mut lines = vec![problem.what.clone()];
                lines.extend(
                    problem
                        .still
                        .clone()
                        .map(|still| draw::ink(still, draw::LABEL)),
                );
                ui.say(Mark::Problem, lines.join("\n"));
                let step = problem.fix.first().cloned().unwrap_or_else(|| {
                    "See every check with: copal doctor".into()
                });
                ui.outro(match step.split_once(": copal ") {
                    Some((words, command)) => draw::hint(
                        &format!("{words}:"),
                        &format!("copal {command}"),
                    ),
                    None => step,
                });
            }
        }
    } else {
        let mut lines: Vec<String> = routes
            .iter()
            .map(|route| {
                let open = if route.from == "Amberite" {
                    "connected"
                } else {
                    "open"
                };
                match &route.via {
                    Some(via) => format!(
                        "{} -> {via} -> {}: {}",
                        route.from,
                        route.to,
                        route.state.word(open)
                    ),
                    None => format!(
                        "{} -> {}: {}",
                        route.from,
                        route.to,
                        route.state.word(open)
                    ),
                }
            })
            .collect();
        if let Some(problem) = &problem {
            lines.push(problem.what.clone());
            lines.extend(problem.fix.iter().cloned());
        }
        ui.say(Mark::Info, lines.join("\n"));
    }
    let blocked = problem.is_some();
    let network = Network {
        address,
        internet_address,
        routes,
        problem,
    };
    Ok(if blocked {
        Done::failed(&network)
    } else {
        Done::ok(&network)
    })
}

/// A blocked route's problem, from Core's reachability report.
fn from_report(report: &ReachabilityReport, what: &str) -> Problem {
    Problem {
        what: format!("{what}: {}", lower_first(&report.title)),
        still: Some("Players on your network can still join.".into()),
        fix: report.fix.clone(),
        fixable: false,
    }
}

fn lower_first(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first.to_lowercase().chain(chars).collect(),
        None => String::new(),
    }
}

/// `copal network fix`: open the firewall, asking first. The router needs no command: Core asks
/// it again by itself, and `copal network` says what to change where it refuses.
pub async fn fix(ui: &Ui, client: &Client, yes: bool) -> Result<Done> {
    doctor::fix_network(ui, client, yes).await
}
