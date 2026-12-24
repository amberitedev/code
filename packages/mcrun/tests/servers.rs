//! Every kind of server we support, for real. `MCRUN_SERVERS` names a folder with one folder per
//! server below, each with a `launch.txt`: the path to Java, then one argument per line.
//! `cargo test -p mcrun --test servers -- --test-threads=2`

mod player;
mod waiting;

use std::{
    fs,
    net::{Ipv4Addr, TcpListener},
    path::PathBuf,
    sync::Mutex,
    time::{Duration, SystemTime},
};

use mcrun::{End, Error, Output, Server, Start, State};
use waiting::until;

const LIMIT: Duration = Duration::from_mins(4);

macro_rules! servers {
    ($($module:ident $folder:literal)*) => {$(
        mod $module {
            // The tests of one server share its folder.
            static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

            #[test]
            fn takes_commands_and_stops() {
                super::takes_commands_and_stops($folder, &ONE_AT_A_TIME);
            }

            #[test]
            fn stops_while_starting() {
                super::stops_while_starting($folder, &ONE_AT_A_TIME);
            }

            #[test]
            fn stops_when_nobody_is_connected() {
                super::stops_when_nobody_is_connected($folder, &ONE_AT_A_TIME);
            }

            #[test]
            fn tells_how_it_ended() {
                super::tells_how_it_ended($folder, &ONE_AT_A_TIME);
            }
        }
    )*};
}

servers! {
    vanilla_1_8_9 "vanilla-1.8.9"
    vanilla_1_12_2 "vanilla-1.12.2"
    vanilla_1_16_5 "vanilla-1.16.5"
    vanilla_1_20_1 "vanilla-1.20.1"
    vanilla_1_21_1 "vanilla-1.21.1"
    vanilla_1_21_11 "vanilla-1.21.11"
    vanilla_26_4_1 "vanilla-26.4.1"
    paper_1_12_2 "paper-1.12.2"
    paper_1_16_5 "paper-1.16.5"
    paper_1_20_1 "paper-1.20.1"
    paper_1_21_1 "paper-1.21.1"
    paper_1_21_11 "paper-1.21.11"
    paper_26_4_1 "paper-26.4.1"
    fabric_1_16_5 "fabric-1.16.5"
    fabric_1_21_1 "fabric-1.21.1"
    fabric_26_4_1 "fabric-26.4.1"
    forge_1_12_2 "forge-1.12.2"
    forge_1_20_1 "forge-1.20.1"
    forge_1_21_1 "forge-1.21.1"
    neoforge_21_1 "neoforge-21.1"
    neoforge_26_4_1 "neoforge-26.4.1"
}

fn takes_commands_and_stops(name: &str, one_at_a_time: &Mutex<()>) {
    let _guard = one_at_a_time
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let test = Test::new(name);
    let launch = test.launch(Duration::ZERO).output_limit(4000);
    let mut server = launch.start().unwrap();
    assert!(matches!(
        test.launch(Duration::ZERO).start(),
        Err(Error::AlreadyRunning)
    ));
    test.wait(&mut server, "take a connection", |server| {
        server.state().is_ok()
    });
    assert!(
        matches!(server.run("list"), Err(Error::Refused(_))),
        "{name} was ready at once"
    );
    assert!(matches!(server.stats(), Err(Error::Refused(_))));
    test.wait_until_ready(&mut server);

    // `help` takes several packets, so `list` would get its leftovers if we split answers wrong.
    assert!(!server.run("help").unwrap().is_empty());
    let players = server.run("list").unwrap();
    assert!(
        players.contains("There are 0"),
        "{name} answered {players:?}"
    );

    // Faster for a moment, while it catches up on a slow start.
    test.wait(&mut server, "run at 20 ticks a second", |server| {
        (15.0..25.0).contains(&server.stats().unwrap().ticks_per_second)
    });
    let stats = server.stats().unwrap();
    assert!(stats.players.is_empty(), "{name}: {stats:?}");
    assert!(!stats.tick_time.is_zero(), "{name}: {stats:?}");
    assert!(stats.tick_time <= stats.longest_tick, "{name}: {stats:?}");
    assert!(stats.memory_used > 0 && stats.memory_used <= stats.memory_limit);
    let player = player::join(test.port, "Steve");
    test.wait(&mut server, "show who is online", |server| {
        server.stats().unwrap().players == ["Steve"]
    });
    drop(player);
    test.wait(&mut server, "show who left", |server| {
        server.stats().unwrap().players.is_empty()
    });

    assert!(
        stats.frozen_for < Duration::from_secs(1),
        "{name}: {stats:?}"
    );
    let doing = server.stack_trace().unwrap();
    assert!(doing.starts_with("Server thread"), "{name}: {doing}");
    assert!(doing.contains("\tat "), "{name}: {doing}");

    // `save-on` says "already" when there was nothing to turn on.
    let already_on = |server: &mut Server| {
        server.run("save-on").unwrap().contains("already")
    };
    server.pause_saving(Duration::from_mins(1)).unwrap();
    assert!(matches!(
        server.pause_saving(Duration::from_mins(1)),
        Err(Error::Refused(_))
    ));
    assert!(!already_on(&mut server), "{name}");
    server.run("save-off").unwrap();
    server.resume_saving().unwrap();
    assert!(already_on(&mut server), "{name}");

    // A chunk and its animals are written when everybody leaves it, and a workstation at once,
    // unless saving is paused. Versions without one of these answer with an error.
    let player = player::join(test.port, "Steve");
    test.wait(&mut server, "show who is online", |server| {
        server.stats().unwrap().players == ["Steve"]
    });
    server.run("tp Steve 3000 100 3000").unwrap();
    let_run(Duration::from_secs(2));
    server.run("summon minecraft:pig 3000 100 3000").unwrap();
    server.pause_saving(Duration::from_mins(1)).unwrap();
    let before = test.regions();
    let answer = server.run("setblock 3000 90 3000 minecraft:stone").unwrap();
    assert!(!answer.contains("not loaded"), "{name}: {answer}");
    server
        .run("setblock 3001 90 3000 minecraft:composter")
        .unwrap();
    drop(player);
    let mut changed = Vec::new();
    until(Duration::from_secs(5), || {
        changed = test.regions();
        // Minecraft makes an empty file when it looks for something that was never saved.
        changed.retain(|file| file.1 > 0 && !before.contains(file));
        !changed.is_empty()
    });
    assert!(changed.is_empty(), "{name}: {changed:?}");
    server.resume_saving().unwrap();

    server.pause_saving(Duration::from_secs(1)).unwrap();
    let_run(Duration::from_secs(2));
    assert!(already_on(&mut server), "{name}");
    assert!(matches!(server.resume_saving(), Err(Error::Refused(_))));
    // Nor does it end the pause that somebody else started since.
    let mut other = Server::find(&test.run_folder()).unwrap().unwrap();
    other.pause_saving(Duration::from_mins(1)).unwrap();
    assert!(matches!(server.resume_saving(), Err(Error::Refused(_))));
    other.resume_saving().unwrap();

    // Small enough to start over many times while this goes on.
    let mut output = Output::last(&test.run_folder(), 0).unwrap();
    let mut printed = Vec::new();
    for number in 0..200 {
        server.run(&format!("say שלום é {number}.")).unwrap();
        printed.extend(output.read().unwrap());
        // The size is looked at once a second.
        if number % 25 == 0 {
            let_run(Duration::from_millis(500));
        }
    }
    let count = |printed: &[String], text: &str| {
        printed.iter().filter(|line| line.contains(text)).count()
    };
    test.wait(&mut server, "print everything", |_| {
        printed.extend(output.read().unwrap());
        count(&printed, "שלום é") >= 200
    });
    // Paper does not always print what is said in order.
    for number in 0..200 {
        let times = count(&printed, &format!("שלום é {number}."));
        assert_eq!(times, 1, "{name} printed {number}");
    }
    assert!(test.run_folder().join("output.earlier.log").exists());

    // As another program would find it.
    let mut found = Server::find(&test.run_folder())
        .unwrap()
        .expect("found again");
    assert_eq!(found.pid(), server.pid());
    assert_eq!(found.run("list").unwrap(), players);
    // Minecraft waits until changed workstations are written before it stops, so a pause must let go.
    let player = player::join(test.port, "Steve");
    test.wait(&mut server, "show who is online", |server| {
        server.stats().unwrap().players == ["Steve"]
    });
    let_run(Duration::from_secs(2));
    found.pause_saving(LIMIT * 2).unwrap();
    found
        .run("setblock 3002 90 3000 minecraft:composter")
        .unwrap();
    found.stop().unwrap();
    test.wait(&mut server, "stop", |server| !server.is_running());
    drop(player);
    assert_eq!(server.exit_code(), Some(0));
    assert_eq!(test.ended(), End::Stopped);
    assert!(Server::find(&test.run_folder()).unwrap().is_none());
    assert!(test.folder.join("world/level.dat").is_file());
}

fn stops_while_starting(name: &str, one_at_a_time: &Mutex<()>) {
    let _guard = one_at_a_time
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let test = Test::new(name);
    let mut server = test.start(Duration::ZERO);
    // Halfway: Minecraft runs, and would lose the world if it were cut off.
    test.wait(&mut server, "load its world", |server| {
        fs::read_to_string(server.output())
            .unwrap()
            .contains("Preparing level")
    });
    let doing = server.stack_trace().unwrap();
    assert!(doing.contains("\tat "), "{name}: {doing}");
    server.stop().unwrap();
    test.wait(&mut server, "stop", |server| !server.is_running());
    let output = fs::read_to_string(server.output()).unwrap();
    assert!(
        output.contains("Saving worlds") || output.contains("Saving chunks"),
        "{output}"
    );
}

fn stops_when_nobody_is_connected(name: &str, one_at_a_time: &Mutex<()>) {
    let _guard = one_at_a_time
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let test = Test::new(name);
    let idle = Duration::from_secs(3);
    let mut server = test.start(idle);
    // Connected all through the start, which takes longer than the idle stop.
    test.wait(&mut server, "take a connection", |server| {
        server.state().is_ok()
    });
    test.wait_until_ready(&mut server);
    assert!(
        !until(idle * 2, || !server.is_running()),
        "{name} stopped with somebody connected"
    );
    drop(server);

    let mut server = Server::find(&test.run_folder())
        .unwrap()
        .expect("still running");
    test.wait(&mut server, "stop by itself", |server| !server.is_running());
    let output = fs::read_to_string(server.output()).unwrap();
    assert!(output.contains("Nobody has been connected"), "{output}");
    assert!(!output.contains("did not stop"), "{output}");
}

fn tells_how_it_ended(name: &str, one_at_a_time: &Mutex<()>) {
    let _guard = one_at_a_time
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let test = Test::new(name);

    // Without the second one, some versions lose their main thread and hang.
    let starved = ["-XX:MaxMetaspaceSize=12m", "-XX:+ExitOnOutOfMemoryError"];
    assert_eq!(
        test.run_to_end(test.launch_with(starved)),
        End::OutOfMemory,
        "{name}"
    );

    let taken = TcpListener::bind((Ipv4Addr::LOCALHOST, test.port)).unwrap();
    let end = test.run_to_end(test.launch(Duration::ZERO));
    assert!(matches!(end, End::NeverReady { .. }), "{name}: {end:?}");
    drop(taken);

    // Paper has its own watchdog, which writes no crash report.
    if !name.starts_with("paper") {
        // Minecraft crashes on purpose when one tick takes longer than this.
        let properties = test.folder.join("server.properties");
        let mut settings = fs::read_to_string(&properties).unwrap();
        settings.push_str("max-tick-time=1\n");
        fs::write(&properties, settings).unwrap();
        match test.run_to_end(test.launch(Duration::ZERO)) {
            // On a slow computer its first save, before it is ready, already takes too long.
            End::Crashed { report }
            | End::NeverReady {
                report: Some(report),
            } => {
                let report = fs::read_to_string(report).unwrap();
                assert!(report.contains("Minecraft Crash Report"), "{report}");
            }
            end => panic!("{name}: {end:?}"),
        }
    }

    let test = Test::new(name);
    let mut server = test.start(Duration::ZERO);
    test.wait(&mut server, "take a connection", |server| {
        server.state().is_ok()
    });
    server.kill().unwrap();
    test.wait(&mut server, "stop", |server| !server.is_running());
    assert_eq!(test.ended(), End::Killed, "{name}");
}

struct Test {
    name: String,
    folder: PathBuf,
    port: u16,
}

impl Test {
    fn new(name: &str) -> Self {
        let servers =
            std::env::var_os("MCRUN_SERVERS").expect("MCRUN_SERVERS is set");
        let folder = PathBuf::from(servers).join(name);
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        fs::write(folder.join("eula.txt"), "eula=true\n").unwrap();
        fs::write(
            folder.join("server.properties"),
            format!(
                "server-ip=127.0.0.1\nserver-port={port}\nonline-mode=false\nlevel-type=flat\n\
                 view-distance=3\nsimulation-distance=3\nspawn-protection=0\nwhite-list=false\n"
            ),
        )
        .unwrap();
        Self {
            name: name.to_owned(),
            folder,
            port,
        }
    }

    /// The files with the world in them, with their size and when they were last written.
    fn regions(&self) -> Vec<(PathBuf, u64, SystemTime)> {
        let mut found = Vec::new();
        let mut folders: Vec<_> = fs::read_dir(&self.folder)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| {
                path.is_dir()
                    && path
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with("world")
            })
            .collect();
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    folders.push(path);
                } else if path
                    .extension()
                    .is_some_and(|end| end == "mca" || end == "mcc")
                {
                    let file = fs::metadata(&path).unwrap();
                    found.push((path, file.len(), file.modified().unwrap()));
                }
            }
        }
        assert!(!found.is_empty());
        found.sort();
        found
    }

    fn run_folder(&self) -> PathBuf {
        self.folder.join("run")
    }

    fn ended(&self) -> End {
        Server::ended(&self.run_folder()).unwrap().expect("ended")
    }

    /// Runs a server that ends by itself, and tells how.
    fn run_to_end(&self, start: Start) -> End {
        let mut server = start.start().unwrap();
        assert_eq!(Server::ended(&self.run_folder()).unwrap(), None);
        self.wait(&mut server, "stop by itself", |server| !server.is_running());
        self.ended()
    }

    fn launch(&self, idle_stop: Duration) -> Start {
        self.launch_with([]).idle_stop(idle_stop)
    }

    fn launch_with(
        &self,
        java_args: impl IntoIterator<Item = &'static str>,
    ) -> Start {
        let launch =
            fs::read_to_string(self.folder.join("launch.txt")).unwrap();
        let mut lines = launch.lines();
        Start::new(lines.next().unwrap(), &self.folder, self.run_folder())
            .args(java_args)
            .args(lines)
            .idle_stop(Duration::ZERO)
    }

    fn start(&self, idle_stop: Duration) -> Server {
        self.launch(idle_stop).start().unwrap()
    }

    fn wait_until_ready(&self, server: &mut Server) {
        self.wait(server, "be ready", |server| match server.state() {
            Ok(State::Ready) => true,
            Ok(State::Starting) => false,
            other => panic!("{}: {other:?}", self.name),
        });
    }

    fn wait(
        &self,
        server: &mut Server,
        what: &str,
        mut done: impl FnMut(&mut Server) -> bool,
    ) {
        let mut is_done = false;
        until(LIMIT, || {
            is_done = done(server);
            // Without the add-on no wait ever ends.
            let output =
                fs::read_to_string(server.output()).unwrap_or_default();
            assert!(
                is_done || !output.contains("[mcrun] Not connected"),
                "{}: {output}",
                self.name
            );
            is_done || !(what.starts_with("stop") || server.is_running())
        });
        if !is_done {
            let output =
                fs::read_to_string(server.output()).unwrap_or_default();
            let lines: Vec<_> = output.lines().collect();
            let end = lines[lines.len().saturating_sub(25)..].join("\n");
            panic!(
                "{} did not {what} (exit {:?})\n{end}",
                self.name,
                server.exit_code()
            );
        }
    }
}

/// Time for Minecraft to load and save, which it does not tell about.
fn let_run(time: Duration) {
    until(time, || false);
}

impl Drop for Test {
    /// A failed test leaves no server behind.
    fn drop(&mut self) {
        if let Ok(Some(mut server)) = Server::find(&self.run_folder()) {
            let _ = server.kill();
            until(Duration::from_secs(10), || !server.is_running());
        }
    }
}
