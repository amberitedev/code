//! What a sandbox for servers needs from this computer, and whether it works here.
//!
//! Only Linux needs something. The Core brings its own Bubblewrap, because Ubuntu 24.04 and later
//! let only programs that an administrator named make a sandbox, and because one from before 0.12
//! can be tricked into making files outside. `core-cli setup` names it once, in an AppArmor
//! profile for its path, and the Core replaces the file itself when an update brings a newer one.

use std::{io, path::Path};

use color_eyre::eyre::{Result, eyre};
use copal_sandbox::{
    ForbiddenBy, SandboxCommand, SandboxEnv, SandboxError, SandboxRules,
};

use super::paths::Paths;

#[cfg(own_bubblewrap)]
const BUBBLEWRAP: Option<&[u8]> = Some(include_bytes!(env!("CORE_BUBBLEWRAP")));
#[cfg(not(own_bubblewrap))]
const BUBBLEWRAP: Option<&[u8]> = None;

/// Put our Bubblewrap where the sandbox takes it from. Servers that run keep the one they have.
pub fn prepare(paths: &Paths) -> io::Result<()> {
    let Some(ours) = BUBBLEWRAP else {
        return Ok(());
    };
    let path = paths.bubblewrap();
    if std::fs::read(&path).is_ok_and(|there| there == ours) {
        return Ok(());
    }
    // Only for the Core's account: whoever can run it may do what the system forbids others.
    crate::util::write_private(&path, ours, |_file| {
        #[cfg(unix)]
        _file.set_permissions(std::os::unix::fs::PermissionsExt::from_mode(
            0o700,
        ))?;
        Ok(())
    })
}

/// Why servers cannot have a sandbox on this computer. Ready to print.
#[derive(Debug, PartialEq, Eq)]
pub struct Problem {
    pub what: String,
    pub fix: Vec<String>,
    /// What the sandbox or the system said about it.
    pub output: Option<String>,
}

/// Start this program in a sandbox with a server's rules, to see whether that works here.
pub async fn check(paths: &Paths) -> Result<(), Problem> {
    try_it(paths).await.map_err(|error| explain(&error))
}

async fn try_it(paths: &Paths) -> anyhow::Result<()> {
    let bubblewrap = BUBBLEWRAP.map(|_| paths.bubblewrap());
    let env = SandboxEnv::without_desktop(bubblewrap).await?;
    let program = std::env::current_exe()?;
    let mut command = SandboxCommand::default();
    command.executable.clone_from(&program);
    command.args = vec!["--version".into()];
    command.read_only_paths = vec![program];
    command.private_dir = paths.sandbox("check");
    command.rules = SandboxRules::server();
    command.label = "check".into();
    command.may_elevate = false;
    command.app_container_name = "dev.amberite.core".into();
    command.app_container_description = "Amberite Core's servers".into();
    env.check(command).await
}

fn explain(error: &anyhow::Error) -> Problem {
    let problem = |what: &str, fix: &[&str], output: Option<&String>| Problem {
        what: what.into(),
        fix: fix.iter().map(|&line| line.into()).collect(),
        output: output.filter(|output| !output.is_empty()).cloned(),
    };
    match error.downcast_ref() {
        Some(SandboxError::NoBubblewrap) => problem(
            "Bubblewrap is not installed, and servers need it to run apart from this computer",
            &["Install the package bubblewrap."],
            None,
        ),
        Some(SandboxError::Forbidden { by, output }) => match by {
            ForbiddenBy::AppArmor => problem(
                "this computer does not let Amberite Core keep servers apart from it",
                &["Allow it with: sudo core-cli doctor fix"],
                Some(output),
            ),
            ForbiddenBy::Container => problem(
                "the container that Amberite Core is in does not let it keep servers apart",
                &[
                    "Docker: start it with --security-opt seccomp=unconfined --security-opt apparmor=unconfined --security-opt systempaths=unconfined",
                    "LXC: set security.nesting=true",
                ],
                Some(output),
            ),
            ForbiddenBy::System => problem(
                "this computer does not let programs make a sandbox, which keeps servers apart from it",
                &[
                    "Let programs that are not root make user namespaces. How depends on the system.",
                ],
                Some(output),
            ),
        },
        Some(SandboxError::ProgramFailed { status, output }) => problem(
            &format!("a program did not start in the sandbox ({status})"),
            &[],
            Some(output),
        ),
        _ => problem(
            "the sandbox for servers does not start",
            &[],
            Some(&format!("{error:#}")),
        ),
    }
}

/// The AppArmor profile that lets our Bubblewrap make sandboxes, and nothing else.
const PROFILE: &str = "/etc/apparmor.d/amberite-core";

fn profile(paths: &Paths) -> String {
    format!(
        "# Made by `core-cli setup`. Lets Amberite Core run its servers in a sandbox.\n\
         abi <abi/4.0>,\n\
         include <tunables/global>\n\
         profile amberite-core \"{}\" flags=(unconfined) {{\n  userns,\n}}\n",
        paths.bubblewrap().display()
    )
}

/// Whether this computer wants a profile for our Bubblewrap: Ubuntu, and not in a container, which
/// has no AppArmor of its own.
fn wants_profile() -> bool {
    let setting = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
    BUBBLEWRAP.is_some()
        && Path::new(setting).exists()
        && Path::new("/etc/apparmor.d/abi/4.0").exists()
}

/// Whether [`allow`] would change something here. Anyone can ask.
pub fn needs_permission(paths: &Paths) -> bool {
    wants_profile()
        && std::fs::read_to_string(PROFILE)
            .map_or(true, |there| there != profile(paths))
}

/// Let our Bubblewrap make sandboxes where the system asks for that. Needs an admin. Whether it
/// did something.
pub fn allow(paths: &Paths) -> Result<bool> {
    if !wants_profile() {
        return Ok(false);
    }
    crate::util::write_whole(PROFILE.as_ref(), profile(paths).as_bytes())?;
    if let Err(error) = parser("--replace") {
        let _ = std::fs::remove_file(PROFILE);
        return Err(error);
    }
    Ok(true)
}

/// Take back what [`allow`] gave. Whether there was something.
pub fn forbid() -> Result<bool> {
    if !Path::new(PROFILE).exists() {
        return Ok(false);
    }
    // AppArmor may be gone or off by now, and then only the file is left.
    let unloaded = parser("--remove");
    std::fs::remove_file(PROFILE)?;
    if let Err(error) = unloaded {
        tracing::warn!(%error, "could not unload the AppArmor profile");
    }
    Ok(true)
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
