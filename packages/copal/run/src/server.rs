use std::{
    ffi::OsString,
    fmt::Write as _,
    fs::{self, File},
    io::{self, Write as _},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};

use rsfx::clock;
#[cfg(windows)]
use {
    std::{
        convert::Infallible,
        net::{IpAddr, SocketAddrV4},
    },
    tokio::{
        io::{AsyncRead, AsyncWrite},
        net::UdpSocket,
    },
};

use crate::{
    End, Events, Output, RemoteError, State, Stats,
    dial::{Invitation, NOTE, random},
    end::{JAVA_CRASH, LEFTOVERS, LOADED},
    files::{
        blocking, create_held, create_new, found, has_writer, lock, read_plain,
        remove,
    },
    output::{JAVA_FOLDER, OUTPUT},
    process::{CannotTell, Process},
    remote::{Remote, most},
};
#[cfg(windows)]
use crate::{
    dial::over_pipe,
    pipe::is_one_sandbox,
    relay::{Here, Place, Relay, made_up},
};

/// In the run folder, with what Java reads from us. It may not change that.
const AGENT_FOLDER: &str = "agent";

/// What the agent has to know. With the token in it, and not in Java's arguments, which every program
/// can see and which crash reports have in them.
const SETTINGS: &str = "agent.properties";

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

/// What the name of a note starts with that says: this start is recorded, so Minecraft may run.
const RECORDED: &str = "recorded-";

/// The server looks for our note five times a second, but may be busy loading.
const CONNECTS_WITHIN: Duration = Duration::from_secs(5);

/// Longer than another start keeps the lock.
const LOCKED_WITHIN: Duration = Duration::from_secs(30);

#[derive(Debug, thiserror::Error)]
pub enum StartError {
    #[error("this server is already running")]
    AlreadyRunning,
    #[error(
        "Java cannot use {}: it has a `=`, or letters that the language of this computer does not have",
        .0.display()
    )]
    UnreadableFolder(PathBuf),
    #[error("{} is a link to another folder. Delete it, and start again", .0.display())]
    Link(PathBuf),
    #[error("another program does not let go of {}", .0.display())]
    Locked(PathBuf),
    /// Whether the last one still runs, or the one that just started. That one does not: a Java that
    /// nobody could write down ends itself.
    #[error(transparent)]
    CannotTell(#[from] CannotTell),
    #[error(transparent)]
    Io(#[from] io::Error),
}

impl From<FindError> for StartError {
    fn from(error: FindError) -> Self {
        match error {
            FindError::CannotTell(error) => Self::CannotTell(error),
            FindError::Io(error) => Self::Io(error),
        }
    }
}

/// Why nobody can say whether there is a server, or how it ended.
#[derive(Debug, thiserror::Error)]
pub enum FindError {
    #[error(transparent)]
    CannotTell(#[from] CannotTell),
    #[error(transparent)]
    Io(#[from] io::Error),
}

/// How to start a server or a game. Its run folder is where copal-run keeps what it needs to find it
/// again. In the folder `java` in there, Java keeps the rest, such as everything it prints. Give each
/// its own. Its path can only have letters of the computer's language, and no `=`, or it is a
/// [`StartError::UnreadableFolder`].
pub struct Start {
    java: PathBuf,
    folder: PathBuf,
    run_folder: PathBuf,
    game: bool,
    args: Vec<OsString>,
    idle_stop: Duration,
    force_stop: Duration,
    output_limit: u64,
    #[cfg(windows)]
    sandbox: Option<String>,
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
            #[cfg(windows)]
            sandbox: None,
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
    /// on. Only what is printed at that very moment around `System.out` can get lost, as by Java
    /// itself and by Paper since 26.4.
    pub fn output_limit(mut self, bytes: u64) -> Self {
        self.output_limit = bytes;
        self
    }

    /// For a server that you start in a Windows sandbox, with [`start_with`](Self::start_with).
    /// `sid` is what only this sandbox has: that of its AppContainer, or of a capability when more
    /// programs share that. The server then connects to you over pipes that only it and your own user
    /// can open, as a sandbox cannot reach 127.0.0.1 unless an administrator allows it.
    #[cfg(windows)]
    pub fn sandbox(mut self, sid: impl Into<String>) -> Self {
        self.sandbox = Some(sid.into());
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
                Ok(server) => server.child = started.map(Mutex::new),
                // Nobody could find it, and on Unix it stays listed until somebody asks.
                Err(_) => {
                    if let Some(mut child) = started {
                        let _ = child.kill();
                        child.wait()?;
                    }
                }
            }
            server
        })
        .await
    }

    /// Like [`start`](Self::start), but you start Java yourself: in a sandbox or as another user.
    /// Return the process id of Java, not that of a program around it. Minecraft waits until we wrote
    /// that down. Java ends itself when that takes longer than 30 seconds, so that no server ever runs
    /// that nobody can find.
    ///
    /// Java needs to write in [`java_folder`](Launch::java_folder) and to what is in there by then, and
    /// to read [`agent_folder`](Launch::agent_folder) and what is in there, also what we add later. Give
    /// it nothing else of the run folder: a mod that may write there chooses what [`Server::kill`] ends,
    /// and one that may read our lock can hold it. In the server's own folder it needs to be allowed to
    /// lock a file.
    ///
    /// On Unix it also needs a process group of its own for [`Server::kill`]. To end it
    /// you need to be allowed to, which takes more than a normal user when it runs as another one.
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
        for folder in [AGENT_FOLDER, JAVA_FOLDER] {
            tokio::fs::create_dir_all(self.run_folder.join(folder)).await?;
        }
        self.run_folder = std::path::absolute(&self.run_folder)?;
        if !java_can_read(&self.run_folder) {
            return Err(StartError::UnreadableFolder(self.run_folder.clone()));
        }
        // Before the lock too, which a mod of that server may hold.
        if Server::find(&self.run_folder).await?.is_some() {
            return Err(StartError::AlreadyRunning);
        }
        let path = self.run_folder.join("lock");
        match clock::timeout(LOCKED_WITHIN, lock(&path)).await {
            Ok(locked) => Ok(locked?),
            Err(_) => Err(StartError::Locked(path)),
        }
    }

    /// All in one go: a server that has started but is not recorded could never be found.
    fn start_locked(
        self,
        _lock: &File,
        spawn: impl FnOnce(Launch) -> io::Result<u32>,
    ) -> Result<Server, StartError> {
        let run_folder = self.run_folder;
        let agent_folder = run_folder.join(AGENT_FOLDER);
        let java_folder = run_folder.join(JAVA_FOLDER);
        if Server::find_now(&run_folder)?.is_some() {
            return Err(StartError::AlreadyRunning);
        }
        // An earlier Java could write there.
        if java_folder.is_symlink() {
            return Err(StartError::Link(java_folder));
        }
        // First, so that a server nobody could find no longer notes here how it ended.
        remove_notes(&agent_folder)?;
        // Then nobody takes the rest for a server that ended.
        remove(&run_folder.join("process"))?;
        for stale in LEFTOVERS {
            remove(&java_folder.join(stale))?;
        }
        // Java 1 may be slow, and read what is there for Java 2. So it is told this itself.
        let id = secret()?;
        let agent = agent_folder.join("copal-run-agent.jar");
        create_new(&agent)?.write_all(AGENT)?;
        let mut settings = String::new();
        let _ = write!(
            settings,
            "token={}\nidle-stop-millis={}\nforce-stop-millis={}\noutput-limit={}\ngame={}\n",
            secret()?,
            most(self.idle_stop.as_millis()),
            most(self.force_stop.as_millis()),
            most(self.output_limit.into()),
            self.game,
        );
        #[cfg(windows)]
        if let Some(sandbox) = &self.sandbox {
            is_one_sandbox(sandbox)?;
            let _ = writeln!(settings, "sandbox={sandbox}");
        }
        write_private(&agent_folder.join(SETTINGS), &settings)?;

        let mut option = OsString::from("-javaagent:");
        option.push(&agent);
        option.push(format!("={id},"));
        option.push(&run_folder);
        let mut crash = OsString::from("-XX:ErrorFile=");
        // Java puts its pid in the place of `%p`.
        let crash_file = java_folder.join(JAVA_CRASH);
        crash.push(match crash_file.to_str() {
            Some(path) => path.replace('%', "%%").into(),
            None => crash_file.into_os_string(),
        });
        // For appending, so the server goes on at the start when the agent empties it. Java has it open
        // until it ends, which says that it runs when its record is lost.
        let output = create_held(&java_folder.join(OUTPUT))?;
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
            agent_folder: agent_folder.clone(),
            java_folder,
            output,
        })?;
        // Whatever goes wrong from here on, Java ends itself without the note that comes last.
        let process = Process::running(pid)?.ok_or_else(|| {
            io::Error::other(format!("Java, process {pid}, ended at once"))
        })?;
        // Renamed into place, so a reader never sees half of it.
        let written = run_folder.join("process.new");
        let recorded = create_new(&written)
            .and_then(|mut file| {
                writeln!(file, "{}", process.to_text())?;
                // Some disks say only now that they are full.
                file.sync_all()
            })
            .and_then(|()| fs::rename(&written, run_folder.join("process")))
            .and_then(|()| {
                create_new(&agent_folder.join(format!("{RECORDED}{id}")))
            });
        if let Err(error) = recorded {
            // Only to be done sooner.
            let _ = process.kill();
            return Err(error.into());
        }
        Ok(Server::new(run_folder, Some(process)))
    }
}

/// What [`Start::start_with`] asks you to run.
#[derive(Debug)]
pub struct Launch {
    pub java: PathBuf,
    pub args: Vec<OsString>,
    /// Where to run it.
    pub folder: PathBuf,
    pub run_folder: PathBuf,
    /// In the run folder, with what it reads from us. One file in there only you may read at first, as
    /// it has a secret that lets anybody run commands on the server.
    pub agent_folder: PathBuf,
    /// In the run folder too, where it writes about itself.
    pub java_folder: PathBuf,
    /// For both its output and its errors. Open for appending, which it has to stay: the agent
    /// empties it when it gets too big. Keep no copy: whoever has it open may be taken for the server.
    pub output: File,
}

/// A running server, started by this program or an earlier one. Dropping it leaves the server
/// running. The first call that asks the server something, such as `state` or `stats`, has the server
/// connect to us, which holds off the idle stop. It stays connected until you drop this. If the
/// connection breaks, the next call makes a new one.
pub struct Server {
    run_folder: PathBuf,
    /// `None` when its record is lost, and only the output that it has open says that it runs.
    process: Option<Process>,
    remote: tokio::sync::Mutex<Option<Arc<Remote>>>,
    /// Our name for pauses, once we have asked for one. Nobody else has it. Locked until the answer,
    /// as only that says whether the name counts.
    pauses_as: tokio::sync::Mutex<String>,
    child: Option<Mutex<Child>>,
    #[cfg(windows)]
    here: Here,
}

/// What it takes to reach a server.
struct Settings {
    token: String,
    #[cfg(windows)]
    sandbox: Option<String>,
}

impl Server {
    fn new(run_folder: PathBuf, process: Option<Process>) -> Self {
        Self {
            run_folder,
            process,
            remote: tokio::sync::Mutex::default(),
            pauses_as: tokio::sync::Mutex::default(),
            child: None,
            #[cfg(windows)]
            here: Here::default(),
        }
    }

    /// The server running in `run_folder`, if there is one. Also when the record of its process is
    /// lost: then everything works but [`kill`](Self::kill).
    pub async fn find(run_folder: &Path) -> Result<Option<Self>, FindError> {
        let run_folder = run_folder.to_owned();
        Ok(blocking(move || Self::find_now(&run_folder)).await?)
    }

    fn find_now(run_folder: &Path) -> Result<Option<Self>, CannotTell> {
        let process = recorded(run_folder);
        Ok(runs(run_folder, process.as_ref())?
            .then(|| Self::new(run_folder.to_owned(), process)))
    }

    /// How the last server in `run_folder` ended, no matter which program started it. `None` while
    /// it runs, and when there never was one.
    pub async fn ended(run_folder: &Path) -> Result<Option<End>, FindError> {
        let run_folder = run_folder.to_owned();
        blocking(move || Self::ended_now(&run_folder)).await
    }

    fn ended_now(run_folder: &Path) -> Result<Option<End>, FindError> {
        let java_folder = run_folder.join(JAVA_FOLDER);
        // A start takes these two away before anything else.
        let run = || (record(run_folder), java_folder.join(LOADED).exists());
        let before = run();
        if before == (None, false) || Self::find_now(run_folder)?.is_some() {
            return Ok(None);
        }
        let end = End::read(&java_folder)?;
        // Another program may have started it again in the middle of this.
        Ok((before == run()).then_some(end))
    }

    /// `None` when the record of its process is lost.
    pub fn pid(&self) -> Option<u32> {
        Some(self.process.as_ref()?.pid)
    }

    /// The file with everything the server prints. [`Output`](crate::Output) reads it.
    pub fn output(&self) -> PathBuf {
        Output::file(&self.run_folder)
    }

    pub fn is_running(&self) -> Result<bool, CannotTell> {
        // Only its parent knows the exact moment.
        match self.child().map(|mut child| child.try_wait()) {
            Some(Ok(status)) => Ok(status.is_none()),
            _ => runs(&self.run_folder, self.process.as_ref()),
        }
    }

    /// `None` while the server runs, when it was killed on Unix, and when an earlier program started
    /// it: then nobody can know.
    pub fn exit_code(&self) -> Option<i32> {
        self.child()?.try_wait().ok()??.code()
    }

    fn child(&self) -> Option<MutexGuard<'_, Child>> {
        self.child.as_ref().map(held)
    }

    /// What the server tells by itself: who joins and leaves, how it keeps up, when it prints
    /// something, and when it is ready or stops.
    pub async fn events(&self) -> Result<Events, RemoteError> {
        Ok(self.remote().await?.events())
    }

    /// Runs a console command, without the `/`, and returns Minecraft's answer.
    pub async fn run(&self, command: &str) -> Result<String, RemoteError> {
        self.remote().await?.run(command, None).await
    }

    /// Like [`run`](Self::run), giving up after `timeout`. A frozen server never answers.
    pub async fn run_within(
        &self,
        command: &str,
        timeout: Duration,
    ) -> Result<String, RemoteError> {
        self.remote().await?.run(command, Some(timeout)).await
    }

    pub async fn state(&self) -> Result<State, RemoteError> {
        self.remote().await?.state().await
    }

    /// Who is online and how well the server keeps up. Also answers while the server is frozen, and
    /// asking costs it next to nothing, so ask as often as you like.
    pub async fn stats(&self) -> Result<Stats, RemoteError> {
        self.remote().await?.stats().await
    }

    /// What the server's main thread is doing right now, as a Java stack trace. When the server is
    /// frozen, this names what it is stuck on. Also works while it starts.
    pub async fn stack_trace(&self) -> Result<String, RemoteError> {
        self.remote().await?.stack_trace().await
    }

    /// Writes everything to disk and leaves everything in the world's chunks alone from then on, so
    /// you can copy it. Minecraft still writes small files next to them, when a player leaves and
    /// every 5 minutes: `level.dat`, players, maps and scores. A player in the copy may so have
    /// things that they picked up during the pause. Call [`resume_saving`](Self::resume_saving) when
    /// done. Should your program never get to that, the server saves again by itself after `at_most`.
    pub async fn pause_saving(
        &self,
        at_most: Duration,
    ) -> Result<(), RemoteError> {
        let remote = self.remote().await?;
        let mut pauses_as = self.pauses_as.lock().await;
        let earlier = pauses_as.clone();
        // Known before asking, so we can also end a pause whose answer never came.
        let name = if earlier.is_empty() {
            secret()?
        } else {
            earlier.clone()
        };
        pauses_as.clone_from(&name);
        let answer = remote.pause_saving(at_most, &name).await;
        if matches!(answer, Err(RemoteError::Refused(_))) {
            *pauses_as = earlier;
        }
        answer
    }

    /// Lets the server save again. [`RemoteError::Refused`] when it already did: then the world may
    /// have changed while you copied it, and the copy may not load. Also when somebody typed `save-on`
    /// or paused it since, but Paper 1.7.10 does not tell the first. A [`Server`] that you found again
    /// and did not pause yourself ends any pause.
    pub async fn resume_saving(&self) -> Result<(), RemoteError> {
        let remote = self.remote().await?;
        let name = self.pauses_as.lock().await;
        remote.resume_saving(&name).await
    }

    /// Asks the server to save and stop, and returns before it has. A server that is loading its
    /// world finishes that first.
    pub async fn stop(&self) -> Result<(), RemoteError> {
        self.remote().await?.stop().await
    }

    /// Ends the server and everything it started at once, without saving. Fails when the record of its
    /// process is lost: then it can only be stopped.
    pub async fn kill(&self) -> io::Result<()> {
        let run_folder = self.run_folder.clone();
        let process = self.process.clone();
        blocking(move || {
            // Another program may only have been in the way when we looked.
            if let Some(process) = process.or_else(|| recorded(&run_folder)) {
                return process.kill();
            }
            if !runs(&run_folder, None).map_err(io::Error::other)? {
                return Ok(());
            }
            Err(io::Error::other(
                "the record of which process this is got lost, so it cannot be ended by force. Stop it normally, close Minecraft yourself, or restart this computer",
            ))
        })
        .await
    }

    /// Brings a player who connected to your program to a server in a [`sandbox`](Start::sandbox),
    /// which nobody on the same computer can connect to, except from another sandbox. Turn off the
    /// delay of a TCP connection first. It goes on until one of them ends it, or until you drop this.
    /// [`RemoteError::Full`] when there are too many already, in all or from one address that is not
    /// of this computer.
    ///
    /// `minecraft` is a 127.x.y.z where Minecraft listens. When it listens on every address, and your
    /// program on 127.0.0.1 with the same port, that is 127.0.0.2: 127.0.0.1 would lead back to you.
    ///
    /// The server sees a made-up 127.x.y.z for each `real` address, and never that one itself.
    /// `/ban-ip` works with it, also after a restart, for as long as `key` is the same. Keep it with
    /// the server but where the server cannot read it, or it could find out the real addresses.
    #[cfg(windows)]
    pub async fn bring_in(
        &self,
        player: impl AsyncRead + AsyncWrite,
        real: IpAddr,
        minecraft: SocketAddrV4,
        key: &[u8],
    ) -> Result<(), RemoteError> {
        let from = made_up(key, real);
        let _place =
            Place::take(&self.here, real, from).ok_or(RemoteError::Full)?;
        self.relay(minecraft).await?.tcp(player, from).await
    }

    /// The same as [`bring_in`](Self::bring_in) for UDP, such as of a voice mod, and for everybody who
    /// sends something to `public`. With the same `key`, somebody has the same address in both. It goes
    /// on until you drop this or the connection with the server ends.
    #[cfg(windows)]
    pub async fn relay_udp(
        &self,
        public: &UdpSocket,
        minecraft: SocketAddrV4,
        key: &[u8],
    ) -> Result<Infallible, RemoteError> {
        self.relay(minecraft).await?.udp(public, key).await
    }

    #[cfg(windows)]
    async fn relay(
        &self,
        minecraft: SocketAddrV4,
    ) -> Result<Relay, RemoteError> {
        let settings = self.settings().await?;
        Ok(Relay {
            remote: self.remote().await?,
            sandbox: settings.sandbox.ok_or_else(|| {
                io::Error::other("the server is not in a sandbox")
            })?,
            token: settings.token,
            minecraft,
        })
    }

    async fn remote(&self) -> Result<Arc<Remote>, RemoteError> {
        let mut remote = self.remote.lock().await;
        if let Some(open) = remote.as_ref().filter(|remote| remote.is_open()) {
            return Ok(Arc::clone(open));
        }
        let connected = Arc::new(self.connect().await?);
        *remote = Some(Arc::clone(&connected));
        Ok(connected)
    }

    /// [`RemoteError::Unreachable`] until Java has loaded, which takes about a second.
    async fn settings(&self) -> Result<Settings, RemoteError> {
        let run_folder = self.run_folder.clone();
        let process = self.process.clone();
        let settings = blocking(move || {
            if !run_folder.join(JAVA_FOLDER).join(LOADED).exists() {
                return Ok(None);
            }
            let settings = found(read_plain(
                &run_folder.join(AGENT_FOLDER).join(SETTINGS),
            ))?;
            // After reading, or the token could be that of the next server in this folder.
            if !runs(&run_folder, process.as_ref()).map_err(io::Error::other)? {
                return Ok(None);
            }
            io::Result::Ok(settings)
        });
        let settings = settings.await?.ok_or(RemoteError::Unreachable)?;
        let setting =
            |name| settings.lines().find_map(|line| line.strip_prefix(name));
        Ok(Settings {
            token: setting("token=")
                .ok_or(RemoteError::Unreachable)?
                .to_owned(),
            #[cfg(windows)]
            sandbox: setting("sandbox=").map(str::to_owned),
        })
    }

    async fn connect(&self) -> Result<Remote, RemoteError> {
        let settings = self.settings().await?;
        let token = &settings.token;
        let agent_folder = self.run_folder.join(AGENT_FOLDER);
        let connects = async {
            #[cfg(windows)]
            if let Some(sandbox) = &settings.sandbox {
                let stream = over_pipe(&agent_folder, sandbox, token).await?;
                return Ok(Remote::over(stream));
            }
            let invitation = Invitation::leave(&agent_folder).await?;
            io::Result::Ok(Remote::over(invitation.answered(token).await?))
        };
        Ok(clock::timeout(CONNECTS_WITHIN, connects)
            .await
            .map_err(|_| RemoteError::Unreachable)??)
    }
}

/// What we wrote down about the last start. `None` when that is lost: gone, or not to be read.
fn record(run_folder: &Path) -> Option<String> {
    read_plain(&run_folder.join("process")).ok()
}

fn recorded(run_folder: &Path) -> Option<Process> {
    // One that got cut off has no line break.
    Process::from_text(record(run_folder)?.strip_suffix('\n')?)
}

/// Whether this process runs, or without one, whatever started here last.
fn runs(
    run_folder: &Path,
    process: Option<&Process>,
) -> Result<bool, CannotTell> {
    let Some(process) = process else {
        let output = Output::file(run_folder);
        return has_writer(&output)
            .map_err(|source| CannotTell::Output { output, source });
    };
    process.is_running()
}

/// Nothing that could panic halfway happens while one of these is locked.
pub fn held<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(|error| error.into_inner())
}

impl Drop for Server {
    /// On Unix, an ended child stays listed until its parent asks about it.
    fn drop(&mut self) {
        if cfg!(unix)
            && let Some(child) = self.child.take()
            && let Ok(mut child) = child.into_inner()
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

/// Notes for an earlier run. One that stays does no harm.
fn remove_notes(agent_folder: &Path) -> io::Result<()> {
    for entry in fs::read_dir(agent_folder)? {
        let name = entry?.file_name();
        let name_bytes = name.as_encoded_bytes();
        if [NOTE, RECORDED]
            .iter()
            .any(|note| name_bytes.starts_with(note.as_bytes()))
        {
            let _ = fs::remove_file(agent_folder.join(name));
        }
    }
    Ok(())
}

fn secret() -> io::Result<String> {
    let bytes: [u8; 32] = random()?;
    Ok(bytes.iter().fold(String::new(), |mut text, byte| {
        let _ = write!(text, "{byte:02x}");
        text
    }))
}

/// The token lets anyone on this computer run commands on the server.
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
    use tokio::sync::mpsc;

    use super::*;
    use crate::remote::tests::{answer, asked, connected, refuse};

    fn reached(remote: Remote) -> Server {
        let us = Process::running(std::process::id()).unwrap().unwrap();
        let mut server = Server::new(PathBuf::new(), Some(us));
        server.remote = tokio::sync::Mutex::new(Some(Arc::new(remote)));
        server
    }

    #[tokio::test]
    async fn a_refused_pause_does_not_forget_the_name_of_another() {
        let (remote, mut theirs) = connected();
        let server = reached(remote);
        let pause = || server.pause_saving(Duration::from_millis(1));
        let answers = async {
            let (first, _) = asked(&mut theirs).await;
            refuse(&mut theirs, first).await;
            let (second, paused) = asked(&mut theirs).await;
            answer(&mut theirs, second, "").await;
            let (third, resumed) = asked(&mut theirs).await;
            answer(&mut theirs, third, "").await;
            (paused, resumed)
        };
        let calls = async {
            let (first, second) = tokio::join!(pause(), pause());
            assert!(matches!(first, Err(RemoteError::Refused(_))));
            second.unwrap();
            server.resume_saving().await.unwrap();
        };
        let ((), (paused, resumed)) = tokio::join!(calls, answers);
        assert_eq!(paused, format!("1 {resumed}"));
    }

    #[tokio::test]
    async fn a_dropped_pause_can_be_ended() {
        let (remote, mut theirs) = connected();
        let server = reached(remote);
        let pause = tokio::select! {
            answer = server.pause_saving(Duration::from_millis(1)) => {
                panic!("{answer:?}")
            }
            (_, pause) = asked(&mut theirs) => pause,
        };
        let answers = async {
            let (number, resumed) = asked(&mut theirs).await;
            answer(&mut theirs, number, "").await;
            resumed
        };
        let (resume, resumed) = tokio::join!(server.resume_saving(), answers);
        resume.unwrap();
        // Only ours: with no name it would end the pause of somebody else too.
        assert!(!resumed.is_empty());
        assert_eq!(pause, format!("1 {resumed}"));
    }

    /// What is left of a record after a power cut, a full disk or a cleanup tool.
    #[tokio::test]
    async fn a_server_whose_record_is_lost_still_runs() {
        let folder = std::env::temp_dir()
            .join(format!("copal-run-lost-{}", std::process::id()));
        let run_folder = folder.join("run");
        let record = run_folder.join("process");
        // Runs until we close its input.
        let mut waits = if cfg!(windows) {
            let mut findstr = Command::new("findstr");
            findstr.arg("x");
            findstr
        } else {
            Command::new("cat")
        };
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut waits, 0);
        let java = Arc::new(Mutex::new(None));
        let started = Arc::clone(&java);
        Start::game("java", &folder, &run_folder)
            .start_with(move |launch| {
                let child = waits
                    .stdin(Stdio::piped())
                    .stdout(launch.output.try_clone()?)
                    .stderr(launch.output)
                    .spawn()?;
                let pid = child.id();
                *held(&started) = Some(child);
                Ok(pid)
            })
            .await
            .unwrap();
        let mut java = held(&java).take().unwrap();
        let whole = fs::read_to_string(&record).unwrap();
        let cut_off = &whole[..whole.len() - 2];
        let find = async || Server::find(&run_folder).await.unwrap();

        let mut runs = Vec::new();
        for left in [Some(""), Some(cut_off), Some("\0\0\0"), None] {
            remove(&record).unwrap();
            if let Some(left) = left {
                fs::write(&record, left).unwrap();
            }
            let found = find().await;
            runs.push((left, found.is_some_and(|it| it.pid().is_none())));
        }
        fs::create_dir(&record).unwrap();
        let found = find().await;
        runs.push((Some("a folder"), found.is_some()));
        let second = Start::game("java", &folder, &run_folder)
            .start_with(|_| Err(io::Error::other("it starts a second one")));
        let second = second.await.err().unwrap();

        let found = found.unwrap();
        let killed = found.kill().await;
        remove(&record).unwrap();
        fs::write(&record, &whole).unwrap();
        let killed_later = found.kill().await;

        drop(java.stdin.take());
        java.wait().unwrap();
        killed.unwrap_err();
        killed_later.unwrap();
        assert!(runs.iter().all(|(_, runs)| *runs), "{runs:?}");
        assert!(matches!(second, StartError::AlreadyRunning), "{second}");
        assert!(find().await.is_none());
        remove(&record).unwrap();
        assert!(find().await.is_none());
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
            // Every program can see these.
            let settings =
                fs::read_to_string(launch.agent_folder.join(SETTINGS));
            let settings = settings.unwrap();
            let token = settings.lines().next().unwrap();
            let token = token.strip_prefix("token=").unwrap();
            assert_eq!(token.len(), 64);
            assert!(!format!("{:?}", launch.args).contains(token));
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

    /// Java may run as another user, so what a mod leaves in its folder must not make us write to
    /// a file that only we may.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_mod_cannot_make_us_write_to_another_file() {
        use std::os::unix::fs::{PermissionsExt as _, symlink};

        let folder = std::env::temp_dir()
            .join(format!("copal-run-write-{}", std::process::id()));
        let run_folder = folder.join("run");
        let java_folder = run_folder.join(JAVA_FOLDER);
        fs::create_dir_all(java_folder.join("end")).unwrap();
        let ours = folder.join("ours");
        fs::write(&ours, "secret").unwrap();
        symlink(&ours, java_folder.join(OUTPUT)).unwrap();
        symlink(&folder, java_folder.join("end").join("up")).unwrap();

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
        let taken = File::open(&lock).unwrap();
        taken.lock().unwrap();
        let refused = start().await.err().unwrap();
        assert!(matches!(refused, StartError::AlreadyRunning), "{refused}");
        java.kill().unwrap();
        java.wait().unwrap();
        tokio::time::pause();
        let refused = start().await.err().unwrap();
        assert!(matches!(refused, StartError::Locked(_)), "{refused}");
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
        let output = Output::file(&run_folder);
        let java_folder = output.parent().unwrap();
        fs::create_dir_all(java_folder).unwrap();
        let ours = folder.join("ours");
        fs::write(&ours, "secret").unwrap();
        symlink(&ours, &output).unwrap();
        Output::last(&run_folder, 1).await.err().unwrap();
        fs::remove_file(&output).unwrap();

        let process = run_folder.join("process");
        symlink(&ours, &process).unwrap();
        assert_eq!(Server::ended(&run_folder).await.unwrap(), None);
        fs::remove_file(&process).unwrap();
        fs::write(&process, "of a server that is gone").unwrap();

        let end = java_folder.join("end");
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
