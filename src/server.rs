use std::{
    ffi::OsString,
    fmt::Write as _,
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::Duration,
};

use crate::{Error, Result, State, Stats, process::Process, remote::Remote};

static AGENT: &[u8] = include_bytes!("../agent/mcrun-agent.jar");

/// How to start a server. Its run folder is where mcrun keeps what it needs to find the server
/// again, and `output.log`, everything the server prints. Give each server its own.
pub struct Start {
    java: PathBuf,
    folder: PathBuf,
    run_folder: PathBuf,
    args: Vec<OsString>,
    idle_stop: Duration,
    force_stop: Duration,
}

impl Start {
    /// `folder` is the server's own, where it finds its world and `server.properties`.
    pub fn new(
        java: impl Into<PathBuf>,
        folder: impl Into<PathBuf>,
        run_folder: impl Into<PathBuf>,
    ) -> Self {
        Self {
            java: java.into(),
            folder: folder.into(),
            run_folder: run_folder.into(),
            args: Vec::new(),
            idle_stop: Duration::from_mins(10),
            force_stop: Duration::from_mins(5),
        }
    }

    /// Everything after `java`, such as `-Xmx4G -jar server.jar nogui`.
    pub fn args(mut self, args: impl IntoIterator<Item = impl Into<OsString>>) -> Self {
        self.args.extend(args.into_iter().map(Into::into));
        self
    }

    /// The server saves and stops when no program has been connected for this long, so one that
    /// everybody forgot about does not run forever. Zero turns it off. 10 minutes by default.
    pub fn idle_stop(mut self, after: Duration) -> Self {
        self.idle_stop = after;
        self
    }

    /// How long that stop may take before the server is ended without saving. 5 minutes by default.
    pub fn force_stop(mut self, after: Duration) -> Self {
        self.force_stop = after;
        self
    }

    pub fn start(self) -> Result<Server> {
        fs::create_dir_all(&self.run_folder)?;
        let run_folder = std::path::absolute(&self.run_folder)?;
        // Held until the process is recorded, so two starts at once cannot both see nothing running.
        let lock = File::create(run_folder.join("lock"))?;
        lock.lock()?;
        if Server::find(&run_folder)?.is_some() {
            return Err(Error::AlreadyRunning);
        }
        for stale in ["port", "process"] {
            remove(&run_folder.join(stale))?;
        }
        let agent = run_folder.join("mcrun-agent.jar");
        fs::write(&agent, AGENT)?;
        let mut settings = String::new();
        let _ = write!(
            settings,
            "password={}\nidle-stop-millis={}\nforce-stop-millis={}\n",
            random_password()?,
            self.idle_stop.as_millis(),
            self.force_stop.as_millis(),
        );
        write_private(&run_folder.join("agent.properties"), &settings)?;

        let mut option = OsString::from("-javaagent:");
        option.push(&agent);
        option.push("=");
        option.push(&run_folder);
        let output = File::create(run_folder.join("output.log"))?;
        let mut command = Command::new(&self.java);
        command
            .arg(option)
            .args(&self.args)
            .current_dir(&self.folder)
            .stdin(Stdio::null())
            .stdout(output.try_clone()?)
            .stderr(output);
        let mut child = spawn_detached(&mut command)?;
        let Some(process) = Process::running(child.id()) else {
            let status = child.wait()?;
            return Err(io::Error::other(format!("Java ended at once with {status}")).into());
        };
        fs::write(run_folder.join("process"), process.to_text())?;
        Ok(Server {
            run_folder,
            process,
            remote: None,
            child: Some(child),
        })
    }
}

/// A running server, started by this program or an earlier one. Dropping it leaves the server
/// running, but only an open connection holds off the idle stop, so keep it while you need it.
pub struct Server {
    run_folder: PathBuf,
    process: Process,
    remote: Option<Remote>,
    child: Option<Child>,
}

impl Server {
    /// The server running in `run_folder`, if there is one.
    pub fn find(run_folder: &Path) -> Result<Option<Self>> {
        let recorded = match fs::read_to_string(run_folder.join("process")) {
            Ok(text) => Process::from_text(&text),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        Ok(recorded.filter(Process::is_running).map(|process| Self {
            run_folder: run_folder.to_owned(),
            process,
            remote: None,
            child: None,
        }))
    }

    pub fn pid(&self) -> u32 {
        self.process.pid
    }

    /// Everything the server prints.
    pub fn output(&self) -> PathBuf {
        self.run_folder.join("output.log")
    }

    pub fn is_running(&mut self) -> bool {
        // On Unix an ended child stays listed until its parent asks.
        if let Some(child) = &mut self.child {
            let _ = child.try_wait();
        }
        self.process.is_running()
    }

    /// `None` while the server runs, and when an earlier program started it: then nobody can know.
    pub fn exit_code(&mut self) -> Option<i32> {
        self.child.as_mut()?.try_wait().ok()??.code()
    }

    /// Runs a console command, without the `/`, and returns Minecraft's answer.
    pub fn run(&mut self, command: &str) -> Result<String> {
        self.with_remote(|remote| remote.run(command, None))
    }

    /// Like [`run`](Self::run), giving up after `timeout`. A frozen server never answers.
    pub fn run_within(&mut self, command: &str, timeout: Duration) -> Result<String> {
        self.with_remote(|remote| remote.run(command, Some(timeout)))
    }

    pub fn state(&mut self) -> Result<State> {
        self.with_remote(Remote::state)
    }

    /// Who is online and how well the server keeps up. Also answers while the server is frozen, and
    /// asking costs it next to nothing, so ask as often as you like.
    pub fn stats(&mut self) -> Result<Stats> {
        self.with_remote(Remote::stats)
    }

    /// Asks the server to save and stop, and returns before it has. A server that is loading its
    /// world finishes that first.
    pub fn stop(&mut self) -> Result<()> {
        self.with_remote(Remote::stop)
    }

    /// Ends the server and everything it started at once, without saving.
    pub fn kill(&self) -> Result<()> {
        Ok(self.process.kill()?)
    }

    fn with_remote<T>(&mut self, ask: impl FnOnce(&mut Remote) -> Result<T>) -> Result<T> {
        if self.remote.is_none() {
            self.remote = Some(self.connect()?);
        }
        let result = ask(self.remote.as_mut().unwrap());
        // An answer may still be on its way, and would be taken for the next command's.
        if matches!(result, Err(Error::Io(_))) {
            self.remote = None;
        }
        result
    }

    /// [`Error::Unreachable`] until Java has loaded, which takes about a second.
    fn connect(&self) -> Result<Remote> {
        let read = |name| fs::read_to_string(self.run_folder.join(name)).ok();
        let port = read("port")
            .and_then(|port| port.parse().ok())
            .ok_or(Error::Unreachable)?;
        let settings = read("agent.properties").ok_or(Error::Unreachable)?;
        let password = settings
            .lines()
            .find_map(|line| line.strip_prefix("password="))
            .ok_or(Error::Unreachable)?;
        Remote::connect(port, password)
    }
}

fn remove(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

fn random_password() -> Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(io::Error::other)?;
    Ok(bytes.iter().fold(String::new(), |mut text, byte| {
        let _ = write!(text, "{byte:02x}");
        text
    }))
}

/// The password lets anyone on this computer run commands on the server.
fn write_private(path: &Path, content: &str) -> io::Result<()> {
    use std::io::Write as _;
    remove(path)?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)?.write_all(content.as_bytes())
}

/// Out of our console and process group, so closing or interrupting us does not reach the server.
#[cfg(unix)]
fn spawn_detached(command: &mut Command) -> io::Result<Child> {
    std::os::unix::process::CommandExt::process_group(command, 0).spawn()
}

/// Out of our console and process group, so closing or interrupting us does not reach the server.
#[cfg(windows)]
fn spawn_detached(command: &mut Command) -> io::Result<Child> {
    use std::os::windows::process::CommandExt;

    use windows_sys::Win32::{
        Foundation::{GetHandleInformation, HANDLE_FLAG_INHERIT, SetHandleInformation},
        System::{
            Console::{GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE},
            Threading::{CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW},
        },
    };

    // Windows hands a child every inheritable handle, even ones it does not use. If our own output
    // is a pipe, its reader would then wait for the server to end.
    // SAFETY: these calls accept any handle, and fail on one that is not valid.
    let ours: Vec<_> = [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE]
        .into_iter()
        .map(|which| unsafe { GetStdHandle(which) })
        .filter(|&handle| {
            let mut flags = 0;
            let known = unsafe { GetHandleInformation(handle, &raw mut flags) } != 0;
            known && flags & HANDLE_FLAG_INHERIT != 0
        })
        .collect();
    let inherit = |flag| {
        for &handle in &ours {
            // SAFETY: as above.
            unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, flag) };
        }
    };
    inherit(0);
    let child = command
        .creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW)
        .spawn();
    inherit(HANDLE_FLAG_INHERIT);
    child
}
