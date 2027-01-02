//! `core-cli doctor`'s questions to the Core: pairing, the backend, the router, its ports, Java and
//! the disk, each checked when asked. The CLI adds the service and the firewall, which it reads
//! on the machine itself.

use std::{path::Path, time::Duration};

use connect::{
    diagnosis::{Case, RouterFacts},
    router::Transport,
};
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};
use shared::ApiError;
use shared::disk::label;
use sharing::backend::Backend;

rsfx::import!({ DISK_MARGIN_BYTES } from "@amberite/contracts/limits");
rsfx::import!({
    CheckDetail, CheckState, Doctor, DoctorCheck
} from "@amberite/contracts/core");

use super::{Core, CoreState, die, died, internal, unary};
use crate::{
    CoreRpcs,
    access::{link::Link, pairing},
    core_rpcs::{GetDoctor, GetDoctorError},
    network::{diagnosis::diagnose, forward::Checked},
    servers::server_rows,
};

/// Below this much free space, the disk check warns.
const LOW_DISK: u64 = 5 * 1024 * 1024 * 1024;
/// How long an unpaired Core waits for the backend to answer.
const BACKEND_WAIT: Duration = Duration::from_secs(5);

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    unary!(builder, core, [get_doctor])
}

impl Core {
    /// Asks the router and the backend now, so it takes a few seconds.
    async fn get_doctor(
        &self,
        _: GetDoctor,
        call: RpcContext,
    ) -> Result<Doctor, Failure<GetDoctorError>> {
        self.owner(&call).await?;
        let state: &CoreState = self;
        let paired = pairing::paired(&state.db).await.map_err(die)?;
        let owner = super::pairing::owner(&state.db).await.map_err(died)?;
        let backend_url = state.storage.backend_url();
        let (backend, checked) = tokio::join!(
            backend(state, backend_url, paired),
            state.network.check_now(&state.servers),
        );
        let router = router(checked.as_ref());
        let ports = ports(checked.as_ref(), router.state.clone());
        Ok(Doctor {
            port: state.network.api_port(),
            installed: state.network.installed(),
            checks: vec![
                pairing_check(backend_url.is_some(), paired, owner.as_deref()),
                backend,
                router,
                ports,
                java(state).await.map_err(died)?,
                sandbox(state).await,
            ],
        })
    }
}

fn check(
    name: &str,
    state: CheckState,
    summary: impl Into<String>,
    details: Vec<CheckDetail>,
    fix: Vec<String>,
) -> DoctorCheck {
    DoctorCheck {
        name: name.into(),
        state,
        summary: summary.into(),
        details,
        fix,
    }
}

fn detail(label: impl Into<String>, value: impl Into<String>) -> CheckDetail {
    CheckDetail {
        label: label.into(),
        value: value.into(),
    }
}

const NO_BACKEND: &str = "no Amberite backend is set, so this Core cannot pair";

fn pairing_check(
    backend_set: bool,
    paired: bool,
    owner: Option<&str>,
) -> DoctorCheck {
    match (backend_set, paired, owner) {
        (false, ..) => {
            check("pairing", CheckState::Skip, NO_BACKEND, vec![], vec![])
        }
        (true, true, Some(name)) => check(
            "pairing",
            CheckState::Ok,
            format!("paired with {name}"),
            vec![],
            vec![],
        ),
        (true, true, None) => check(
            "pairing",
            CheckState::Ok,
            "paired with an Amberite account",
            vec![],
            vec![],
        ),
        (true, false, _) => check(
            "pairing",
            CheckState::Fail,
            "not paired with an Amberite account",
            vec![],
            vec!["Log in with: core-cli login".into()],
        ),
    }
}

/// The link while paired; before that, whether the backend answers at all.
async fn backend(
    state: &CoreState,
    url: Option<&str>,
    paired: bool,
) -> DoctorCheck {
    let Some(url) = url else {
        return check("backend", CheckState::Skip, NO_BACKEND, vec![], vec![]);
    };
    let host = reqwest::Url::parse(url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .unwrap_or_else(|| url.to_owned());
    let reached = if paired {
        match state.access.link.lock().expect("not poisoned").clone() {
            Link::Open => Ok("connected to Amberite"),
            Link::Opening => {
                return check(
                    "backend",
                    CheckState::Warn,
                    "still connecting to Amberite",
                    vec![detail("Backend", host)],
                    vec![
                        "Run core-cli doctor again in a minute. core-cli logs says why if it does not connect."
                            .into(),
                    ],
                );
            }
            Link::Down(problem) => Err(problem),
        }
    } else {
        reachable(url).await.map(|()| "connected to Amberite")
    };
    match reached {
        Ok(summary) => check(
            "backend",
            CheckState::Ok,
            summary,
            vec![detail("Backend", host)],
            vec![],
        ),
        Err(problem) => check(
            "backend",
            CheckState::Fail,
            format!("cannot reach Amberite: {problem}"),
            vec![detail("Backend", host)],
            vec![
                "Check this computer's internet connection.".into(),
                "See why with: core-cli logs".into(),
            ],
        ),
    }
}

async fn reachable(url: &str) -> Result<(), String> {
    rsfx::import!({ BackendRpcs } from "@amberite/contracts/backend");
    let backend = Backend::new(url, None, crate::daemon::USER_AGENT)
        .map_err(|error| error.to_string())?
        .timeout(BACKEND_WAIT);
    backend
        .call(backend_rpcs::CheckHealth)
        .await
        .map_err(|error| error.to_string())
}

const FORWARDING_OFF: &str = "port forwarding is switched off on this Core";

/// What kind of router the Core is behind, and so whether friends can join from the internet.
/// `checked` is `None` while forwarding is off.
fn router(checked: Option<&Checked>) -> DoctorCheck {
    let Some(checked) = checked else {
        return check(
            "router",
            CheckState::Skip,
            FORWARDING_OFF,
            vec![],
            vec![],
        );
    };
    let facts = &checked.facts;
    let diagnosis = diagnose(facts);
    let mut details = Vec::new();
    if let Some(gateway) = checked.gateway {
        details.push(detail("Router", gateway.to_string()));
    }
    let cannot = "friends cannot join from the internet";
    let (state, summary) = match &facts.router {
        RouterFacts::NoNat => {
            details.push(detail("This computer", facts.local_ip.to_string()));
            (
                CheckState::Ok,
                "this computer has a public address, friends can join from the internet"
                    .to_owned(),
            )
        }
        RouterFacts::NotAsked => (CheckState::Skip, FORWARDING_OFF.to_owned()),
        RouterFacts::NoProtocol { .. } => (
            CheckState::Fail,
            format!(
                "the router does not forward ports automatically, {cannot}"
            ),
        ),
        RouterFacts::Found {
            protocols, wan_ip, ..
        } => {
            details.push(detail("Protocols", protocols.clone()));
            details.push(detail(
                "Internet address",
                wan_ip.map_or("not given".into(), |ip| ip.to_string()),
            ));
            match diagnosis.case {
                Case::DoubleNat { .. } => (
                    CheckState::Fail,
                    format!("two routers in a row, {cannot}"),
                ),
                Case::SharedAddress { .. } => (
                    CheckState::Fail,
                    format!(
                        "the internet provider shares one address between customers (CGNAT), {cannot}"
                    ),
                ),
                _ => (
                    CheckState::Ok,
                    format!(
                        "answers {protocols}, friends can join from the internet"
                    ),
                ),
            }
        }
    };
    let fix = if state == CheckState::Fail {
        diagnosis.fix
    } else {
        vec![]
    };
    check("router", state, summary, details, fix)
}

/// The ports the router was asked to forward, skipped where the router cannot forward any.
fn ports(checked: Option<&Checked>, router: CheckState) -> DoctorCheck {
    let Some(checked) = checked else {
        return check(
            "ports",
            CheckState::Skip,
            "nothing is forwarded while that is off",
            vec![],
            vec![],
        );
    };
    if router == CheckState::Fail {
        return check(
            "ports",
            CheckState::Skip,
            "the router cannot forward ports from the internet",
            vec![],
            vec![],
        );
    }
    if matches!(checked.facts.router, RouterFacts::NoNat) {
        return check(
            "ports",
            CheckState::Ok,
            "this computer has a public address, nothing to forward",
            vec![],
            vec![],
        );
    }
    let details = checked
        .mappings
        .iter()
        .map(|mapped| {
            let transport = match mapped.transport {
                Transport::Tcp => "TCP",
                Transport::Udp => "UDP",
            };
            detail(
                format!("{}, {transport}", mapped.what),
                match &mapped.outside {
                    Ok(outside) => format!("{outside} -> {}", mapped.port),
                    Err(refusal) => format!("refused: {refusal}"),
                },
            )
        })
        .collect();
    let refused = checked.mappings.iter().find_map(|mapped| {
        mapped
            .outside
            .as_ref()
            .err()
            .map(|refusal| (mapped, refusal))
    });
    match refused {
        None => check(
            "ports",
            CheckState::Ok,
            format!("the router forwards {} ports", checked.mappings.len()),
            details,
            vec![],
        ),
        Some((mapped, refusal)) => {
            // The steps for the refused port, as the diagnosis gives them for Core's.
            let mut facts = checked.facts.clone();
            facts.port = mapped.port;
            facts.transport = mapped.transport;
            if let RouterFacts::Found { mapping, .. } = &mut facts.router {
                *mapping = Err(refusal.clone());
            }
            check(
                "ports",
                CheckState::Fail,
                format!("the router refused to forward {}", mapped.what),
                details,
                diagnose(&facts).fix,
            )
        }
    }
}

/// Servers run only in one, so none starts without it.
async fn sandbox(state: &CoreState) -> DoctorCheck {
    match state.servers.sandboxes().check().await {
        Ok(()) => check(
            "sandbox",
            CheckState::Ok,
            "servers run in one, away from the rest of this computer",
            vec![],
            vec![],
        ),
        Err(problem) => check(
            "sandbox",
            CheckState::Fail,
            problem.what,
            std::iter::once(detail(
                "A sandbox",
                crate::daemon::sandbox::MEANING,
            ))
            .chain(
                problem
                    .output
                    .map(|output| detail("The system said", output)),
            )
            .collect(),
            problem.fix,
        ),
    }
}

/// The managed Java versions, and any server set to a Java that is gone.
async fn java(state: &CoreState) -> Result<DoctorCheck, ApiError> {
    let missing: Vec<_> = server_rows::list(&state.db, &state.engine)
        .await
        .map_err(internal)?
        .into_iter()
        .filter_map(|server| {
            let path = server.java_path?;
            (!Path::new(&path).is_file()).then_some(detail(server.name, path))
        })
        .collect();
    if let [server] = missing.as_slice() {
        return Ok(check(
            "java",
            CheckState::Fail,
            format!(
                "server \"{}\" runs a Java that no longer exists",
                server.label
            ),
            missing,
            vec!["Choose another Java for that server in Amberite.".into()],
        ));
    }
    if !missing.is_empty() {
        return Ok(check(
            "java",
            CheckState::Fail,
            format!(
                "{} servers run a Java that no longer exists",
                missing.len()
            ),
            missing,
            vec!["Choose another Java for those servers in Amberite.".into()],
        ));
    }
    // The Java check's own result, so the rest of the report still shows.
    let installed = match state.engine.games.java_versions().await {
        Ok(installed) => installed,
        Err(error) => {
            return Ok(check(
                "java",
                CheckState::Skip,
                format!("could not list the Java versions: {error:#}"),
                vec![],
                vec![],
            ));
        }
    };
    let mut installed: Vec<_> = installed.into_iter().collect();
    installed.sort_by_key(|(major, _)| *major);
    Ok(java_installed(
        installed
            .into_iter()
            .map(|(major, java)| (major, java.version, java.path))
            .collect(),
    ))
}

/// Each Java's major version, full version and path.
fn java_installed(installed: Vec<(u32, String, String)>) -> DoctorCheck {
    if installed.is_empty() {
        return check(
            "java",
            CheckState::Ok,
            "downloads when a server first starts",
            vec![],
            vec![],
        );
    }
    let majors: Vec<String> = installed
        .iter()
        .map(|(major, ..)| major.to_string())
        .collect();
    check(
        "java",
        CheckState::Ok,
        format!("Java {} installed", majors.join(", ")),
        installed
            .into_iter()
            .map(|(major, version, path)| {
                let value = if version == major.to_string() {
                    path
                } else {
                    format!("{version} at {path}")
                };
                detail(format!("Java {major}"), value)
            })
            .collect(),
        vec![],
    )
}

/// Free space on the disk that holds `root`, the data folder. The CLI checks it, so it is
/// checked while Core is down too: a full disk is one reason a Core does not start.
pub fn disk_check(root: &Path) -> DoctorCheck {
    // Through its parts, so the path is shown with this OS's own separators.
    let shown: std::path::PathBuf = root.components().collect();
    disk(&shown, super::disk::space(root))
}

/// `space` is the disk's total and free bytes.
fn disk(root: &Path, space: std::io::Result<(u64, u64)>) -> DoctorCheck {
    let details = vec![detail("Data folder", root.display().to_string())];
    let (total, free) = match space {
        Ok(space) => space,
        Err(error) => {
            return check(
                "disk",
                CheckState::Warn,
                format!("could not read the disk: {error}"),
                details,
                vec![],
            );
        }
    };
    let state = if free < DISK_MARGIN_BYTES as u64 {
        CheckState::Fail
    } else if free < LOW_DISK {
        CheckState::Warn
    } else {
        CheckState::Ok
    };
    let fix = if state == CheckState::Ok {
        vec![]
    } else {
        vec!["See what takes the space with: core-cli storage".into()]
    };
    check(
        "disk",
        state,
        format!("{} free of {}", label(free), label(total)),
        details,
        fix,
    )
}

#[cfg(test)]
mod tests {
    use std::net::{IpAddr, Ipv4Addr};

    use super::*;
    use crate::network::{
        diagnosis::{Facts, Firewall},
        forward::Mapped,
    };
    use connect::diagnosis::Outside;

    fn checked(router: RouterFacts, mappings: Vec<Mapped>) -> Checked {
        Checked {
            facts: Facts {
                what: "Core's store".into(),
                port: 16662,
                transport: Transport::Tcp,
                local_ip: IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20)),
                listening: true,
                firewall: Firewall::Open,
                router,
                off: None,
                outside: Outside::NotChecked("not tested".into()),
            },
            gateway: Some(Ipv4Addr::new(192, 168, 1, 1)),
            mappings,
        }
    }

    fn upnp(wan: &str, mapping: Result<u16, String>) -> RouterFacts {
        RouterFacts::Found {
            protocols: "UPnP".into(),
            wan_ip: Some(wan.parse().unwrap()),
            mapping,
        }
    }

    fn mapped(
        what: &str,
        transport: Transport,
        outside: Result<u16, String>,
    ) -> Mapped {
        Mapped {
            what: what.into(),
            transport,
            port: 16662,
            outside,
        }
    }

    fn both(checked: &Checked) -> (DoctorCheck, DoctorCheck) {
        let router = router(Some(checked));
        let ports = ports(Some(checked), router.state.clone());
        (router, ports)
    }

    #[test]
    fn a_router_that_forwards_lets_friends_join() {
        let granted = checked(
            upnp("203.0.113.9", Ok(16662)),
            vec![
                mapped("Core", Transport::Tcp, Ok(16662)),
                mapped("Core", Transport::Udp, Ok(40000)),
            ],
        );
        let (router, ports) = both(&granted);
        assert_eq!(router.state, CheckState::Ok);
        assert_eq!(
            router.summary,
            "answers UPnP, friends can join from the internet"
        );
        assert_eq!(router.details[2].value, "203.0.113.9");
        assert_eq!(ports.state, CheckState::Ok);
        assert_eq!(ports.details[1], detail("Core, UDP", "40000 -> 16662"));
    }

    #[test]
    fn routers_friends_cannot_join_through_fail_and_skip_the_ports() {
        for (router, summary) in [
            (
                RouterFacts::NoProtocol { gateway: None },
                "the router does not forward ports automatically",
            ),
            (upnp("192.168.0.14", Ok(16662)), "two routers in a row"),
            (
                upnp("100.72.3.4", Ok(16662)),
                "the internet provider shares",
            ),
        ] {
            let (router, ports) = both(&checked(router, vec![]));
            assert_eq!(router.state, CheckState::Fail);
            assert!(router.summary.starts_with(summary), "{}", router.summary);
            assert!(
                router
                    .summary
                    .ends_with("friends cannot join from the internet")
            );
            assert!(!router.fix.is_empty());
            assert_eq!(ports.state, CheckState::Skip);
        }
    }

    #[test]
    fn a_refused_port_fails_with_the_steps_for_that_port() {
        let refused = checked(
            upnp("203.0.113.9", Ok(16662)),
            vec![
                mapped("Core", Transport::Tcp, Ok(16662)),
                Mapped {
                    port: 25565,
                    ..mapped(
                        "server \"SMP\"",
                        Transport::Tcp,
                        Err("not authorized".into()),
                    )
                },
            ],
        );
        let (router, ports) = both(&refused);
        assert_eq!(router.state, CheckState::Ok);
        assert_eq!(ports.state, CheckState::Fail);
        assert_eq!(
            ports.summary,
            "the router refused to forward server \"SMP\""
        );
        assert_eq!(
            ports.details[1],
            detail("server \"SMP\", TCP", "refused: not authorized")
        );
        assert!(
            ports
                .fix
                .iter()
                .any(|step| step.contains("inside port 25565"))
        );
    }

    #[test]
    fn a_public_address_or_forwarding_off() {
        let (public, nothing) = both(&checked(RouterFacts::NoNat, vec![]));
        assert_eq!(
            (public.state, nothing.state),
            (CheckState::Ok, CheckState::Ok)
        );
        assert_eq!(router(None).state, CheckState::Skip);
        assert_eq!(ports(None, CheckState::Skip).state, CheckState::Skip);
    }

    #[test]
    fn the_disk_warns_when_low_and_fails_at_the_margin() {
        let gb = 1024 * 1024 * 1024;
        let at = |free| disk(Path::new("/data"), Ok((931 * gb, free)));
        assert_eq!(at(212 * gb).summary, "212.0 GB free of 931.0 GB");
        assert_eq!(at(212 * gb).state, CheckState::Ok);
        assert_eq!(at(4 * gb).state, CheckState::Warn);
        assert_eq!(at(DISK_MARGIN_BYTES as u64 - 1).state, CheckState::Fail);
        assert_eq!(at(DISK_MARGIN_BYTES as u64 - 1).fix.len(), 1);
    }
}
