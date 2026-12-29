use std::{
    ffi::OsString,
    fmt::Write as _,
    fs::{self, File},
    io::{self, Write as _},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::Duration,
};

use crate::{
    End, RemoteError, State, Stats,
    end::{JAVA_CRASH, LEFTOVERS},
    files::{blocking, create_new, found, lock, read_plain, remove},
    output::OUTPUT,
    process::Process,
    remote::{Remote, most},
};

static AGENT: &[u8] = include_bytes!("../agent/copal-run-agent.jar");

/// Java would print in the language of the computer, and turn other letters into question marks. The
/// last two are for Java 17 and older.
const UTF_8: [&str; 5] = [
    "-Dfile.encoding=UTF-8",
    "-Dstdout.encoding=UTF-8",
    "-Dstderr.encoding=UTF-8",
    "-Dsun.stdout.encoding=UTF-8",
    "-Dsun.stderr.encoding=UTF-8",
];

#[derive(Debug, thiserror::Error)]
pub enum StartError {
    #[error("this server is already running")]
    AlreadyRunning,
    #[error(
        "Java cannot use {}: it has a `=`, or letters that the language of this computer does not have",
        .0.display()
    )]
    UnreadableFolder(PathBuf),
    #[error(transparent)]
    Io(#[from] io::Error),
}

/// How to start a server or a game. Its run folder is where copal-run keeps what it needs to find it
/// again, and `output.log`, everything it prints. Give each its own. Its path can only have
/// letters of the computer's language, and no `=`, or it is a [`StartError::UnreadableFolder`].
pub struct Start {
    java: PathBuf,
    folder: PathBuf,
    run_folder: PathBuf,
    game: bool,
    args: Vec<OsString>,
    idle_stop: Duration,
    force_stop: Duration,
    output_limit: u64,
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
            game: false,
            args: Vec::new(),
            idle_stop: Duration::from_mins(10),
            force_stop: Duration::from_mins(5),
            output_limit: 16 * 1024 * 1024,
        }
    }

    /// A game instead of a server. It takes no commands and has no stats, but the rest of [`Server`]
    /// works: `stop` closes it and saves the open world. It never stops by itself, unless you set
    /// [`idle_stop`](Self::idle_stop). One that closes while it starts, without a crash report,
    /// counts as stopped.
    pub fn game(
        java: impl Into<PathBuf>,
        folder: impl Into<PathBuf>,
        run_folder: impl Into<PathBuf>,
    ) -> Self {
        Self {
            game: true,
            idle_stop: Duration::ZERO,
            ..Self::new(java, folder, run_folder)
        }
    }

    /// Everything after `java`, such as `-Xmx4G -jar server.jar nogui`.
    pub fn args(
        mut self,
        args: impl IntoIterator<Item = impl Into<OsString>>,
    ) -> Self {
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

    /// The output starts over when it is bigger than this many bytes, and the part before that is
    /// kept, so it takes up twice this at most. 16 MiB by default. [`Output`](crate::Output) reads
    /// on. Only what Java itself prints at that very moment, not Minecraft, can get lost.
    pub fn output_limit(mut self, bytes: u64) -> Self {
        self.output_limit = bytes;
        self
    }

    pub async fn start(mut self) -> Result<Server, StartError> {
        let lock = self.lock().await?;
        blocking(move || {
            let mut started = None;
            let mut server = self.start_locked(&lock, |launch| {
                let mut command = Command::new(launch.java);
                command
                    .args(launch.args)
                    .current_dir(launch.folder)
                    .stdin(Stdio::null())
                    .stdout(launch.output.try_clone()?)
                    .stderr(launch.output);
                Ok(started.insert(spawn_detached(&mut command)?).id())
            });
            match &mut server {
                Ok(server) => server.child = started,
                // It has ended, and on Unix stays listed until somebody asks.
                Err(_) => {
                    if let Some(mut child) = started {
                        child.wait()?;
                    }
                }
            }
            server
        })
        .await
    }

    /// Like [`start`](Self::start), but you start Java yourself: in a sandbox or as another user.
    /// Return the process id of Java, not that of a program around it.
    ///
    /// Java needs to read and write the run folder and what is in it by then, such as
    /// `agent.properties`, which only you may read at first. `lock` and `process` have to stay yours:
    /// with them, a mod could keep this server from ever starting again, or choose what
    /// [`Server::kill`] ends. So Java must not be able to replace them either: on Unix, keep the run
    /// folder yours, with the sticky bit, in a folder that Java cannot write to.
    ///
    /// On Unix it also needs a process group of its own for [`Server::kill`]. You need to be allowed to
    /// see and end it, which on Windows takes more than a normal user when it runs as another one.
    /// `exit_code` stays `None`, as only you can know.
    pub async fn start_with(
        mut self,
        spawn: impl FnOnce(Launch) -> io::Result<u32> + Send + 'static,
    ) -> Result<Server, StartError> {
        let lock = self.lock().await?;
        blocking(move || self.start_locked(&lock, spawn)).await
    }

    /// Held until the process is recorded, so two starts at once cannot both see nothing running.
    async fn lock(&mut self) -> Result<File, StartError> {
        tokio::fs::create_dir_all(&self.run_folder).await?;
        self.run_folder = std::path::absolute(&self.run_folder)?;
        if !java_can_read(&self.run_folder) {
            return Err(StartError::UnreadableFolder(self.run_folder.clone()));
        }
        Ok(lock(&self.run_folder.join("lock")).await?)
    }

    /// All in one go: a server that has started but is not recorded could never be found.
    fn start_locked(
        self,
        _lock: &File,
        spawn: impl FnOnce(Launch) -> io::Result<u32>,
    ) -> Result<Server, StartError> {
        let run_folder = self.run_folder;
        if Server::find_now(&run_folder)?.is_some() {
            return Err(StartError::AlreadyRunning);
        }
        for stale in LEFTOVERS {
            remove(&run_folder.join(stale))?;
        }
        create_new(&run_folder.join("copal-run-agent.jar"))?
            .write_all(AGENT)?;
        let mut settings = String::new();
        let _ = write!(
            settings,
            "password={}\nidle-stop-millis={}\nforce-stop-millis={}\noutput-limit={}\ngame={}\n",
            random()?,
            most(self.idle_stop.as_millis()),
            most(self.force_stop.as_millis()),
            most(self.output_limit.into()),
            self.game,
        );
        write_private(&run_folder.join("agent.properties"), &settings)?;

        let mut option = OsString::from("-javaagent:");
        option.push(run_folder.join("copal-run-agent.jar"));
        option.push("=");
        option.push(&run_folder);
        let mut crash = OsString::from("-XX:ErrorFile=");
        // Java puts its pid in the place of `%p`.
        let crash_file = run_folder.join(JAVA_CRASH);
        crash.push(match crash_file.to_str() {
            Some(path) => path.replace('%', "%%").into(),
            None => crash_file.into_os_string(),
        });
        let log = run_folder.join(OUTPUT);
        // For appending, so the server goes on at the start when the agent empties it.
        let output = create_new(&log)?;
        let mut args = vec![option, crash];
        args.extend(UTF_8.map(OsString::from));
        args.extend(self.args);
        // Unix would look for a relative one in the folder of the server. A bare `java` is searched
        // for in the usual places.
        let java = if self.java.components().count() > 1 {
            std::path::absolute(&self.java)?
        } else {
            self.java
        };
        let pid = spawn(Launch {
            java,
            args,
            folder: self.folder,
            run_folder: run_folder.clone(),
            output,
        })?;
        let process = Process::running(pid).ok_or_else(|| {
            io::Error::other(format!(
                "Java, process {pid}, ended at once, or we may not look at it"
            ))
        })?;
        // Renamed into place, so a reader never sees half of it.
        let written = run_folder.join("process.new");
        let recorded = create_new(&written)
            .and_then(|mut file| file.write_all(process.to_text().as_bytes()))
            .and_then(|()| fs::rename(&written, run_folder.join("process")));
        if let Err(error) = recorded {
            // Nobody could ever find it again.
            process.kill()?;
            return Err(error.into());
        }
        Ok(Server {
            run_folder,
            process,
            remote: None,
            pauses_as: String::new(),
            child: None,
        })
    }
}

/// What [`Start::start_with`] asks you to run.
#[derive(Debug)]
pub struct Launch {
    pub java: PathBuf,
    pub args: Vec<OsString>,
    /// Where to run it.
    pub folder: PathBuf,
    /// Where it writes about itself.
    pub run_folder: PathBuf,
    /// For both its output and its errors. Open for appending, which it has to stay: the agent
    /// empties it when it gets too big.
    pub output: File,
}

/// A running server, started by this program or an earlier one. Dropping it leaves the server
/// running. The first call that asks the server something, such as `state` or `stats`, opens the
/// connection that holds off the idle stop. It stays open until you drop this, or a call fails or is
/// dropped before its answer, so ask now and then while you need the server.
pub struct Server {
    run_folder: PathBuf,
    process: Process,
    remote: Option<Remote>,
    /// Our name for pauses, once we have asked for one. Nobody else has it.
    pauses_as: String,
    child: Option<Child>,
}

impl Server {
    /// The server running in `run_folder`, if there is one.
    pub async fn find(run_folder: &Path) -> io::Result<Option<Self>> {
        let run_folder = run_folder.to_owned();
        blocking(move || Self::find_now(&run_folder)).await
    }

    fn find_now(run_folder: &Path) -> io::Result<Option<Self>> {
        let recorded = found(read_plain(&run_folder.join("process")))?;
        let recorded = recorded.and_then(|text| Process::from_text(&text));
        Ok(recorded.filter(Process::is_running).map(|process| Self {
            run_folder: run_folder.to_owned(),
            process,
            remote: None,
            pauses_as: String::new(),
            child: None,
        }))
    }

    /// How the last server in `run_folder` ended, no matter which program started it. `None` while
    /// it runs, and when there never was one.
    pub async fn ended(run_folder: &Path) -> io::Result<Option<End>> {
        let run_folder = run_folder.to_owned();
        blocking(move || Self::ended_now(&run_folder)).await
    }

    fn ended_now(run_folder: &Path) -> io::Result<Option<End>> {
        let recorded = || found(read_plain(&run_folder.join("process")));
        let before = recorded()?;
        if before.is_none() || Self::find_now(run_folder)?.is_some() {
            return Ok(None);
        }
        let end = End::read(run_folder)?;
        // Another program may have started it again in the middle of this.
        Ok((before == recorded()?).then_some(end))
    }

    pub fn pid(&self) -> u32 {
        self.process.pid
    }

    /// The file with everything the server prints. [`Output`](crate::Output) reads it.
    pub fn output(&self) -> PathBuf {
        self.run_folder.join(OUTPUT)
    }

    pub fn is_running(&mut self) -> bool {
        // Only its parent knows the exact moment. While it ends, a Mac no longer lists it.
        match self.child.as_mut().map(Child::try_wait) {
            Some(Ok(status)) => status.is_none(),
            _ => self.process.is_running(),
        }
    }

    /// `None` while the server runs, when it was killed on Unix, and when an earlier program started
    /// it: then nobody can know.
    pub fn exit_code(&mut self) -> Option<i32> {
        self.child.as_mut()?.try_wait().ok()??.code()
    }

    /// Runs a console command, without the `/`, and returns Minecraft's answer.
    pub async fn run(&mut self, command: &str) -> Result<String, RemoteError> {
        let mut remote = self.remote().await?;
        let answer = remote.run(command, None).await;
        self.answered(remote, answer)
    }

    /// Like [`run`](Self::run), giving up after `timeout`. A frozen server never answers.
    pub async fn run_within(
        &mut self,
        command: &str,
        timeout: Duration,
    ) -> Result<String, RemoteError> {
        let mut remote = self.remote().await?;
        let answer = remote.run(command, Some(timeout)).await;
        self.answered(remote, answer)
    }

    pub async fn state(&mut self) -> Result<State, RemoteError> {
        let mut remote = self.remote().await?;
        let answer = remote.state().await;
        self.answered(remote, answer)
    }

    /// Who is online and how well the server keeps up. Also answers while the server is frozen, and
    /// asking costs it next to nothing, so ask as often as you like.
    pub async fn stats(&mut self) -> Result<Stats, RemoteError> {
        let mut remote = self.remote().await?;
        let answer = remote.stats().await;
        self.answered(remote, answer)
    }

    /// What the server's main thread is doing right now, as a Java stack trace. When the server is
    /// frozen, this names what it is stuck on. Also works while it starts.
    pub async fn stack_trace(&mut self) -> Result<String, RemoteError> {
        let mut remote = self.remote().await?;
        let answer = remote.stack_trace().await;
        self.answered(remote, answer)
    }

    /// Writes everything to disk and leaves everything in the world's chunks alone from then on, so
    /// you can copy it. Minecraft still writes small files next to them, when a player leaves and
    /// every 5 minutes: `level.dat`, players, maps and scores. A player in the copy may so have
    /// things that they picked up during the pause. Call [`resume_saving`](Self::resume_saving) when
    /// done. Should your program never get to that, the server saves again by itself after `at_most`.
    pub async fn pause_saving(
        &mut self,
        at_most: Duration,
    ) -> Result<(), RemoteError> {
        let mut remote = self.remote().await?;
        let earlier = self.pauses_as.clone();
        // Known before asking, so we can also end a pause whose answer never came.
        if earlier.is_empty() {
            self.pauses_as = random()?;
        }
        let answer = remote.pause_saving(at_most, &self.pauses_as).await;
        if matches!(answer, Err(RemoteError::Refused(_))) {
            self.pauses_as = earlier;
        }
        self.answered(remote, answer)
    }

    /// Lets the server save again. [`RemoteError::Refused`] when it already did: then the world may
    /// have changed while you copied it, and the copy may not load. Also when somebody else has
    /// paused it since. A [`Server`] that you found again and did not pause yourself ends any pause.
    pub async fn resume_saving(&mut self) -> Result<(), RemoteError> {
        let mut remote = self.remote().await?;
        let answer = remote.resume_saving(&self.pauses_as).await;
        self.answered(remote, answer)
    }

    /// Asks the server to save and stop, and returns before it has. A server that is loading its
    /// world finishes that first.
    pub async fn stop(&mut self) -> Result<(), RemoteError> {
        let mut remote = self.remote().await?;
        let answer = remote.stop().await;
        self.answered(remote, answer)
    }

    /// Ends the server and everything it started at once, without saving.
    pub async fn kill(&self) -> io::Result<()> {
        let process = self.process.clone();
        blocking(move || process.kill()).await
    }

    /// The connection, for one question. [`answered`](Self::answered) puts it back.
    async fn remote(&mut self) -> Result<Remote, RemoteError> {
        match self.remote.take() {
            Some(remote) => Ok(remote),
            None => self.connect().await,
        }
    }

    /// Only a connection with nothing left to come is used again: an answer that is late, or that
    /// nobody waits for any more, would be taken for the next command's.
    fn answered<T>(
        &mut self,
        remote: Remote,
        answer: Result<T, RemoteError>,
    ) -> Result<T, RemoteError> {
        if matches!(answer, Ok(_) | Err(RemoteError::Refused(_))) {
            self.remote = Some(remote);
        }
        answer
    }

    /// [`RemoteError::Unreachable`] until Java has loaded, which takes about a second.
    async fn connect(&self) -> Result<Remote, RemoteError> {
        let [port, settings] =
            ["port", "agent.properties"].map(|name| self.run_folder.join(name));
        let (port, settings) =
            blocking(move || (read_plain(&port), read_plain(&settings))).await;
        let port = port.ok().and_then(|port| port.parse().ok());
        let settings = settings.unwrap_or_default();
        let password = settings
            .lines()
            .find_map(|line| line.strip_prefix("password="));
        let (Some(port), Some(password)) = (port, password) else {
            return Err(RemoteError::Unreachable);
        };
        Remote::connect(port, password).await
    }
}

impl Drop for Server {
    /// On Unix, an ended child stays listed until its parent asks about it.
    fn drop(&mut self) {
        if cfg!(unix)
            && let Some(mut child) = self.child.take()
            && matches!(child.try_wait(), Ok(None))
        {
            std::thread::spawn(move || child.wait());
        }
    }
}

/// Java takes everything after the first `=` for what it should tell the agent.
fn java_can_read(path: &Path) -> bool {
    !path.as_os_str().as_encoded_bytes().contains(&b'=') && language_has(path)
}

/// Java cannot load the agent from a path with letters that the language of Windows does not have,
/// such as Hebrew ones on an English Windows.
#[cfg(windows)]
fn language_has(path: &Path) -> bool {
    use std::{os::windows::ffi::OsStrExt, ptr};

    use windows_sys::Win32::Globalization::{
        CP_ACP, CP_UTF8, GetACP, WC_NO_BEST_FIT_CHARS, WideCharToMultiByte,
    };

    // SAFETY: takes nothing.
    if unsafe { GetACP() } == CP_UTF8 {
        return true;
    }
    let path: Vec<u16> = path.as_os_str().encode_wide().collect();
    let Ok(length) = i32::try_from(path.len()) else {
        return false;
    };
    let mut replaced = 0;
    // SAFETY: `path` has `length` letters, and without room for the result it is only measured.
    let bytes = unsafe {
        WideCharToMultiByte(
            CP_ACP,
            WC_NO_BEST_FIT_CHARS,
            path.as_ptr(),
            length,
            ptr::null_mut(),
            0,
            ptr::null(),
            &raw mut replaced,
        )
    };
    bytes > 0 && replaced == 0
}

/// Without a language that says UTF-8, as in many containers, Java only knows English letters.
#[cfg(target_os = "linux")]
fn language_has(path: &Path) -> bool {
    let language = ["LC_ALL", "LC_CTYPE", "LANG"]
        .into_iter()
        .filter_map(std::env::var_os)
        .find(|language| !language.is_empty())
        .unwrap_or_default();
    let language = language.to_string_lossy().to_lowercase().replace('-', "");
    path.as_os_str().is_ascii() || language.contains("utf8")
}

#[cfg(target_os = "macos")]
fn language_has(_path: &Path) -> bool {
    true
}

fn random() -> io::Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(io::Error::other)?;
    Ok(bytes.iter().fold(String::new(), |mut text, byte| {
        let _ = write!(text, "{byte:02x}");
        text
    }))
}

/// The password lets anyone on this computer run commands on the server.
fn write_private(path: &Path, content: &str) -> io::Result<()> {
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
    use std::{os::windows::process::CommandExt, sync::Mutex};

    use windows_sys::Win32::{
        Foundation::{
            GetHandleInformation, HANDLE_FLAG_INHERIT, SetHandleInformation,
        },
        System::{
            Console::{
                GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE,
                STD_OUTPUT_HANDLE,
            },
            Threading::{CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW},
        },
    };

    // One at a time, or another start could switch them back on too early.
    static SWITCHING: Mutex<()> = Mutex::new(());
    let _guard = SWITCHING.lock().unwrap_or_else(|error| error.into_inner());

    // Windows hands a child every inheritable handle, even ones it does not use. If our own output
    // is a pipe, its reader would then wait for the server to end.
    // SAFETY: these calls accept any handle, and fail on one that is not valid.
    let ours: Vec<_> = [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE]
        .into_iter()
        .map(|which| unsafe { GetStdHandle(which) })
        .filter(|&handle| {
            let mut flags = 0;
            let known =
                unsafe { GetHandleInformation(handle, &raw mut flags) } != 0;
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

#[cfg(test)]
mod tests {
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
        sync::mpsc,
    };

    use super::*;

    /// A server, whose other end gives each request it gets to the receiver, and answers it with its
    /// own text. It never answers `1`, nor a pause that long.
    async fn echo(folder: &Path) -> (Server, mpsc::UnboundedReceiver<String>) {
        fs::create_dir_all(folder).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        fs::write(folder.join("port"), port.to_string()).unwrap();
        fs::write(folder.join("agent.properties"), "password=x").unwrap();
        let (sender, asked) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let sender = sender.clone();
                tokio::spawn(async move {
                    while let Ok(length) = stream.read_i32_le().await {
                        let mut packet = vec![0; length.try_into().unwrap()];
                        stream.read_exact(&mut packet).await.unwrap();
                        let text = &packet[8..packet.len() - 2];
                        // Not the login, nor what marks the end of an answer.
                        if packet[0] == 2 {
                            let text = String::from_utf8_lossy(text);
                            sender.send(text.into_owned()).unwrap();
                        }
                        if text == b"1" || text.starts_with(b"1 ") {
                            return std::future::pending().await;
                        }
                        stream.write_i32_le(length).await.unwrap();
                        stream.write_all(&packet).await.unwrap();
                    }
                });
            }
        });
        let server = Server {
            run_folder: folder.to_owned(),
            process: Process::running(std::process::id()).unwrap(),
            remote: None,
            pauses_as: String::new(),
            child: None,
        };
        (server, asked)
    }

    #[tokio::test]
    async fn a_dropped_call_does_not_mix_up_the_next_answer() {
        let folder = std::env::temp_dir()
            .join(format!("copal-run-dropped-{}", std::process::id()));
        let (mut server, mut asked) = echo(&folder).await;
        assert_eq!(server.run("first").await.unwrap(), "first");
        assert_eq!(asked.recv().await.unwrap(), "first");
        tokio::select! {
            answer = server.run("1") => panic!("{answer:?}"),
            command = asked.recv() => assert_eq!(command.unwrap(), "1"),
        }
        // On another task, which every call has to allow.
        let next = tokio::spawn(async move { server.run("next").await });
        assert_eq!(next.await.unwrap().unwrap(), "next");
        fs::remove_dir_all(&folder).unwrap();
    }

    #[tokio::test]
    async fn a_dropped_pause_can_be_ended() {
        let folder = std::env::temp_dir()
            .join(format!("copal-run-pause-{}", std::process::id()));
        let (mut server, mut asked) = echo(&folder).await;
        let pause = tokio::select! {
            answer = server.pause_saving(Duration::from_millis(1)) => {
                panic!("{answer:?}")
            }
            pause = asked.recv() => pause.unwrap(),
        };
        // Only ours: with no name it would end the pause of somebody else too.
        server.resume_saving().await.unwrap();
        let resumed = asked.recv().await.unwrap();
        assert!(!resumed.is_empty());
        assert_eq!(pause, format!("1 {resumed}"));
        fs::remove_dir_all(&folder).unwrap();
    }

    #[tokio::test]
    async fn paths_mean_to_java_what_they_mean_to_us() {
        let folder = std::env::temp_dir()
            .join(format!("copal-run-start-{}", std::process::id()));
        let asked_to_run = async |java: &str| {
            let (sender, mut asked) = mpsc::unbounded_channel();
            let run_folder = folder.join("100%pure");
            let start = Start::new(java, &folder, &run_folder);
            let _ = start
                .start_with(move |launch| {
                    sender.send(launch).unwrap();
                    Err(io::Error::other("not this time"))
                })
                .await;
            let launch = asked.recv().await.unwrap();
            let crash_file = launch.args[1].to_str().unwrap();
            assert!(crash_file.contains("100%%pure"), "{crash_file}");
            launch.java
        };
        assert_eq!(
            asked_to_run("java/bin/java").await,
            std::env::current_dir().unwrap().join("java/bin/java")
        );
        assert_eq!(asked_to_run("java").await, Path::new("java"));
        fs::remove_dir_all(&folder).unwrap();
    }

    /// Java may run as another user, so what a mod leaves in the run folder must not make us write to
    /// a file that only we may.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_mod_cannot_make_us_write_to_another_file() {
        use std::os::unix::fs::{PermissionsExt as _, symlink};

        let folder = std::env::temp_dir()
            .join(format!("copal-run-write-{}", std::process::id()));
        let run_folder = folder.join("run");
        fs::create_dir_all(&run_folder).unwrap();
        let ours = folder.join("ours");
        fs::write(&ours, "secret").unwrap();
        for name in ["copal-run-agent.jar", "process.new", OUTPUT] {
            symlink(&ours, run_folder.join(name)).unwrap();
        }
        fs::create_dir(run_folder.join("end")).unwrap();
        symlink(&folder, run_folder.join("end").join("up")).unwrap();

        let mut java = Command::new("sleep").arg("60").spawn().unwrap();
        let pid = java.id();
        let start = || {
            Start::new("java", &folder, &run_folder)
                .start_with(move |_| Ok(pid))
        };
        start().await.unwrap();
        assert_eq!(fs::read_to_string(&ours).unwrap(), "secret");

        let lock = run_folder.join("lock");
        let mode = fs::metadata(&lock).unwrap().permissions().mode();
        assert_eq!(mode & 0o077, 0, "a mod could hold the lock");
        fs::remove_file(&lock).unwrap();
        symlink(&ours, &lock).unwrap();
        let refused = start().await.err().unwrap();
        assert!(matches!(refused, StartError::Io(_)), "{refused}");
        assert_eq!(fs::read_to_string(&ours).unwrap(), "secret");
        java.kill().unwrap();
        java.wait().unwrap();
        fs::remove_dir_all(&folder).unwrap();
    }

    /// Nor show one, nor wait forever.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_mod_cannot_make_us_read_another_file() {
        use std::os::unix::fs::symlink;

        let folder = std::env::temp_dir()
            .join(format!("copal-run-read-{}", std::process::id()));
        let run_folder = folder.join("run");
        fs::create_dir_all(&run_folder).unwrap();
        let ours = folder.join("ours");
        fs::write(&ours, "secret").unwrap();
        let output = run_folder.join(OUTPUT);
        symlink(&ours, &output).unwrap();
        crate::Output::last(&run_folder, 1).await.err().unwrap();
        fs::remove_file(&output).unwrap();

        let process = run_folder.join("process");
        symlink(&ours, &process).unwrap();
        Server::ended(&run_folder).await.unwrap_err();
        fs::remove_file(&process).unwrap();
        fs::write(&process, "of a server that is gone").unwrap();

        let end = run_folder.join("end");
        let made = Command::new("mkfifo").arg(&end).status().unwrap();
        assert!(made.success());
        Server::ended(&run_folder).await.unwrap_err();
        fs::remove_file(&end).unwrap();

        // The first half of its report's path would be another file.
        let note = format!("crashed\n{}", "x".repeat(64 * 1024));
        fs::write(&end, note).unwrap();
        Server::ended(&run_folder).await.unwrap_err();

        // One line that is bigger than our memory, but takes up no disk.
        fs::write(&end, "stopped").unwrap();
        File::create(&output).unwrap().set_len(1 << 40).unwrap();
        assert_eq!(
            Server::ended(&run_folder).await.unwrap(),
            Some(End::Stopped)
        );
        fs::remove_dir_all(&folder).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn java_cannot_read_every_path() {
        assert!(java_can_read(Path::new(r"C:\Users\Steve\server")));
        assert!(!java_can_read(Path::new(r"C:\Users\name=Steve")));
        // No language of Windows has both of these.
        assert!(!java_can_read(Path::new(r"C:\Users\שרת 测试")));
    }
}
