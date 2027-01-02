//! The sandboxes that servers run in, what they need from this computer, and whether they work here.
//!
//! Only Linux needs something. There the Core brings its own Bubblewrap, because Ubuntu 24.04 and later
//! let only programs that an administrator named make a sandbox, and because one from before 0.12
//! can be tricked into making files outside. `core-cli setup` names it once, in an AppArmor
//! profile for its path, and the Core replaces the file itself when an update brings a newer one.

use std::{
    fmt,
    fs::File,
    io,
    path::{Path, PathBuf},
};

use color_eyre::eyre::{Result, bail, eyre};
use copal_sandbox::{
    ForbiddenBy, SandboxCommand, SandboxEnv, SandboxError, SandboxRules,
};
use tokio::sync::OnceCell;

use super::{config, paths::Paths};

#[cfg(own_bubblewrap)]
const BUBBLEWRAP: Option<&[u8]> = Some(include_bytes!(env!("CORE_BUBBLEWRAP")));
#[cfg(not(own_bubblewrap))]
const BUBBLEWRAP: Option<&[u8]> = None;

/// Put our Bubblewrap where the sandbox takes it from. Servers that run keep the one they have.
pub fn prepare(paths: &Paths) -> io::Result<()> {
    let Some(ours) = BUBBLEWRAP else {
        return Ok(());
    };
    // Only for the Core's account: whoever can run it may do what the system forbids others.
    crate::util::write_private(&paths.bubblewrap(), ours, mode(0o700))
}

/// Gives a new file this mode, whatever the umask says.
fn mode(mode: u32) -> impl FnOnce(&File) -> io::Result<()> {
    move |file| {
        #[cfg(unix)]
        file.set_permissions(std::os::unix::fs::PermissionsExt::from_mode(
            mode,
        ))?;
        #[cfg(not(unix))]
        let _ = (file, mode);
        Ok(())
    }
}

/// What `doctor` says a sandbox is, next to why there is none.
pub const MEANING: &str = "keeps servers away from the rest of this computer, and they only start in one";

/// Why servers cannot have a sandbox on this computer. Ready to print.
#[derive(Debug, PartialEq, Eq)]
pub struct Problem {
    pub what: String,
    pub fix: Vec<String>,
    /// What the sandbox or the system said about it.
    pub output: Option<String>,
}

impl fmt::Display for Problem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.what)?;
        if let Some(output) = &self.output
            && self.fix.is_empty()
        {
            write!(f, ": {output}")?;
        }
        write!(f, ".")?;
        self.fix.iter().try_for_each(|fix| write!(f, " {fix}"))
    }
}

/// Makes the sandboxes of one Core's servers.
pub struct Sandboxes {
    paths: Paths,
    env: OnceCell<SandboxEnv>,
}

impl Sandboxes {
    pub fn new(paths: Paths) -> Self {
        Self {
            paths,
            env: OnceCell::new(),
        }
    }

    pub fn paths(&self) -> &Paths {
        &self.paths
    }

    /// What starts them. Looks again each time until this computer has what it needs.
    pub async fn env(&self) -> anyhow::Result<&SandboxEnv> {
        let bubblewrap = || BUBBLEWRAP.map(|_| self.paths.bubblewrap());
        self.env
            .get_or_try_init(|| SandboxEnv::without_desktop(bubblewrap()))
            .await
    }

    /// What every sandbox of the Core starts from. `label` is the server's id.
    pub fn command(&self, label: &str) -> SandboxCommand {
        let mut command = SandboxCommand::default();
        command.private_dir = self.paths.sandbox(label);
        command.helper_dir = self.paths.sandbox_helper();
        command.rules = SandboxRules::server();
        command.label = label.to_owned().into();
        // Nobody is there to answer Windows.
        command.may_elevate = false;
        command.app_container_name = "dev.amberite.core".into();
        command.app_container_description = "Amberite Core's servers".into();
        command
    }

    /// Start this program in a sandbox with a server's rules, to see whether that works here.
    pub async fn check(&self) -> Result<(), Problem> {
        self.try_it()
            .await
            .map_err(|error| explain(&error, &self.paths))
    }

    async fn try_it(&self) -> anyhow::Result<()> {
        let env = self.env().await?;
        let program = std::env::current_exe()?;
        let mut command = self.command("check");
        command.executable.clone_from(&program);
        command.args = vec!["--version".into()];
        command.read_only_paths = vec![program];
        // The helper can only look after Java.
        command.helper_dir = PathBuf::new();
        env.check(command).await
    }
}

fn explain(error: &anyhow::Error, paths: &Paths) -> Problem {
    let problem =
        |what: &str, fix: Vec<String>, output: Option<&String>| Problem {
            what: what.into(),
            fix,
            output: output.filter(|output| !output.is_empty()).cloned(),
        };
    match error.downcast_ref() {
        Some(SandboxError::NoBubblewrap) if BUBBLEWRAP.is_some() => problem(
            "Amberite Core's own copy of Bubblewrap is gone, and servers need it to run in a sandbox",
            vec!["Restart Amberite Core, which puts it back.".into()],
            None,
        ),
        Some(SandboxError::NoBubblewrap) => problem(
            "Bubblewrap is not installed, and servers need it to run in a sandbox",
            vec![
                "Install the package bubblewrap, then restart Amberite Core."
                    .into(),
            ],
            None,
        ),
        Some(SandboxError::Forbidden { by, output }) => {
            let (what, fix) = match by {
                ForbiddenBy::AppArmor if BUBBLEWRAP.is_some() => (
                    FORBIDDEN,
                    vec!["Allow it with: sudo core-cli doctor fix".into()],
                ),
                ForbiddenBy::AppArmor => (
                    FORBIDDEN,
                    vec![
                        "This build uses the Bubblewrap of this computer, which needs an AppArmor profile that allows userns.".into(),
                    ],
                ),
                ForbiddenBy::Container => (
                    "the container that Amberite Core is in does not let it run servers in a sandbox",
                    in_a_container(paths),
                ),
                ForbiddenBy::System => (
                    "this computer does not let Amberite Core run servers in a sandbox",
                    vec![
                        "A sandbox needs \"user namespaces\", which are probably off here. On most systems this turns them on until the next restart: sudo sysctl -w user.max_user_namespaces=10000".into(),
                        "On an older Debian: sudo sysctl -w kernel.unprivileged_userns_clone=1".into(),
                    ],
                ),
            };
            problem(what, fix, Some(output))
        }
        Some(SandboxError::ProgramFailed { status, output }) => problem(
            &format!(
                "a program did not start in the sandbox that servers need ({status})"
            ),
            vec![],
            Some(output),
        ),
        _ => problem(
            "the sandbox for servers does not start",
            vec![],
            Some(&format!("{error:#}")),
        ),
    }
}

/// What lets a Core in a container make a sandbox.
fn in_a_container(paths: &Paths) -> Vec<String> {
    let mut fix = vec![
        "Docker: start the container with --security-opt seccomp=unconfined --security-opt apparmor=unconfined --security-opt systempaths=unconfined. They also let the container itself do more.".to_owned(),
    ];
    // The block of the computer around it counts in the container too, for the path in there.
    if restricted() {
        // A Core on that computer may have the same path, and AppArmor uses neither of two
        // profiles for one path. So that has to be the same profile.
        let default = Paths::new(config::default_data_dir());
        let name = if bubblewrap(paths) == default.bubblewrap() {
            NAME
        } else {
            "amberite-core-container"
        };
        if let Ok(profile) = profile(name, paths) {
            fix.push(format!(
                "Docker on Ubuntu: also run this once on the computer that runs Docker, not in the container: echo '{}' | sudo tee /etc/apparmor.d/{name} && sudo apparmor_parser --replace /etc/apparmor.d/{name}",
                profile.trim_end()
            ));
        }
    }
    fix.push("LXC: set security.nesting=true".to_owned());
    fix
}

pub const FORBIDDEN: &str =
    "this computer does not let Amberite Core run servers in a sandbox yet";

const NAME: &str = "amberite-core";
/// The AppArmor profile that lets our Bubblewrap make sandboxes, and nothing else.
const PROFILE: &str = "/etc/apparmor.d/amberite-core";

/// Our Bubblewrap as AppArmor sees it, which goes by where a file really is: the data folder can
/// be a link to a bigger disk. The file itself is the Core's, who must not choose what the
/// profile is for.
fn bubblewrap(paths: &Paths) -> PathBuf {
    paths.root().canonicalize().map_or_else(
        |_| paths.bubblewrap(),
        |root| Paths::new(root).bubblewrap(),
    )
}

/// The profile `name` for our Bubblewrap. One line, as `doctor` prints it to paste.
fn profile(name: &str, paths: &Paths) -> Result<String> {
    let path = bubblewrap(paths).display().to_string();
    let plain = |c: char| c.is_alphanumeric() || "/-_. ".contains(c);
    if !path.chars().all(plain) {
        bail!(
            "AppArmor cannot take a data folder with special characters: {path}"
        );
    }
    Ok(format!(
        "abi <abi/4.0>, profile {name} \"{path}\" flags=(unconfined) {{ userns, }}\n"
    ))
}

/// Whether AppArmor keeps programs without a profile from making a sandbox: Ubuntu.
fn restricted() -> bool {
    std::fs::read_to_string(
        "/proc/sys/kernel/apparmor_restrict_unprivileged_userns",
    )
    .is_ok_and(|value| value.trim() == "1")
}

/// Whether this computer wants a profile for our Bubblewrap. Not a container, where it is the
/// computer around it that wants one.
fn wants_profile() -> bool {
    BUBBLEWRAP.is_some()
        && restricted()
        && Path::new("/etc/apparmor.d/abi/4.0").exists()
        && ![
            "/run/systemd/container",
            "/.dockerenv",
            "/run/.containerenv",
        ]
        .iter()
        .any(|path| Path::new(path).exists())
}

/// Whether [`allow`] would change something here. Anyone can ask, and only root sees whether the
/// profile is also loaded.
pub fn needs_permission(paths: &Paths) -> bool {
    if !wants_profile() {
        return false;
    }
    let right = match std::fs::read_to_string(PROFILE) {
        Ok(there) => profile(NAME, paths).is_ok_and(|ours| there == ours),
        Err(error) => error.kind() != io::ErrorKind::NotFound,
    };
    let loaded =
        std::fs::read_to_string("/sys/kernel/security/apparmor/profiles")
            .map_or(true, |profiles| {
                profiles
                    .lines()
                    .any(|line| line.split(' ').next() == Some(NAME))
            });
    !(right && loaded)
}

/// Let our Bubblewrap make sandboxes where the system asks for that. Needs an admin. Whether it
/// did something.
pub fn allow(paths: &Paths) -> Result<bool> {
    if !wants_profile() {
        return Ok(false);
    }
    // Everyone may read it, as `doctor` does.
    crate::util::write_private(
        PROFILE.as_ref(),
        profile(NAME, paths)?.as_bytes(),
        mode(0o644),
    )?;
    if let Err(error) = parser("--replace") {
        let _ = std::fs::remove_file(PROFILE);
        return Err(error);
    }
    Ok(true)
}

/// Whether there is something for [`forbid`] to take back.
pub fn is_allowed() -> bool {
    Path::new(PROFILE).exists()
}

/// Take back what [`allow`] gave.
pub fn forbid() -> Result<()> {
    // AppArmor may be gone or off by now, and then only the file is left.
    let _ = parser("--remove");
    std::fs::remove_file(PROFILE)?;
    Ok(())
}

fn parser(what: &str) -> Result<()> {
    let output = std::process::Command::new("apparmor_parser")
        .args([what, PROFILE])
        .output()?;
    if output.status.success() {
        return Ok(());
    }
    Err(eyre!(
        "apparmor_parser: {}",
        String::from_utf8_lossy(&output.stderr).trim()
    ))
}
