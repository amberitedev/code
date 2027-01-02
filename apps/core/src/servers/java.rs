//! Starting and ending a server's Java, in a sandbox of its own.
//!
//! Java runs as the same account as Core, so the sandbox alone keeps it from everything else. It may
//! write the server's folder, its own folder in `sandbox/`, and what copal-run has it write, and read
//! Java, the game files in `meta/` and copal-run's agent. A server that cannot have a sandbox does not
//! start.

use std::{
    collections::BTreeSet,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use copal_run::{Server, Start, StartError};
#[cfg(windows)]
use copal_sandbox::{KeptPorts, PortTaken};
use copal_sandbox::{
    SandboxCommand, SandboxError, SandboxStdio, SavedSandbox,
    minecraft::java_folders,
};
use tracing::warn;

use crate::daemon::sandbox::{Problem, Sandboxes};

/// The most a run's output takes up is twice this.
const MAX_OUTPUT: u64 = 16 * 1024 * 1024;

/// What a line in a server's console starts with that Core wrote.
pub const FROM_CORE: &str = "[Amberite] ";

/// What a server runs.
pub struct Launch {
    pub id: String,
    pub java: PathBuf,
    pub args: Vec<String>,
    /// The server folder, Java's working directory.
    pub dir: PathBuf,
    /// Windows: the most memory it gets.
    pub memory_limit_mb: u64,
    /// macOS: see `copal_sandbox::SandboxRules::never_listen`.
    pub never_listen: BTreeSet<u16>,
    #[cfg(windows)]
    pub ports: super::here::Ports,
    /// What its owner should know, for the start of its console.
    pub warnings: Vec<String>,
}

/// Why Java did not start. Ready to print.
#[derive(Debug, thiserror::Error)]
pub enum NotStarted {
    #[error("{0}")]
    NoSandbox(Problem),
    #[error(
        "{} is not a Java that a server can run. Choose the java file in the bin folder of an installed Java, or let Amberite choose one",
        .0.display()
    )]
    NotAJava(PathBuf),
    #[error(
        "There is no Java at {}. Choose another one, or let Amberite choose",
        .0.display()
    )]
    NoJava(PathBuf),
    #[error(
        "Windows lets only an administrator give a sandbox access to {}. Let Amberite choose the Java, or choose one in Program Files",
        .0.display()
    )]
    ClosedJava(PathBuf),
    #[error(
        "Windows lets only an administrator give a sandbox access to {}. Give the account that runs Amberite Core full control of that folder",
        .0.display()
    )]
    ClosedFolder(PathBuf),
    #[cfg(windows)]
    #[error(
        "Another program has port {} at {}, or Windows keeps it for itself. End that program, or {}",
        .at.port(),
        .at.ip(),
        if *.is_minecrafts {
            "give this server another port"
        } else {
            "choose another port for the server's query or voice chat"
        }
    )]
    PortTaken {
        at: std::net::SocketAddr,
        is_minecrafts: bool,
    },
    #[error("{0:#}")]
    Sandbox(anyhow::Error),
    #[error(transparent)]
    Start(#[from] StartError),
}

impl From<anyhow::Error> for NotStarted {
    fn from(error: anyhow::Error) -> Self {
        Self::Sandbox(error)
    }
}

/// Why there is no sandbox for the Java in `home`.
fn no_sandbox(error: anyhow::Error, home: &Path) -> NotStarted {
    match error.downcast_ref() {
        Some(SandboxError::ElevationNeeded(path)) if path.starts_with(home) => {
            NotStarted::ClosedJava(path.clone())
        }
        Some(SandboxError::ElevationNeeded(path)) => {
            NotStarted::ClosedFolder(path.clone())
        }
        _ => NotStarted::Sandbox(error),
    }
}

/// Start Java. It outlives Core.
pub async fn start(
    launch: Launch,
    sandboxes: &Sandboxes,
) -> Result<Server, NotStarted> {
    match start_in_sandbox(launch, sandboxes).await {
        Err(error @ (NotStarted::Sandbox(_) | NotStarted::Start(_))) => {
            Err(match sandboxes.check().await {
                Ok(()) => error,
                Err(problem) => NotStarted::NoSandbox(problem),
            })
        }
        started => started,
    }
}

async fn start_in_sandbox(
    launch: Launch,
    sandboxes: &Sandboxes,
) -> Result<Server, NotStarted> {
    let paths = sandboxes.paths();
    let env = sandboxes.env().await?.clone();
    let (java, home) = installed(&launch.java)?;
    let own = paths.sandbox(&launch.id);
    // An earlier run could write there, and a sandbox gets what a link leads to.
    if own.is_symlink() {
        return Err(StartError::Link(own).into());
    }
    let mut command = sandboxes.command(&launch.id);
    command.is_jvm = true;
    command.die_with_parent = false;
    command.memory_limit = Some(launch.memory_limit_mb * 1024 * 1024);
    command.working_directory = Some(launch.dir.clone());
    command.read_write_paths = vec![launch.dir.clone(), own.clone()];
    let meta = dunce::canonicalize(paths.meta()).map_err(StartError::Io)?;
    command.shared_read_only_paths =
        java_folders(&home, &command.read_write_paths);
    command.shared_read_only_paths.push(meta);
    command.rules.never_listen = launch.never_listen;
    // Before the owner's own flags, which win that way.
    let mut args = for_the_sandbox(&mut command, &own);
    args.extend(launch.args);

    let start =
        Start::new(java, launch.dir.clone(), paths.minecraft(&launch.id))
            .args(args)
            // It keeps running while Core is gone, also for days.
            .idle_stop(Duration::ZERO)
            .output_limit(MAX_OUTPUT);
    #[cfg(windows)]
    let start = start.sandbox(command.sid()?);
    #[cfg(windows)]
    let kept = {
        let ports = &launch.ports;
        KeptPorts::keep(&ports.tcp, &ports.udp, ports.networks)
            .await
            .map_err(|PortTaken(at)| NotStarted::PortTaken {
                at,
                is_minecrafts: ports.tcp.contains(&at.port()),
            })?
    };

    let spawned = Arc::new(Mutex::new(None));
    let started = {
        let spawned = Arc::clone(&spawned);
        let runtime = tokio::runtime::Handle::current();
        let file = paths.saved_sandbox(&launch.id);
        start
            .start_with(move |start| {
                let mut output = start.output;
                for warning in launch.warnings {
                    writeln!(output, "{FROM_CORE}{warning}")?;
                }
                command.executable = start.java;
                command.args = start.args.into_iter().map(Into::into).collect();
                command.keep_access = vec![
                    launch.dir,
                    own,
                    start.agent_folder.clone(),
                    start.java_folder.clone(),
                ];
                command.read_only_paths.push(start.agent_folder);
                command.read_write_paths.push(start.java_folder);
                command.stdout = SandboxStdio::File(output.try_clone()?);
                command.stderr = SandboxStdio::File(output);
                let child = match runtime.block_on(env.spawn(command)) {
                    Ok(child) => child,
                    Err(error) => {
                        *spawned.lock().expect("not poisoned") =
                            Some(Err(error));
                        return Err(io::Error::other("there is no sandbox"));
                    }
                };
                let pid = child.id();
                // Without it nothing could end or clean up this sandbox later.
                let saved =
                    child.saved().map_or(Ok(()), |saved| saved.save(&file));
                *spawned.lock().expect("not poisoned") = Some(Ok(child));
                saved.map_err(io::Error::other)?;
                pid.ok_or_else(|| io::Error::other("Java ended at once"))
            })
            .await
    };
    let child = spawned.lock().expect("not poisoned").take();
    match (started, child) {
        (_, Some(Err(error))) => Err(no_sandbox(error, &home)),
        (Ok(server), child) => {
            #[cfg(windows)]
            tokio::spawn(kept.hand_over(server.pid()));
            if let Some(Ok(mut child)) = child {
                tokio::spawn(async move {
                    let _ = child.wait().await;
                });
            }
            Ok(server)
        }
        (Err(error), child) => {
            if let Some(Ok(mut child)) = child {
                let _ = child.kill().await;
                let _ = child.wait().await;
            }
            Err(error.into())
        }
    }
}

/// Java's home and temporary files go into the server's `own` folder, where Windows and macOS already
/// have their temporary ones. The arguments it needs for its sandbox.
fn for_the_sandbox(command: &mut SandboxCommand, own: &Path) -> Vec<String> {
    #[cfg(unix)]
    {
        let mut folder = |name: &str, variable: &'static str| {
            let folder = own.join(name);
            command
                .extra_environment
                .insert(variable.into(), folder.clone().into());
            command.ensure_dirs_exist.push(folder.clone());
            folder
        };
        let home = folder("home", "HOME");
        let mut args = vec![format!("-Duser.home={}", home.display())];
        if cfg!(target_os = "linux") {
            // Its own `/tmp` is in memory.
            let temporary = folder("tmp", "TMPDIR");
            args.push(format!("-Djava.io.tmpdir={}", temporary.display()));
        }
        args
    }
    #[cfg(windows)]
    {
        let _ = (command, own);
        // `here` listens on 127.0.0.1 with the same port. So can others: see `KeptPorts`.
        vec!["-Dsun.net.useExclusiveBind=false".to_owned()]
    }
}

/// Where the `java` really is, and the folder of the Java that it is from. Only looks: to run it
/// for its version would be outside the sandbox.
pub fn installed(java: &Path) -> Result<(PathBuf, PathBuf), NotStarted> {
    let not_a_java = || NotStarted::NotAJava(java.to_owned());
    let real = dunce::canonicalize(java)
        .map_err(|_| NotStarted::NoJava(java.to_owned()))?;
    let is_java = real.file_name().is_some_and(|name| {
        ["java", "java.exe", "javaw.exe"]
            .iter()
            .any(|java| name.eq_ignore_ascii_case(java))
    });
    // The sandbox may read the whole folder, so it has to be a Java and not, say, `/usr`.
    let home = real
        .parent()
        .filter(|_| is_java)
        .filter(|folder| folder.ends_with("bin"))
        .and_then(Path::parent)
        .filter(|home| {
            ["lib/modules", "lib/rt.jar", "jre/lib/rt.jar"]
                .iter()
                .any(|file| home.join(file).is_file())
        })
        .ok_or_else(not_a_java)?
        .to_owned();
    Ok((real, home))
}

/// Also when the system does not say, as nothing may touch its world then.
pub fn may_run(server: &Server) -> bool {
    server.is_running().unwrap_or(true)
}

/// End the server's Java and everything it started now, without saving. `saved` is its
/// `Paths::saved_sandbox`.
pub async fn kill(server: &Server, saved: PathBuf) -> io::Result<()> {
    // Only this way ends one that closed its process to us on Windows.
    let ended = tokio::task::spawn_blocking(move || {
        SavedSandbox::load(&saved)?.map_or(Ok(false), |saved| saved.kill())
    })
    .await
    .map_err(io::Error::other)?;
    match ended {
        Ok(true) => Ok(()),
        Ok(false) => server.kill().await,
        Err(error) => {
            warn!("could not end a sandbox as a whole: {error:#}");
            server.kill().await
        }
    }
}

/// Clean up after the sandbox of a server that has ended.
pub async fn clean_up(saved: PathBuf) -> anyhow::Result<()> {
    tokio::task::spawn_blocking(move || {
        match SavedSandbox::load(&saved) {
            Ok(None) => return Ok(()),
            Ok(Some(sandbox)) => sandbox.clean_up()?,
            Err(error) => {
                warn!("could not read {}: {error:#}", saved.display());
            }
        }
        Ok(std::fs::remove_file(&saved)?)
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_java_of_an_installed_java_runs() {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let java = root.join("usr/bin/java");
        std::fs::create_dir_all(root.join("usr/bin")).unwrap();
        std::fs::create_dir_all(root.join("usr/lib")).unwrap();
        std::fs::write(&java, "").unwrap();
        assert!(matches!(installed(&java), Err(NotStarted::NotAJava(_))));
        assert!(installed(&root.join("nothing")).is_err());

        std::fs::write(root.join("usr/lib/modules"), "").unwrap();
        let (real, home) = installed(&java).unwrap();
        assert_eq!((&real, home), (&java, root.join("usr")));

        let other = root.join("usr/bin/keytool");
        std::fs::write(&other, "").unwrap();
        assert!(matches!(installed(&other), Err(NotStarted::NotAJava(_))));

        for name in ["java.exe", "javaw.exe", "JAVA.EXE"] {
            let java = root.join("usr/bin").join(name);
            std::fs::write(&java, "").unwrap();
            assert!(installed(&java).is_ok(), "{name}");
        }

        #[cfg(unix)]
        {
            let link = root.join("java");
            std::os::unix::fs::symlink(&java, &link).unwrap();
            assert_eq!(installed(&link).unwrap(), (java, root.join("usr")));
        }
    }
}
