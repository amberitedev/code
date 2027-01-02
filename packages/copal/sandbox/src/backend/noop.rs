use std::{
    io::{PipeReader, PipeWriter},
    path::Path,
    process::Stdio,
};

use anyhow::{Context, Result, anyhow, ensure};
use async_trait::async_trait;
use uuid::Uuid;
#[cfg(windows)]
use windows::Win32::System::Threading::CREATE_NO_WINDOW;

use crate::{
    SandboxCommand, SandboxExitStatus, SandboxStdio,
    backend::{
        Backend, ExposedPath, SandboxChildOp, SandboxEnv, SandboxHandleOp,
    },
    path_access::PathPermission,
};

use super::SandboxHandle;

#[derive(Debug)]
pub struct NoSandbox;

#[async_trait]
impl Backend for NoSandbox {
    async fn init(
        _make_helper: crate::helper::MakeHelper,
    ) -> Result<Box<dyn SandboxEnv>> {
        Ok(Box::new(Self))
    }
}

#[async_trait]
impl SandboxEnv for NoSandbox {
    async fn spawn(
        &self,
        command: SandboxCommand,
    ) -> Result<crate::SandboxChild> {
        spawn(command).await
    }
}

async fn spawn(mut command: SandboxCommand) -> Result<crate::SandboxChild> {
    for directory in &command.ensure_dirs_exist {
        tokio::fs::create_dir_all(directory)
            .await
            .with_context(|| anyhow!("creating directory {directory:?}"))?;
    }

    let file = command.secrets_dir.join(Uuid::now_v7().to_string());
    let secrets = command
        .hide_secrets(&file, |file| {
            ensure!(file.is_absolute(), "a program needs a `secrets_dir`");
            std::fs::create_dir_all(file.parent().unwrap_or(file))?;
            super::create_private(file)
        })
        .context("writing what Java starts with")?;
    // Java deletes it itself, unless it never got to read it
    command.on_finish.push(Box::new(move || drop(secrets)));

    let environment = command.take_environment();
    let mut builder = tokio::process::Command::new(&command.executable);
    builder.args(command.args.iter().map(|arg| arg.as_os_str()));
    builder.env_clear();
    #[cfg(unix)]
    builder.process_group(0);
    // Or `java.exe` would open a window for its output.
    #[cfg(windows)]
    builder.creation_flags(CREATE_NO_WINDOW.0);
    builder.envs(
        environment
            .iter()
            .map(|(key, value)| (key.as_os_str(), value.as_os_str())),
    );
    if let Some(directory) = command.working_directory {
        builder.current_dir(directory);
    }

    let (stdin, stdin_writer) = input_stdio(command.stdin)?;
    let (stdout, stdout_reader) = output_stdio(command.stdout)?;
    let (stderr, stderr_reader) = output_stdio(command.stderr)?;
    builder.stdin(stdin).stdout(stdout).stderr(stderr);
    let child = builder.spawn().context("spawning unsandboxed process")?;
    // Command retains the child-side pipe handles after spawning.
    drop(builder);

    let mut child = crate::SandboxChild {
        stdin: stdin_writer,
        stdout: stdout_reader,
        stderr: stderr_reader,
        on_finish: command.on_finish,
        leftovers: Vec::new(),
        saved: None,
        handle: SandboxHandle::Noop(NoopSandboxHandle),
        imp: super::SandboxChild::Noop(StdChild { child }),
    };

    for on_start in command.on_start {
        (on_start)(&mut child);
    }

    Ok(child)
}

fn input_stdio(mode: SandboxStdio) -> Result<(Stdio, Option<PipeWriter>)> {
    match mode {
        SandboxStdio::Null => Ok((Stdio::null(), None)),
        SandboxStdio::Inherit => Ok((Stdio::inherit(), None)),
        SandboxStdio::Pipe => {
            let (reader, writer) =
                std::io::pipe().context("creating unsandboxed stdin pipe")?;
            Ok((reader.into(), Some(writer)))
        }
        SandboxStdio::File(file) => Ok((file.into(), None)),
    }
}

fn output_stdio(mode: SandboxStdio) -> Result<(Stdio, Option<PipeReader>)> {
    match mode {
        SandboxStdio::Null => Ok((Stdio::null(), None)),
        SandboxStdio::Inherit => Ok((Stdio::inherit(), None)),
        SandboxStdio::Pipe => {
            let (reader, writer) =
                std::io::pipe().context("creating unsandboxed output pipe")?;
            Ok((writer.into(), Some(reader)))
        }
        SandboxStdio::File(file) => Ok((file.into(), None)),
    }
}

#[derive(Debug)]
pub struct StdChild {
    child: tokio::process::Child,
}

#[async_trait]
impl SandboxChildOp for StdChild {
    fn id(&self) -> Option<u32> {
        self.child.id()
    }

    fn try_wait(&mut self) -> Result<Option<SandboxExitStatus>> {
        self.child
            .try_wait()
            .map(|status| status.map(sandbox_exit_status))
            .context("checking unsandboxed child status")
    }

    async fn wait(&mut self) -> Result<SandboxExitStatus> {
        self.child
            .wait()
            .await
            .map(sandbox_exit_status)
            .context("waiting for unsandboxed child")
    }

    async fn kill(&mut self) -> Result<()> {
        if self.child.try_wait()?.is_some() {
            return Ok(());
        }
        self.child.kill().await.context("killing unsandboxed child")
    }
}

fn sandbox_exit_status(status: std::process::ExitStatus) -> SandboxExitStatus {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;

        SandboxExitStatus {
            imp: super::unix::UnixSandboxExitStatus(status.into_raw()),
        }
    }
    #[cfg(windows)]
    {
        SandboxExitStatus {
            imp: super::windows::WindowsSandboxExitStatus(
                status
                    .code()
                    .expect("Windows exit status always has a code")
                    as u32,
            ),
        }
    }
}

#[derive(Clone, Debug)]
pub struct NoopSandboxHandle;

impl SandboxHandleOp for NoopSandboxHandle {
    fn expose_path(
        &self,
        _path: &Path,
        _permission: PathPermission,
    ) -> anyhow::Result<ExposedPath> {
        Ok(ExposedPath::Direct)
    }

    fn is_path_readable(&self, _path: &Path) -> bool {
        true
    }

    fn is_path_writable(&self, _path: &Path) -> bool {
        true
    }

    fn is_path_blocked(&self, _path: &Path) -> bool {
        false
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::io::{Read, Write};

    use super::*;

    fn command(script: &'static str) -> SandboxCommand {
        SandboxCommand {
            executable: "/bin/sh".into(),
            args: vec!["-c".into(), script.into()],
            stdin: SandboxStdio::Pipe,
            stdout: SandboxStdio::Pipe,
            stderr: SandboxStdio::Pipe,
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn forwards_pipes_and_environment() -> Result<()> {
        let mut command = command(
            "IFS= read -r line; printf '%s:%s' \"$TEST_VALUE\" \"$line\"; printf error >&2; exit 7",
        );
        command
            .extra_environment
            .insert("TEST_VALUE".into(), "value".into());
        let mut child = NoSandbox.spawn(command).await?;
        assert!(child.id().is_some());
        child.stdin.take().unwrap().write_all(b"input\n")?;
        let status = child.wait().await?;
        assert_eq!(status.code(), Some(7));
        assert!(!status.success());
        assert_eq!(child.wait().await?.code(), Some(7));
        assert_eq!(child.try_wait()?.unwrap().code(), Some(7));
        child.kill().await?;
        let mut stdout = String::new();
        child.stdout.take().unwrap().read_to_string(&mut stdout)?;
        assert_eq!(stdout, "value:input");
        let mut stderr = String::new();
        child.stderr.take().unwrap().read_to_string(&mut stderr)?;
        assert_eq!(stderr, "error");
        Ok(())
    }

    #[tokio::test]
    async fn kills_running_child() -> Result<()> {
        let mut child = NoSandbox.spawn(command("while :; do :; done")).await?;
        assert!(child.try_wait()?.is_none());
        child.kill().await?;
        assert!(!child.wait().await?.success());
        child.kill().await?;
        Ok(())
    }

    #[tokio::test]
    async fn reports_spawn_failure() {
        let mut command = command("");
        command.executable = "/nonexistent/modrinth-sandbox-noop".into();
        assert!(NoSandbox.spawn(command).await.is_err());
    }
}
