//! Where the install steps of Forge and NeoForge run. They are programs from the internet, so they
//! get a sandbox also when the instance itself has none.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use anyhow::{Context, bail};
use copal_install::download::BoxError;
use copal_install::processor::{Ended, RunsSteps, StepProgram};
use copal_sandbox::minecraft::java_folders;
use copal_sandbox::{SandboxCommand, SandboxEnv, SandboxRules, SandboxStdio};
use uuid::Uuid;

use super::Games;
use crate::ErrorKind;
use crate::feeds::emit_warning;
use crate::launcher::sandbox::SANDBOX_NAME;
use crate::state::{DirectoryInfo, Host, JavaVersion};
use ::instances::{InstanceLaunchContext, ModLoader, SandboxMode};

/// How much of a step's errors is kept: the end, where a Java program says why it stopped.
const MAX_ERRORS: u64 = 64 * 1024;

pub(super) struct StepRunner {
    env: SandboxEnv,
    java: PathBuf,
    directories: DirectoryInfo,
}

impl Games {
    /// What runs the steps of the instance's loader on `java`. An error when they need a sandbox
    /// and none works on this computer.
    pub(super) async fn step_runner(
        &self,
        context: &InstanceLaunchContext,
        java: &JavaVersion,
    ) -> crate::Result<StepRunner> {
        let java = dunce::canonicalize(&java.path)?;
        let runner = |env| StepRunner {
            env,
            java: java.clone(),
            directories: self.directories.clone(),
        };
        let reason = match &self.sandbox_env {
            Ok(env) => {
                let mut runner = runner(env.clone());
                // `javaw.exe` shows an error in a window, and waits until somebody closes it.
                let console = java.with_file_name("java.exe");
                if cfg!(windows) && console.is_file() {
                    runner.java = console;
                }
                match runner.check().await {
                    Ok(()) => return Ok(runner),
                    Err(error) => format!("{error:#}"),
                }
            }
            Err(reason) => reason.clone(),
        };
        let mode = match context.launch_overrides.sandbox.mode {
            Some(mode) => mode,
            None => self.hooks.sandbox_mode().await?,
        };
        let loader = context.applied_content_set.loader;
        allow_without_sandbox(self.host, mode, loader, &reason)?;
        let warning = format!(
            "The installer of {} runs without a sandbox, because: {reason}",
            loader.display_name()
        );
        emit_warning(&self.feeds, &warning).await?;
        Ok(runner(SandboxEnv::noop()))
    }
}

/// An error, unless the steps of `loader` may run without a sandbox, which fails because of
/// `reason`.
fn allow_without_sandbox(
    host: Host,
    mode: SandboxMode,
    loader: ModLoader,
    reason: &str,
) -> crate::Result<()> {
    let (computer, what_to_do) = match host {
        Host::App if mode == SandboxMode::Never => return Ok(()),
        Host::App => (
            "this computer",
            "You can turn off sandboxing to install it without.",
        ),
        Host::Core => (
            "the computer of the Core",
            "Run \"core-cli doctor\" there to see what to do.",
        ),
    };
    let loader = loader.display_name();
    bail!(ErrorKind::LauncherError(format!(
        "{loader} can't be installed, because its installer has to run in the sandbox and that does not work on {computer}. {what_to_do} What went wrong: {reason}"
    )))
}

impl StepRunner {
    /// Starts Java in the sandbox once, so that a step which fails later is not taken for a sandbox
    /// that does not work.
    async fn check(&self) -> crate::Result<()> {
        let work = self.directories.loader_installs_dir();
        let libraries = self.directories.libraries_dir();
        tokio::fs::create_dir_all(&work).await?;
        tokio::fs::create_dir_all(&libraries).await?;
        let folder = tempfile::tempdir_in(dunce::canonicalize(work)?)?;
        let command = self.command(StepProgram {
            args: vec!["-version".to_owned()],
            reads: vec![dunce::canonicalize(libraries)?],
            folder: folder.path().to_owned(),
        })?;
        self.env.check(command).await
    }

    async fn start(&self, step: StepProgram) -> crate::Result<Ended> {
        // Not a pipe: on macOS a program that a step leaves running could keep one open forever.
        let errors =
            tempfile::tempfile_in(self.directories.loader_installs_dir())?;
        let mut command = self.command(step)?;
        command.stderr = SandboxStdio::File(errors.try_clone()?);
        let status = self.env.spawn(command).await?.wait().await?;
        Ok(Ended {
            success: status.success(),
            errors: read_end(errors)?,
        })
    }

    fn command(&self, step: StepProgram) -> crate::Result<SandboxCommand> {
        let mut command = SandboxCommand::default();
        command.executable = self.java.clone();
        command.args = step.args.into_iter().map(Into::into).collect();
        command.read_write_paths = vec![step.folder.clone()];
        command.shared_read_only_paths = step.reads;
        command.shared_read_only_paths.extend(java_folders(
            java_home(&self.java)?,
            &command.read_write_paths,
        ));
        // A new name each time, so that no step prepares it for the next one.
        command.private_dir =
            step.folder.join(format!("private-{}", Uuid::new_v4()));
        command.working_directory = Some(step.folder.clone());
        // On Windows, it can still connect to our other sandboxes.
        command.rules = SandboxRules {
            internet: false,
            this_computer: false,
            ..SandboxRules::server()
        };
        command.is_jvm = true;
        command.die_with_parent = true;
        command.stdout = SandboxStdio::Null;
        // No two installs share a folder, so none reaches what another one makes.
        let name = step.folder.file_name().unwrap_or_default();
        let label = format!("loader-install-{}", name.to_string_lossy());
        command.label = label.into();
        command.app_container_name = SANDBOX_NAME.into();
        command.app_container_description = "Sandbox for Minecraft".into();
        command.may_elevate = false;
        #[cfg(windows)]
        crate::launcher::repair::repair_for(
            &mut command,
            &self.directories,
            step.folder,
        );
        Ok(command)
    }
}

impl RunsSteps for StepRunner {
    async fn run(&self, step: StepProgram) -> Result<Ended, BoxError> {
        Ok(self.start(step).await?)
    }
}

fn java_home(java: &Path) -> anyhow::Result<&Path> {
    java.parent()
        .and_then(Path::parent)
        .with_context(|| format!("{} is in no folder", java.display()))
}

fn read_end(mut errors: File) -> io::Result<String> {
    let size = errors.seek(SeekFrom::End(0))?;
    errors.seek(SeekFrom::Start(size.saturating_sub(MAX_ERRORS)))?;
    let mut end = Vec::new();
    // What still runs could go on writing.
    errors.take(MAX_ERRORS).read_to_end(&mut end)?;
    Ok(String::from_utf8_lossy(&end).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_person_who_wants_no_sandbox_installs_without_one() {
        let allowed = |host, mode| {
            allow_without_sandbox(host, mode, ModLoader::Forge, "no bwrap")
        };
        allowed(Host::App, SandboxMode::Never).unwrap();
        for (host, mode) in [
            (Host::App, SandboxMode::Always),
            (Host::App, SandboxMode::Unrecognized),
            (Host::Core, SandboxMode::Always),
            (Host::Core, SandboxMode::Never),
        ] {
            let error = allowed(host, mode).unwrap_err().to_string();
            assert!(error.contains("Forge can't be installed"), "{error}");
            assert!(error.contains("no bwrap"), "{error}");
        }
    }

    #[tokio::test]
    async fn a_step_reaches_java_what_it_reads_and_its_own_folder() {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let java = root.join("java/bin/java");
        std::fs::create_dir_all(java.parent().unwrap()).unwrap();
        std::fs::write(&java, "").unwrap();
        let elsewhere = root.join("etc");
        std::fs::create_dir(&elsewhere).unwrap();
        crate::state::tests::link_dir(
            &elsewhere,
            &root.join("java").join("conf"),
        );
        let directories = DirectoryInfo::init(
            root.join("data"),
            root.join("data/profiles"),
            None,
            None,
        )
        .await
        .unwrap();
        let runner = StepRunner {
            env: SandboxEnv::noop(),
            java,
            directories,
        };
        let step = |folder: &str| StepProgram {
            args: Vec::new(),
            reads: vec![root.join("libraries")],
            folder: root.join(folder),
        };
        let command = runner.command(step("a")).unwrap();
        let mut reads = command.shared_read_only_paths;
        reads.sort();
        assert_eq!(
            reads,
            [elsewhere, root.join("java"), root.join("libraries")]
        );
        assert!(command.read_only_paths.is_empty());
        assert_eq!(command.read_write_paths, [root.join("a")]);
        assert!(command.private_dir.starts_with(root.join("a")));
        assert!(!command.rules.internet && !command.rules.this_computer);
        assert!(!command.may_elevate);
        let other = runner.command(step("b")).unwrap();
        assert_ne!(command.label.as_os_str(), other.label.as_os_str());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_step_that_fails_says_why_at_the_end_of_its_errors() {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let directories = DirectoryInfo::init(
            root.clone(),
            root.join("profiles"),
            None,
            None,
        )
        .await
        .unwrap();
        let folder = directories.loader_installs_dir().join("step");
        std::fs::create_dir_all(&folder).unwrap();
        // Everything beside it is read, so not `/bin/sh` itself.
        let java = root.join("java/bin/java");
        std::fs::create_dir_all(java.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink("/bin/sh", &java).unwrap();
        let runner = StepRunner {
            env: SandboxEnv::noop(),
            java,
            directories,
        };
        // `cat` keeps the step's errors open until the test drops its end of the pipe.
        let pipe = root.join("pipe");
        let made = std::process::Command::new("mkfifo").arg(&pipe).status();
        assert!(made.unwrap().success());
        let _held = File::options().read(true).write(true).open(&pipe).unwrap();
        let script =
            r#"cat "$0" & head -c 100000 /dev/zero >&2; echo why >&2; exit 1"#;
        let ended = runner
            .start(StepProgram {
                args: vec![
                    "-c".to_owned(),
                    script.to_owned(),
                    pipe.to_str().unwrap().to_owned(),
                ],
                reads: Vec::new(),
                folder,
            })
            .await
            .unwrap();
        assert!(!ended.success);
        assert_eq!(ended.errors.len() as u64, MAX_ERRORS);
        assert!(ended.errors.ends_with("why\n"));
    }
}
