#![cfg_attr(
    test,
    allow(
        clippy::disallowed_methods,
        reason = "no crash cuts off a test's files"
    )
)]
#![doc = include_str!("../README.md")]
// Modrinth lints this crate on Linux only, and its Windows code does not pass Clippy.
#![cfg_attr(
    windows,
    allow(
        clippy::all,
        clippy::borrow_as_ptr,
        clippy::default_trait_access,
        clippy::redundant_clone
    )
)]
// A build without the backends leaves what only they call unused.
#![cfg_attr(not(feature = "os-sandbox"), allow(dead_code))]

pub mod api;
mod backend;
mod blocked;
mod command_line;
mod default_rules;
mod error;
pub mod helper;
mod local_programs;
pub mod minecraft;
mod path_access;
mod rules;
mod saved;
mod util;

use std::{
    collections::BTreeMap,
    io::{PipeReader, PipeWriter, Read},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use anyhow::Result;
use derive_more::Debug;
use futures::future::BoxFuture;

pub use backend::SandboxExitStatus;
#[cfg(windows)]
pub use backend::{KeptPorts, PortTaken, take_tcp, take_udp};
pub use blocked::{BlockedBy, BlockedProgram};
pub use error::{ForbiddenBy, SandboxError};
pub use local_programs::LocalPrograms;
pub use path_access::{PathPermission, PathRule};
pub use rules::{Requests, SandboxRules};
pub use saved::{ResumedSandbox, SavedSandbox};
pub use util::SandboxArg;

use crate::{
    backend::{SandboxChildOp, SandboxHandleOp, Surroundings},
    helper::MakeHelper,
};

/// Allows spawning processes in a sandboxed environment, configured by
/// [`SandboxCommand`].
///
/// A [`SandboxEnv`] is not aware of Minecraft, Java, the JVM, or any other
/// game-specific details - it only manages the actual process sandboxing.
/// See the [`minecraft`] module for how to set up a sandbox for a Minecraft
/// instance specifically.
#[derive(Debug, Clone)]
#[debug("{imp:?}")]
pub struct SandboxEnv {
    imp: Arc<dyn backend::SandboxEnv>,
}

impl SandboxEnv {
    /// Creates the environment and initializes the required resources to perform
    /// sandboxing.
    ///
    /// On most platforms, sandboxing is done using operating system primitives, in
    /// which case creating the environment will always succeed. On other platforms,
    /// sandboxing may require extra dependencies to be installed in the app
    /// environment - if those are not fulfilled, this returns [`Err`].
    ///
    /// # Backends
    ///
    /// ## Windows
    ///
    /// Uses the Windows [AppContainer] API for isolating the process from the host.
    ///
    /// ## macOS
    ///
    /// Uses macOS [Seatbelt] API.
    ///
    /// ## Linux
    ///
    /// Inside a Flatpak environment, this uses the [`org.freedesktop.portal.Flatpak`]
    /// portal for spawning processes via the D-Bus session bus.
    ///
    /// Outside of a Flatpak environment, this uses the [Bubblewrap] sandboxing
    /// tool via the command line (`bwrap` must be installed on the user's machine).
    ///
    /// # Helper command
    ///
    /// This uses [`helper::make_default`] to create the helper command. If you
    /// need to customize how the helper process is launched, use
    /// [`SandboxEnv::with_helper`].
    ///
    /// Call [`helper::run_default`] near the start of the executable, before
    /// creating a sandbox environment. See [`helper`] for details.
    ///
    /// # Errors
    ///
    /// Errors if the implementation cannot set up sandboxing.
    ///
    /// [AppContainer]: https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation
    /// [Seatbelt]: https://theapplewiki.com/wiki/Dev:Seatbelt
    /// [`org.freedesktop.portal.Flatpak`]: https://docs.flatpak.org/en/latest/libflatpak-api-reference.html#gdbus-org.freedesktop.portal.Flatpak
    /// [Bubblewrap]: https://github.com/containers/bubblewrap
    pub async fn new() -> Result<Self> {
        Self::with_helper(helper::make_default).await
    }

    /// Creates the environment and initializes the required resources to perform
    /// sandboxing, passing a custom function to make the helper command.
    ///
    /// See [`SandboxEnv::new`] for more details.
    ///
    /// `make_helper` must create a command whose process calls
    /// [`helper::run_default`] during startup. See [`helper`] for details.
    pub async fn with_helper(make_helper: MakeHelper) -> Result<Self> {
        Self::create(make_helper, Surroundings::Desktop).await
    }

    /// For a program that runs where no desktop is, such as a service. With Bubblewrap, its sandboxes
    /// can't have [`SandboxRules::desktop`].
    ///
    /// `bubblewrap` is the path of the Bubblewrap to use, `None` for the one in `PATH`. Only Linux
    /// needs one. Some systems let only a program at a path that an administrator chose make a sandbox.
    ///
    /// # Errors
    ///
    /// [`SandboxError::NoBubblewrap`], and the same as [`SandboxEnv::new`].
    pub async fn without_desktop(bubblewrap: Option<PathBuf>) -> Result<Self> {
        let surroundings = Surroundings::NoDesktop { bubblewrap };
        Self::create(helper::make_default, surroundings).await
    }

    async fn create(
        make_helper: MakeHelper,
        surroundings: Surroundings,
    ) -> Result<Self> {
        let imp = backend::create_env(make_helper, surroundings).await?;
        Ok(Self {
            imp: Arc::from(imp),
        })
    }

    /// Creates a [`SandboxEnv`] which performs no real sandboxing.
    ///
    /// This may be used to retain the safe API surface whether you're creating
    /// a sandboxed or unsandboxed instance.
    #[must_use]
    pub fn noop() -> Self {
        Self {
            imp: Arc::new(backend::noop::NoSandbox),
        }
    }

    /// Spawn a sandboxed process and get a [`SandboxChild`] handle to it.
    ///
    /// This function is analogous to [`std::process::Command::spawn`], but
    /// handles the complexity of sandboxing for you. See [`SandboxCommand`] on
    /// what you can configure, such as what program to run, and what files are
    /// exposed in the sandbox.
    pub async fn spawn(&self, command: SandboxCommand) -> Result<SandboxChild> {
        self.imp.spawn(command).await
    }

    /// Runs `command` to its end, to see whether sandboxes work here. Use a program that ends at once,
    /// such as `java -version`, with the rules and paths of what you want to start. Never asks for an
    /// administrator, and ends the program after a minute. Another account can get another answer.
    ///
    /// # Errors
    ///
    /// [`SandboxError::Forbidden`] or [`SandboxError::ProgramFailed`], and everything that
    /// [`spawn`](Self::spawn) can fail with.
    pub async fn check(&self, mut command: SandboxCommand) -> Result<()> {
        command.stdin = SandboxStdio::Null;
        command.stdout = SandboxStdio::Null;
        command.stderr = SandboxStdio::Pipe;
        command.die_with_parent = true;
        command.may_elevate = false;
        let mut child = self.spawn(command).await?;
        let stderr = child.stderr.take();
        let (tell, told) = tokio::sync::oneshot::channel();
        // Something that the program started can keep this open for longer than it runs itself. A
        // thread of tokio would then keep us from ending.
        std::thread::spawn(move || {
            let mut output = Vec::new();
            _ = stderr.map(|mut it| it.read_to_end(&mut output));
            _ = tell.send(output);
        });
        let limit = Duration::from_secs(60);
        let (status, too_slow) =
            match tokio::time::timeout(limit, child.wait()).await {
                Ok(status) => (status?, false),
                Err(_) => {
                    child.kill().await?;
                    (child.wait().await?, true)
                }
            };
        if status.success() && !too_slow {
            return Ok(());
        }
        let told = tokio::time::timeout(Duration::from_secs(1), told).await;
        let output = told.ok().and_then(Result::ok).unwrap_or_default();
        let mut output = String::from_utf8_lossy(&output).trim().to_owned();
        if too_slow {
            output.push_str(" (ended by us, as it ran for a minute)");
        }
        Err(match self.imp.forbidden_by(&output) {
            Some(by) => SandboxError::Forbidden { by, output },
            None => SandboxError::ProgramFailed { status, output },
        }
        .into())
    }

    /// Takes away what sandboxes with this name can do in `folder` and everything inside, also what
    /// [`keep_access`](SandboxCommand::keep_access) left there. Only Windows leaves something.
    ///
    /// For a folder that no sandbox uses any more. Also for one that was copied out of a kept folder
    /// with its permissions, or moved out of it, before anything else uses it: until this, or until
    /// another sandbox starts that keeps it, the old sandbox can still use it. A plain copy doesn't
    /// take permissions along, and a deleted folder needs nothing.
    ///
    /// # Errors
    ///
    /// Takes nothing away while a sandbox that was given the folder runs, or when it is inside of a
    /// folder that a sandbox keeps. Also errors, after it did the rest, when the permissions of a file
    /// can't be changed.
    pub async fn take_back_access(
        &self,
        name: &str,
        folder: &Path,
    ) -> Result<()> {
        self.imp.take_back_access(name.as_ref(), folder).await
    }
}

/// Configuration for launching a sandboxed process using [`SandboxEnv::spawn`].
///
/// This is a low-level configuration struct which is not aware of Minecraft,
/// Java, etc. If launching a Minecraft client, first create a command using
/// [`minecraft::setup_minecraft_command`], then customize it to your needs.
///
/// # Implementation notes
///
/// - Graphics and audio devices will always be passed to the child process when
///   possible.
/// - On Linux, you aren't allowed to mount any paths from the host under `/tmp`
///   since Flatpak doesn't support mounting those files. This applies to both
///   Bubblewrap and Flatpak, so your code stays portable across backends.
#[non_exhaustive]
pub struct SandboxCommand {
    /// Path to the executable to run.
    pub executable: PathBuf,
    /// Arguments passed to the executable.
    pub args: Vec<SandboxArg>,
    /// When spawning a process, ensure that each of these paths exists as a
    /// directory on the host, automatically creating all parent directories.
    pub ensure_dirs_exist: Vec<PathBuf>,
    /// Host paths mounted read-only at the same path in the sandbox.
    pub read_only_paths: Vec<PathBuf>,
    /// Read-only host paths that hold nothing private, such as the Java runtime and
    /// the game's own files. On Windows every sandbox with the same
    /// [`app_container_name`] can then read them, which saves taking access back
    /// from thousands of files each time another one starts.
    ///
    /// [`app_container_name`]: Self::app_container_name
    pub shared_read_only_paths: Vec<PathBuf>,
    /// Host paths mounted read-write at the same path in the sandbox.
    pub read_write_paths: Vec<PathBuf>,
    /// (Windows and Flatpak only) Directory for the program's own home, app data and temporary
    /// files, and for its [`secret_options`](Self::secret_options). Created if missing, and has to be
    /// this sandbox's alone.
    pub private_dir: PathBuf,
    /// (Windows only) Where a copy of [the helper](helper) goes, which looks after the connections to
    /// this computer and keeps what [`SavedSandbox::kill`] needs, until the sandbox ends. Other programs
    /// in it are deleted, and the sandbox may not write there. Without it, a sandbox starts without
    /// [`SandboxRules::this_computer`], and can keep a later run of this program from ending it.
    pub helper_dir: PathBuf,
    /// (Windows only) Programs that [`SandboxRules::this_computer`] does not open, wherever they listen,
    /// such as the launcher itself.
    pub closed_programs: Vec<PathBuf>,
    /// (Windows only) Where the programs on this computer go that Java asked for and did not get,
    /// for [`BlockedProgram::load`]. Each start empties it, and it keeps only so many. It needs a
    /// [`helper_dir`](Self::helper_dir), and the sandbox may not write to its folder.
    pub blocked_file: Option<PathBuf>,
    /// What it may do besides that.
    pub rules: SandboxRules,
    /// What directory the executable is ran from.
    pub working_directory: Option<PathBuf>,
    /// Environment variables explicitly set in the sandbox.
    ///
    /// These take precedence over passthrough variables with the same name.
    pub extra_environment: BTreeMap<SandboxArg, SandboxArg>,
    /// Programs on this computer that the sandbox may connect to.
    pub local_programs: LocalPrograms,
    /// Whether the program to run is a Java virtual machine.
    ///
    /// If set, performs some extra platform-specific setup to get the JVM to
    /// work.
    pub is_jvm: bool,
    /// How many of the last [`args`](Self::args) are the main class of Java and what it gets. They are
    /// kept off the command line like [`secret_options`](Self::secret_options), but on Linux and macOS a
    /// sandbox without [`local_programs`](Self::local_programs) has them there.
    pub java_main_args: usize,
    /// Options for Java that no other program may see, all of them `-D`. They are in a file that only
    /// this sandbox can read, until it ends. Our Java agent reads it, so on Linux and macOS this needs
    /// [`local_programs`](Self::local_programs).
    pub secret_options: Vec<SandboxArg>,
    /// Where that file goes without a sandbox. No sandbox may have access to this folder.
    /// `CommandLine.java` deletes the file as soon as it has read it.
    pub secrets_dir: PathBuf,
    /// Whether the spawned child should terminate when the parent process
    /// terminates. macOS has nothing for this, so there it runs on.
    pub die_with_parent: bool,
    /// (Windows only) How many bytes of memory everything in the sandbox may use together. What
    /// asks for more does not get it, and Java ends by that. It needs more than its heap.
    pub memory_limit: Option<u64>,
    /// Default io behaviour for stdin.
    pub stdin: SandboxStdio,
    /// Default io behaviour for stdout.
    pub stdout: SandboxStdio,
    /// Default io behaviour for stderr.
    pub stderr: SandboxStdio,
    /// (Windows only) Which sandbox this is, such as the ID of the instance.
    /// Processes with a different label can't open each other or each other's paths. Upper and lower
    /// case are the same label.
    pub label: SandboxArg,
    /// (Windows only) Whether an administrator may be asked to let the sandbox read a shared folder
    /// that belongs to an administrator. Windows then shows a prompt. After a no, every start that needs it fails with
    /// [`SandboxError::ElevationRefused`] until this program restarts.
    pub may_elevate: bool,
    /// (Windows only) The launcher's own folders. The start fails with
    /// [`SandboxError::Unreachable`] when a file in them can't be given to the sandbox, because its
    /// permissions belong to someone else. Elsewhere such a file just stays closed.
    ///
    /// A file in here that turned inheriting off inherits its folder's permissions again, so never
    /// name a folder that a person chose, such as their documents.
    pub must_reach: Vec<PathBuf>,
    /// (Windows only) Which of the paths above belong to this sandbox alone, such as the folder of a
    /// server. It keeps its access to them after it has ended. So the next start only looks for files
    /// that came without it, where it would otherwise change the permissions of every file again.
    ///
    /// Only this label can use what is kept, and only as long as the same folder is at the same path.
    /// Each start takes away what other sandboxes could do in there. What is copied out of it with its
    /// permissions, or moved out of it, stays open to this one until
    /// [`SandboxEnv::take_back_access`] closes it.
    pub keep_access: Vec<PathBuf>,
    /// (Windows only) Puts other files in place of those that would make the start fail with
    /// [`SandboxError::Unreachable`]. Then the start is tried again. It gets a folder without what is
    /// in it, because Windows looks in there only once the folder is good.
    pub repair: Option<Repair>,
    /// (Windows only) Stable, machine-facing identifier for the [AppContainer]
    /// which this process runs in.
    ///
    /// Has no default, so that no two launchers share one by accident. Use the same one
    /// for everything a launcher starts. Sandboxes with different ones can't connect to
    /// each other on this computer.
    ///
    /// Must remain stable and unique, and may be displayed to users, but don't
    /// treat it as a localized string.
    ///
    /// [AppContainer]: https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation
    pub app_container_name: SandboxArg,
    /// (Windows only) Human-friendly description of the [AppContainer] which
    /// this process runs in.
    ///
    /// [AppContainer]: https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation
    pub app_container_description: SandboxArg,
    /// Vec of callbacks to be run when the process starts
    pub on_start: Vec<Box<dyn FnOnce(&mut SandboxChild) + Send + Sync>>,
    /// Vec of callbacks to be run when the process terminates or is dropped
    pub on_finish: Vec<Box<dyn FnOnce() + Send + Sync>>,
}

impl Default for SandboxCommand {
    fn default() -> Self {
        Self {
            executable: PathBuf::new(),
            args: Vec::new(),
            ensure_dirs_exist: Vec::new(),
            read_only_paths: Vec::new(),
            shared_read_only_paths: Vec::new(),
            read_write_paths: Vec::new(),
            private_dir: PathBuf::new(),
            helper_dir: PathBuf::new(),
            closed_programs: Vec::new(),
            blocked_file: None,
            rules: SandboxRules::default(),
            working_directory: None,
            extra_environment: BTreeMap::new(),
            local_programs: LocalPrograms::default(),
            is_jvm: false,
            java_main_args: 0,
            secret_options: Vec::new(),
            secrets_dir: PathBuf::new(),
            die_with_parent: false,
            memory_limit: None,
            stdin: SandboxStdio::Null,
            stdout: SandboxStdio::Inherit,
            stderr: SandboxStdio::Inherit,
            label: SandboxArg::default(),
            may_elevate: true,
            must_reach: Vec::new(),
            keep_access: Vec::new(),
            repair: None,
            app_container_name: SandboxArg::default(),
            app_container_description: SandboxArg::default(),
            on_start: Vec::new(),
            on_finish: Vec::new(),
        }
    }
}

impl SandboxCommand {
    /// (Windows only) The SID that only sandboxes with its [`label`](Self::label) have, such as for a
    /// pipe that no other one may open.
    #[cfg(windows)]
    pub fn sid(&self) -> Result<String> {
        backend::sid(self)
    }
}

/// See [`SandboxCommand::repair`].
pub type Repair =
    Box<dyn Fn(Vec<PathBuf>) -> BoxFuture<'static, Result<()>> + Send + Sync>;

/// Describes what to do with a standard I/O stream for a child process when
/// assigned to the [`stdin`], [`stdout`], and [`stderr`] fields of
/// [`SandboxCommand`].
///
/// This is analogous to [`std::process::Stdio`].
///
/// [`stdin`]: SandboxCommand::stdin
/// [`stdout`]: SandboxCommand::stdout
/// [`stderr`]: SandboxCommand::stderr
#[derive(Debug)]
pub enum SandboxStdio {
    Null,
    Inherit,
    Pipe,
    /// The sandbox can use it without a rule for it. On Linux it can also read and change all of it,
    /// however it was opened.
    File(std::fs::File),
}

/// Handle to a child process created by [`SandboxEnv::spawn`].
///
/// This is analogous to [`std::process::Child`], but because operating systems
/// expose different capabilities for child processes depending on how they're
/// spawned, this type is more limited in what you can do with it.
#[derive(Debug)]
#[debug("{imp:?}")]
pub struct SandboxChild {
    /// Handle for writing to the child's standard input (stdin).
    ///
    /// Analogous to [`std::process::Child::stdin`].
    pub stdin: Option<PipeWriter>,
    /// Handle for reading from the child's standard output (stdout).
    ///
    /// Analogous to [`std::process::Child::stdout`].
    pub stdout: Option<PipeReader>,
    /// Handle for reading from the child's standard error (stderr).
    ///
    /// Analogous to [`std::process::Child::stderr`].
    pub stderr: Option<PipeReader>,
    on_finish: Vec<Box<dyn FnOnce() + Send + Sync>>,
    /// What to delete once it has ended.
    leftovers: Vec<PathBuf>,
    saved: Option<SavedSandbox>,
    handle: backend::SandboxHandle,
    imp: backend::SandboxChild,
}

impl SandboxChild {
    /// The process id, until it has ended. In Bubblewrap it is that of the first process inside, whose
    /// end is the end of the whole sandbox. In a Flatpak only the portal that started it knows it.
    ///
    /// On Unix, except in a Flatpak, it leads a process group, in Bubblewrap from a few milliseconds
    /// after the start.
    pub fn id(&self) -> Option<u32> {
        SandboxChildOp::id(&self.imp)
    }

    /// What to keep, so that another run of this program can look after it.
    ///
    /// `None` when it ends together with this one: with
    /// [`die_with_parent`](SandboxCommand::die_with_parent), except on macOS, and always in a Flatpak.
    /// Also without a real sandbox.
    pub fn saved(&self) -> Option<&SavedSandbox> {
        self.saved.as_ref()
    }

    /// Add a callback to be run when the process finishes or the struct is dropped
    /// Requires one of the kill/wait/try_wait/etc. methods to be called
    pub fn run_on_finish(
        &mut self,
        on_finish: Box<dyn FnOnce() + Send + Sync>,
    ) {
        self.on_finish.push(on_finish);
    }

    /// Attempts to collect the exit status of the child if it has already
    /// exited.
    ///
    /// This is analogous to [`std::process::Child::try_wait`].
    pub fn try_wait(&mut self) -> Result<Option<SandboxExitStatus>> {
        let res = SandboxChildOp::try_wait(&mut self.imp);
        if matches!(res, Ok(Some(_))) {
            self.ended();
        }
        res
    }

    /// Waits for the child to exit completely, returning the status that it
    /// exited with. This function will continue to have the same return value
    /// after it has been called at least once.
    ///
    /// This is analogous to [`std::process::Child::wait`].
    ///
    /// # Cancel safety
    ///
    /// This function is cancel safe.
    pub async fn wait(&mut self) -> Result<SandboxExitStatus> {
        let res = SandboxChildOp::wait(&mut self.imp).await;
        if res.is_ok() {
            self.ended();
        }
        res
    }

    /// Forces the child process to exit. If the child has already exited, `Ok(())`
    /// is returned. Call [`wait`](Self::wait) after it, which deletes what the sandbox leaves behind.
    ///
    /// This is analogous to [`std::process::Child::kill`].
    pub async fn kill(&mut self) -> Result<()> {
        let res = SandboxChildOp::kill(&mut self.imp).await;
        self.finish();
        res
    }

    /// Returns a handle for managing which files the child can access.
    pub fn get_sandbox_handle(&self) -> SandboxHandle {
        SandboxHandle {
            imp: self.handle.clone(),
        }
    }

    fn ended(&mut self) {
        self.finish();
        saved::remove(&std::mem::take(&mut self.leftovers));
    }

    fn finish(&mut self) {
        for on_finish in self.on_finish.drain(..) {
            (on_finish)();
        }
    }
}

impl Drop for SandboxChild {
    fn drop(&mut self) {
        if self.saved.is_some() {
            // It may run on, and still use what it would leave behind.
            self.finish();
        } else {
            self.ended();
        }
    }
}

/// Where a path exposed by [`SandboxHandle::expose_path`] is inside of the sandbox.
#[derive(Clone, Debug)]
pub enum ExposedPath {
    /// The path is the same inside of the sandbox.
    Direct,
    /// The path is only accessible using this other path.
    Proxied(PathBuf),
}

/// Handle for managing which files a running [`SandboxChild`] can access.
#[derive(Clone, Debug)]
pub struct SandboxHandle {
    imp: backend::SandboxHandle,
}

impl SandboxHandle {
    /// Gives the sandbox access to a host path, such as a file selected by the user.
    ///
    /// The sandbox may only be given read access if [`SandboxCommand::rules`]
    /// blocks writing to the path. On Windows, if the path doesn't exist and it can
    /// be written to, this creates an empty file.
    ///
    /// # Errors
    ///
    /// Errors if the path is blocked by [`SandboxCommand::rules`], or if the
    /// backend can't expose paths after the sandbox has started. Bubblewrap can only with
    /// [`SandboxRules::desktop`].
    pub fn expose_path(
        &self,
        path: &Path,
        permission: PathPermission,
    ) -> anyhow::Result<ExposedPath> {
        self.imp.expose_path(path, permission)
    }

    /// Whether the sandbox already has read access to a path.
    pub fn is_path_readable(&self, path: &Path) -> bool {
        self.imp.is_path_readable(path)
    }

    /// Whether the sandbox already has write access to a path.
    pub fn is_path_writable(&self, path: &Path) -> bool {
        self.imp.is_path_writable(path)
    }

    /// Whether a path given by the sandboxed process shouldn't be accessed on its
    /// behalf.
    pub fn is_path_risky_or_blocked(&self, path: &Path) -> bool {
        path_access::is_risky_path(path) || self.imp.is_path_blocked(path)
    }
}
