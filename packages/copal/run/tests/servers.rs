//! Every kind of server we support, for real. `COPAL_RUN_SERVERS` names a folder with one folder per
//! server below, each with a `launch.txt`: the path to Java, then one argument per line.
//! `cargo test -p copal-run --test servers -- --test-threads=2`
#![allow(
    clippy::disallowed_methods,
    reason = "no crash cuts off a test's files"
)]

mod player;
mod waiting;

use std::{
    fs,
    net::{Ipv4Addr, TcpListener},
    panic::resume_unwind,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    time::{Duration, SystemTime},
};

use copal_run::{
    End, Event, Events, Output, RemoteError, Server, Start, StartError, State,
    ping::Ping,
};
#[cfg(windows)]
use futures::{StreamExt, stream::FuturesUnordered};
use rsfx::clock;
#[cfg(windows)]
use std::net::SocketAddrV4;
#[cfg(windows)]
use tokio::net::UdpSocket;
use tokio::{sync::Mutex, task::LocalSet};
use waiting::until;

const LIMIT: Duration = Duration::from_mins(4);

macro_rules! servers {
    ($($module:ident $folder:literal $(+ $more:ident)*)*) => {$(
        mod $module {
            // The tests of one server share its folder.
            static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

            #[tokio::test]
            async fn takes_commands_and_stops() {
                super::run($folder, &ONE_AT_A_TIME, super::takes_commands_and_stops).await;
            }

            #[tokio::test]
            async fn stops_while_starting() {
                super::run($folder, &ONE_AT_A_TIME, super::stops_while_starting).await;
            }

            #[tokio::test]
            async fn stops_when_nobody_is_connected() {
                super::run($folder, &ONE_AT_A_TIME, super::stops_when_nobody_is_connected).await;
            }

            #[cfg(windows)]
            #[tokio::test]
            async fn connects_over_pipes() {
                super::run($folder, &ONE_AT_A_TIME, super::connects_over_pipes).await;
            }

            #[cfg(windows)]
            #[tokio::test]
            async fn plays_through_a_relay() {
                super::run($folder, &ONE_AT_A_TIME, super::plays_through_a_relay).await;
            }

            #[cfg(target_os = "linux")]
            #[tokio::test]
            async fn a_cut_write_leaves_the_old_data() {
                super::run($folder, &ONE_AT_A_TIME, super::a_cut_write_leaves_the_old_data).await;
            }

            #[tokio::test]
            async fn tells_how_it_ended() {
                super::run($folder, &ONE_AT_A_TIME, super::tells_how_it_ended).await;
            }

            $(#[tokio::test]
            async fn $more() {
                super::run($folder, &ONE_AT_A_TIME, super::$more).await;
            })*
        }
    )*};
}

servers! {
    vanilla_1_8_9 "vanilla-1.8.9" + writes_everything_before_a_pause
    vanilla_1_12_2 "vanilla-1.12.2" + writes_everything_before_a_pause
    vanilla_1_16_5 "vanilla-1.16.5"
    vanilla_1_20_1 "vanilla-1.20.1"
    vanilla_1_21_1 "vanilla-1.21.1"
    vanilla_1_21_11 "vanilla-1.21.11"
    vanilla_26_4_1 "vanilla-26.4.1"
    paper_1_12_2 "paper-1.12.2" + writes_everything_before_a_pause
    paper_1_16_5 "paper-1.16.5"
    paper_1_20_1 "paper-1.20.1"
    paper_1_21_1 "paper-1.21.1"
    paper_1_21_11 "paper-1.21.11"
    paper_26_4_1 "paper-26.4.1"
    fabric_1_16_5 "fabric-1.16.5"
    fabric_1_21_1 "fabric-1.21.1"
    fabric_26_4_1 "fabric-26.4.1"
    forge_1_12_2 "forge-1.12.2" + writes_everything_before_a_pause
    forge_1_20_1 "forge-1.20.1"
    forge_1_21_1 "forge-1.21.1"
    neoforge_21_1 "neoforge-21.1"
    neoforge_26_4_1 "neoforge-26.4.1"
}

/// They miss something that the tests above need. Before 1.8 a server has no stats, and runs commands
/// beside its main thread.
macro_rules! old_servers {
    ($($module:ident $folder:literal: $($test:ident)*;)*) => {$(
        mod $module {
            static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

            $(#[tokio::test]
            async fn $test() {
                super::run($folder, &ONE_AT_A_TIME, super::$test).await;
            })*
        }
    )*};
}

old_servers! {
    vanilla_1_6_4 "vanilla-1.6.4": writes_everything_before_a_pause stops_while_starting;
    vanilla_1_7_10 "vanilla-1.7.10":
        writes_everything_before_a_pause stops_while_starting takes_no_commands_in_its_last_save
        never_runs_beside_another
        // This happens before Minecraft loads, so it is the same for every server.
        never_runs_without_a_record;
    paper_1_7_10 "paper-1.7.10": writes_everything_before_a_pause stops_while_starting;
    forge_1_7_10 "forge-1.7.10": writes_everything_before_a_pause stops_while_starting;
    paper_1_8_8 "paper-1.8.8": writes_everything_before_a_pause stops_while_starting;
    paper_1_9_4 "paper-1.9.4": writes_everything_before_a_pause stops_while_starting;
    paper_1_11_2 "paper-1.11.2": writes_everything_before_a_pause stops_while_starting;
}

/// Runs `test`, and leaves no server behind when it fails.
async fn run<T: Future<Output = ()> + 'static>(
    name: &'static str,
    one_at_a_time: &Mutex<()>,
    test: fn(&'static str) -> T,
) {
    let _guard = one_at_a_time.lock().await;
    let tests = LocalSet::new();
    let test = tests.spawn_local(test(name));
    let result = tests.run_until(test).await;
    let run_folder = folder(name).join("run");
    if let Ok(Some(server)) = Server::find(&run_folder).await {
        let _ = server.kill().await;
        until(Duration::from_secs(10), async || {
            !server.is_running().unwrap()
        })
        .await;
    }
    if let Err(error) = result {
        resume_unwind(error.into_panic());
    }
}

fn folder(name: &str) -> PathBuf {
    let servers = std::env::var_os("COPAL_RUN_SERVERS")
        .expect("COPAL_RUN_SERVERS is set");
    PathBuf::from(servers).join(name)
}

async fn takes_commands_and_stops(name: &'static str) {
    let test = Test::new(name);
    let launch = test.launch(Duration::ZERO).output_limit(4000);
    let server = launch.start().await.unwrap();
    assert!(matches!(
        test.launch(Duration::ZERO).start().await,
        Err(StartError::AlreadyRunning)
    ));
    test.wait(&server, "take a connection", async |server| {
        server.state().await.is_ok()
    })
    .await;
    assert!(
        matches!(server.run("list").await, Err(RemoteError::Refused(_))),
        "{name} was ready at once"
    );
    assert!(matches!(server.stats().await, Err(RemoteError::Refused(_))));
    let mut events = server.events().await.unwrap();
    test.hear(&mut events, Event::State(State::Ready)).await;
    test.wait_until_ready(&server).await;

    // A long answer, then a short one.
    assert!(!server.run("help").await.unwrap().is_empty());
    let players = server.run("list").await.unwrap();
    assert!(
        players.contains("There are 0"),
        "{name} answered {players:?}"
    );

    // Faster for a moment, while it catches up on a slow start.
    test.wait(&server, "run at 20 ticks a second", async |server| {
        (15.0..25.0).contains(&server.stats().await.unwrap().ticks_per_second)
    })
    .await;
    let stats = server.stats().await.unwrap();
    assert!(stats.players.is_empty(), "{name}: {stats:?}");
    assert!(!stats.tick_time.is_zero(), "{name}: {stats:?}");
    assert!(stats.tick_time <= stats.longest_tick, "{name}: {stats:?}");
    assert!(stats.memory_used > 0 && stats.memory_used <= stats.memory_limit);
    test.answers_a_ping().await;
    let player = player::join(test.port, "Steve");
    test.wait(&server, "show who is online", async |server| {
        server.stats().await.unwrap().players == ["Steve"]
    })
    .await;
    test.hear(&mut events, Event::Players(vec!["Steve".into()]))
        .await;
    drop(player);
    test.wait(&server, "show who left", async |server| {
        server.stats().await.unwrap().players.is_empty()
    })
    .await;
    test.hear(&mut events, Event::Players(Vec::new())).await;

    assert!(
        stats.frozen_for < Duration::from_secs(1),
        "{name}: {stats:?}"
    );
    let doing = server.stack_trace().await.unwrap();
    assert!(doing.starts_with("Server thread"), "{name}: {doing}");
    assert!(doing.contains("\tat "), "{name}: {doing}");

    // `save-on` says "already" when there was nothing to turn on.
    let already_on = async |server: &Server| {
        server.run("save-on").await.unwrap().contains("already")
    };
    server.pause_saving(Duration::from_mins(1)).await.unwrap();
    assert!(matches!(
        server.pause_saving(Duration::from_mins(1)).await,
        Err(RemoteError::Refused(_))
    ));
    test.hear(&mut events, Event::SavingPaused).await;
    assert!(!already_on(&server).await, "{name}");
    server.run("save-off").await.unwrap();
    server.resume_saving().await.unwrap();
    test.hear(&mut events, Event::SavingResumed).await;
    server.run("say hello").await.unwrap();
    test.hear(&mut events, Event::Printed).await;
    assert!(already_on(&server).await, "{name}");

    // What was copied after this may be half written.
    server.pause_saving(Duration::from_mins(1)).await.unwrap();
    server.run("save-on").await.unwrap();
    assert!(
        matches!(server.resume_saving().await, Err(RemoteError::Refused(_))),
        "{name} hides that saving was on"
    );
    assert!(already_on(&server).await, "{name}");

    // A chunk and its animals are written when everybody leaves it, and a workstation at once,
    // unless saving is paused. Versions without one of these answer with an error.
    let player = player::join(test.port, "Steve");
    test.wait(&server, "show who is online", async |server| {
        server.stats().await.unwrap().players == ["Steve"]
    })
    .await;
    server.run("tp Steve 3000 100 3000").await.unwrap();
    let_run(Duration::from_secs(2)).await;
    server
        .run("summon minecraft:pig 3000 100 3000")
        .await
        .unwrap();
    server.pause_saving(Duration::from_mins(1)).await.unwrap();
    let before = test.regions();
    let answer = server
        .run("setblock 3000 90 3000 minecraft:stone")
        .await
        .unwrap();
    assert!(!answer.contains("not loaded"), "{name}: {answer}");
    server
        .run("setblock 3001 90 3000 minecraft:composter")
        .await
        .unwrap();
    drop(player);
    let mut changed = Vec::new();
    until(Duration::from_secs(5), async || {
        changed = test.regions();
        // Minecraft makes an empty file when it looks for something that was never saved.
        changed.retain(|file| file.1 > 0 && !before.contains(file));
        !changed.is_empty()
    })
    .await;
    assert!(changed.is_empty(), "{name}: {changed:?}");
    server.resume_saving().await.unwrap();

    server.pause_saving(Duration::from_secs(1)).await.unwrap();
    let_run(Duration::from_secs(2)).await;
    assert!(already_on(&server).await, "{name}");
    assert!(matches!(
        server.resume_saving().await,
        Err(RemoteError::Refused(_))
    ));
    // Nor does it end the pause that somebody else started since.
    let other = Server::find(&test.run_folder()).await.unwrap().unwrap();
    other.pause_saving(Duration::from_mins(1)).await.unwrap();
    assert!(matches!(
        server.resume_saving().await,
        Err(RemoteError::Refused(_))
    ));
    other.resume_saving().await.unwrap();

    // Small enough to start over many times while this goes on.
    let mut output = Output::last(&test.run_folder(), 0).await.unwrap();
    let mut printed = Vec::new();
    for number in 0..200 {
        server.run(&format!("say שלום é {number}.")).await.unwrap();
        printed.extend(output.read().await.unwrap());
        // The size is looked at once a second.
        if number % 25 == 0 {
            let_run(Duration::from_millis(500)).await;
        }
    }
    let count = |printed: &[String], text: &str| {
        printed.iter().filter(|line| line.contains(text)).count()
    };
    test.wait(&server, "print everything", async |_| {
        printed.extend(output.read().await.unwrap());
        count(&printed, "שלום é") >= 200
    })
    .await;
    // Beside the main thread, a command changes the world in the middle of a tick.
    let beside = printed.iter().find(|line| line.contains("[copal-run "));
    assert_eq!(beside, None, "{name}");
    // Paper does not always print what is said in order.
    for number in 0..200 {
        let times = count(&printed, &format!("שלום é {number}."));
        assert_eq!(times, 1, "{name} printed {number}");
    }
    assert!(test.run_folder().join("java/output.earlier.log").exists());

    // As another program would find it.
    let found = Server::find(&test.run_folder())
        .await
        .unwrap()
        .expect("found again");
    assert_eq!(found.pid(), server.pid());
    assert_eq!(found.run("list").await.unwrap(), players);
    // Minecraft waits until changed workstations are written before it stops, so a pause must let go.
    let player = player::join(test.port, "Steve");
    test.wait(&server, "show who is online", async |server| {
        server.stats().await.unwrap().players == ["Steve"]
    })
    .await;
    let_run(Duration::from_secs(2)).await;
    found.pause_saving(LIMIT * 2).await.unwrap();
    found
        .run("setblock 3002 90 3000 minecraft:composter")
        .await
        .unwrap();
    found.stop().await.unwrap();
    test.hear(&mut events, Event::State(State::Stopping)).await;
    test.wait(&server, "stop", async |server| {
        !server.is_running().unwrap()
    })
    .await;
    drop(player);
    test.keeps_the_token(&fs::read_to_string(server.output()).unwrap());
    assert_eq!(server.exit_code(), Some(0));
    assert_eq!(test.ended().await, End::Stopped);
    assert!(Server::find(&test.run_folder()).await.unwrap().is_none());
    assert!(test.folder.join("world/level.dat").is_file());
}

async fn writes_everything_before_a_pause(name: &'static str) {
    let test = Test::new(name);
    let world = test.folder.join("world");
    if world.exists() {
        fs::remove_dir_all(&world).unwrap();
    }
    // Bukkit's own saves, once a second.
    fs::write(
        test.folder.join("bukkit.yml"),
        "ticks-per:\n  autosave: 20\n",
    )
    .unwrap();
    let written = || world.join("level.dat").metadata().unwrap().modified();
    let server = test.start(Duration::ZERO).await;
    test.wait(&server, "take a connection", async |server| {
        server.state().await.is_ok()
    })
    .await;
    test.wait_until_ready(&server).await;
    test.answers_a_ping().await;
    let mut events = server.events().await.unwrap();

    // The chunks around the spawn of a new world, which nobody has saved yet. Their writer takes
    // seconds, and a copy made before it is done misses some.
    server.pause_saving(Duration::from_mins(1)).await.unwrap();
    test.hear(&mut events, Event::SavingPaused).await;
    let paused = (test.regions(), written().unwrap());
    assert!(chunks(&world) >= 600, "{name}: {} chunks", chunks(&world));
    let_run(Duration::from_secs(5)).await;
    let now = (test.regions(), written().unwrap());
    assert!(now == paused, "{name} saved during the pause");
    server.resume_saving().await.unwrap();
    test.hear(&mut events, Event::SavingResumed).await;

    server.pause_saving(Duration::from_secs(1)).await.unwrap();
    test.hear(&mut events, Event::SavingPaused).await;
    test.hear(&mut events, Event::SavingResumed).await;
    assert!(matches!(
        server.resume_saving().await,
        Err(RemoteError::Refused(_))
    ));

    // What was built since the pause has to survive the stop.
    server.pause_saving(LIMIT * 2).await.unwrap();
    let paused = written().unwrap();
    let_run(Duration::from_secs(2)).await;
    server.stop().await.unwrap();
    test.wait(&server, "stop", async |server| {
        !server.is_running().unwrap()
    })
    .await;
    assert_eq!(server.exit_code(), Some(0));
    assert_eq!(test.ended().await, End::Stopped);
    assert!(written().unwrap() > paused, "{name} did not save");
    let output = fs::read_to_string(server.output()).unwrap();
    assert!(!output.contains("Unknown command"), "{name}: {output}");
}

/// How many chunks the files of a world's first dimension hold. Each starts with where its chunks
/// are, and 0 for those it does not have.
fn chunks(world: &Path) -> usize {
    let regions = fs::read_dir(world.join("region")).unwrap();
    let held = regions.map(|file| {
        let file = fs::read(file.unwrap().path()).unwrap();
        let places = file.get(..4096).unwrap_or_default().chunks(4);
        places
            .filter(|place| place.iter().any(|&byte| byte != 0))
            .count()
    });
    held.sum()
}

/// Our own user may use the pipes of a sandbox too, so this needs none.
#[cfg(windows)]
async fn connects_over_pipes(name: &'static str) {
    let test = Test::new(name);
    let start = test.launch(Duration::ZERO).sandbox("S-1-15-3-1");
    let server = start.start().await.unwrap();
    test.wait(&server, "take a connection", async |server| {
        server.state().await.is_ok()
    })
    .await;
    let mut events = server.events().await.unwrap();
    test.hear(&mut events, Event::State(State::Ready)).await;
    assert!(server.run("list").await.unwrap().contains("There are 0"));

    // Another program at the same time, which only has the run folder.
    let found = Server::find(&test.run_folder()).await.unwrap().unwrap();
    assert!(!found.run("help").await.unwrap().is_empty());
    drop(server);
    // The connection we dropped ends, and the other one goes on.
    while events.next().await.is_some() {}
    found.stop().await.unwrap();
    test.wait(&found, "stop", async |server| !server.is_running().unwrap())
        .await;
    assert_eq!(test.ended().await, End::Stopped);
}

/// The server only knows the address we made up, and a ban on it counts.
#[cfg(windows)]
async fn plays_through_a_relay(name: &'static str) {
    let test = Test::new(name);
    // Minecraft answers over UDP too then.
    let properties = test.folder.join("server.properties");
    let settings = fs::read_to_string(&properties).unwrap();
    let query = format!("enable-query=true\nquery.port={}\n", test.port);
    fs::write(&properties, settings + &query).unwrap();
    let start = test.launch(Duration::ZERO).sandbox("S-1-15-3-1");
    let server = start.start().await.unwrap();
    test.wait(&server, "take a connection", async |server| {
        server.state().await.is_ok()
    })
    .await;
    test.wait_until_ready(&server).await;
    let public = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0));
    let public = public.await.unwrap();
    let public_udp = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let port = public.local_addr().unwrap().port();
    let real = Ipv4Addr::new(203, 0, 113, 5).into();
    let minecraft = SocketAddrV4::new(Ipv4Addr::LOCALHOST, test.port);
    let brings_in = async {
        let mut players = FuturesUnordered::new();
        loop {
            tokio::select! {
                player = public.accept() => {
                    let player = player.unwrap().0;
                    player.set_nodelay(true).unwrap();
                    players.push(server.bring_in(player, real, minecraft, b"key"));
                }
                Some(_) = players.next(), if !players.is_empty() => {}
            }
        }
    };
    let join = async || {
        // It refuses an address that comes back within 4 seconds.
        if name.starts_with("paper") {
            let_run(Duration::from_secs(5)).await;
        }
        tokio::task::spawn_blocking(move || player::join(port, "Steve")).await
    };
    let plays = async {
        let asks = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        asks.connect(public_udp.local_addr().unwrap())
            .await
            .unwrap();
        // Asks for a number to use in the next question.
        asks.send(b"\xfe\xfd\x09\0\0\0\x01").await.unwrap();
        let mut answer = [0; 100];
        let answered = asks.recv(&mut answer);
        clock::timeout(Duration::from_secs(10), answered)
            .await
            .unwrap_or_else(|_| panic!("{name} did not answer over UDP"))
            .unwrap();
        assert_eq!(&answer[..5], b"\x09\0\0\0\x01");

        let _player = join().await.unwrap();
        // Paper writes it a moment after the player is in.
        test.wait(&server, "tell who came in", async |server| {
            let output = fs::read_to_string(server.output()).unwrap();
            output.contains("Steve[/")
        })
        .await;
        let output = fs::read_to_string(server.output()).unwrap();
        let came = output.split("Steve[/").nth(1).unwrap();
        let address = came.split(':').next().unwrap();
        assert!(address.starts_with("127."), "{name}: {address}");
        assert!(!address.starts_with("127.0."), "{name}: {address}");
        assert!(!output.contains("203.0.113.5"), "{name}");

        server.run(&format!("ban-ip {address}")).await.unwrap();
        test.wait(&server, "throw out who is banned", async |server| {
            server.stats().await.unwrap().players.is_empty()
        })
        .await;
        let again = join().await;
        server.run(&format!("pardon-ip {address}")).await.unwrap();
        assert!(again.is_err(), "{name} let in who is banned");
        let _player = join().await.unwrap();
        server.stop().await.unwrap();
        test.wait(&server, "stop", async |server| {
            !server.is_running().unwrap()
        })
        .await;
    };
    let plays = async {
        tokio::select! {
            () = plays => {}
            () = brings_in => unreachable!(),
        }
    };
    let relays_udp = server.relay_udp(&public_udp, minecraft, b"key");
    let ((), udp) = tokio::join!(plays, relays_udp);
    assert!(matches!(udp, Err(RemoteError::Disconnected)), "{udp:?}");
}

/// What a power cut does to a file that is being written, without the power cut.
#[cfg(target_os = "linux")]
async fn a_cut_write_leaves_the_old_data(name: &'static str) {
    let test = Test::new(name);
    let server = test.start(Duration::ZERO).await;
    test.wait(&server, "take a connection", async |server| {
        server.state().await.is_ok()
    })
    .await;
    test.wait_until_ready(&server).await;
    // Names that do not compress well.
    let add = async |from: u32, to: u32| {
        for number in from..to {
            let name = number.wrapping_mul(2_654_435_761);
            let add = format!("scoreboard objectives add x{name:08x} dummy");
            server.run(&add).await.unwrap();
        }
        server.run("save-all flush").await.unwrap();
        let_run(Duration::from_secs(2)).await;
    };
    add(0, 1).await;
    let file = test.saved("scoreboard.dat");
    let before = fs::read(&file).unwrap();

    largest_file(server.pid().unwrap(), 512);
    add(1, 300).await;
    largest_file(server.pid().unwrap(), libc::RLIM_INFINITY);
    assert!(before.len() < 512, "{name}: {}", before.len());
    assert!(fs::read(&file).unwrap() == before, "{name} lost {file:?}");

    add(300, 301).await;
    assert!(fs::metadata(&file).unwrap().len() > 512, "{name}");
    server.stop().await.unwrap();
    test.wait(&server, "stop", async |server| {
        !server.is_running().unwrap()
    })
    .await;
    assert_eq!(test.ended().await, End::Stopped);
    // Only now, as it also saves by itself while it runs.
    let folder = fs::read_dir(file.parent().unwrap()).unwrap();
    for left in folder.map(|entry| entry.unwrap().path()) {
        let left = left.to_string_lossy().into_owned();
        assert!(!left.ends_with(".copal-run"), "{name} left {left}");
    }
}

/// Every longer write of that process fails halfway.
#[cfg(target_os = "linux")]
fn largest_file(pid: u32, bytes: libc::rlim_t) {
    let limit = libc::rlimit {
        rlim_cur: bytes,
        rlim_max: libc::RLIM_INFINITY,
    };
    // SAFETY: `limit` lives longer than the call, and it asks for nothing back.
    let set = unsafe {
        libc::prlimit(
            pid.cast_signed(),
            libc::RLIMIT_FSIZE,
            &raw const limit,
            std::ptr::null_mut(),
        )
    };
    assert_eq!(set, 0, "{}", std::io::Error::last_os_error());
}

async fn stops_while_starting(name: &'static str) {
    let test = Test::new(name);
    let server = test.start(Duration::ZERO).await;
    // Halfway: Minecraft runs, and would lose the world if it were cut off.
    test.wait(&server, "load its world", async |server| {
        fs::read_to_string(server.output())
            .unwrap()
            .contains("Preparing level")
    })
    .await;
    let doing = server.stack_trace().await.unwrap();
    assert!(doing.contains("\tat "), "{name}: {doing}");
    server.stop().await.unwrap();
    test.wait(&server, "stop", async |server| {
        !server.is_running().unwrap()
    })
    .await;
    let output = fs::read_to_string(server.output()).unwrap();
    assert!(
        output.contains("Saving worlds") || output.contains("Saving chunks"),
        "{output}"
    );
}

async fn stops_when_nobody_is_connected(name: &'static str) {
    let test = Test::new(name);
    let idle = Duration::from_secs(3);
    let server = test.start(idle).await;
    // Connected all through the start, which takes longer than the idle stop.
    test.wait(&server, "take a connection", async |server| {
        server.state().await.is_ok()
    })
    .await;
    test.wait_until_ready(&server).await;
    assert!(
        !until(idle * 2, async || !server.is_running().unwrap()).await,
        "{name} stopped with somebody connected"
    );
    drop(server);

    let server = Server::find(&test.run_folder())
        .await
        .unwrap()
        .expect("still running");
    test.wait(&server, "stop by itself", async |server| {
        !server.is_running().unwrap()
    })
    .await;
    let output = fs::read_to_string(server.output()).unwrap();
    assert!(output.contains("Nobody has been connected"), "{output}");
    assert!(!output.contains("did not stop"), "{output}");
}

async fn tells_how_it_ended(name: &'static str) {
    let test = Test::new(name);

    // Without the second one, some versions lose their main thread and hang.
    let starved = ["-XX:MaxMetaspaceSize=12m", "-XX:+ExitOnOutOfMemoryError"];
    assert_eq!(
        test.run_to_end(test.launch_with(starved)).await,
        End::OutOfMemory,
        "{name}"
    );

    let taken = TcpListener::bind((Ipv4Addr::LOCALHOST, test.port)).unwrap();
    let end = test.run_to_end(test.launch(Duration::ZERO)).await;
    assert!(matches!(end, End::NeverReady { .. }), "{name}: {end:?}");
    drop(taken);

    // Paper has its own watchdog, which writes no crash report.
    if !name.starts_with("paper") {
        // Minecraft crashes on purpose when one tick takes longer than this.
        let properties = test.folder.join("server.properties");
        let mut settings = fs::read_to_string(&properties).unwrap();
        settings.push_str("max-tick-time=1\n");
        fs::write(&properties, settings).unwrap();
        match test.run_to_end(test.launch(Duration::ZERO)).await {
            // On a slow computer its first save, before it is ready, already takes too long.
            End::Crashed { report }
            | End::NeverReady {
                report: Some(report),
            } => {
                let report = fs::read_to_string(report).unwrap();
                assert!(report.contains("Minecraft Crash Report"), "{report}");
                test.keeps_the_token(&report);
            }
            end => panic!("{name}: {end:?}"),
        }
    }

    let test = Test::new(name);
    let server = test.start(Duration::ZERO).await;
    test.wait(&server, "take a connection", async |server| {
        server.state().await.is_ok()
    })
    .await;
    server.kill().await.unwrap();
    test.wait(&server, "stop", async |server| {
        !server.is_running().unwrap()
    })
    .await;
    assert_eq!(test.ended().await, End::Killed, "{name}");
}

/// As when we crash right after we started Java, or may not look at it. The next start sees no server,
/// so the two would share a world.
async fn never_runs_without_a_record(name: &'static str) {
    let test = Test::new(name);
    let printed = test.folder.join("unrecorded.log");
    let output = fs::File::create(&printed).unwrap();
    let (sender, started) = mpsc::channel();
    let start = test.launch(Duration::ZERO).start_with(move |launch| {
        let java = Command::new(launch.java)
            .args(launch.args)
            .current_dir(launch.folder)
            .stdin(Stdio::null())
            .stdout(output.try_clone()?)
            .stderr(output)
            .spawn()?;
        sender.send(java).unwrap();
        Ok(i32::MAX as u32)
    });
    assert!(start.await.is_err());
    let mut java = started.recv().unwrap();

    let server = test.start(Duration::ZERO).await;
    let ended = until(Duration::from_secs(60), async || {
        java.try_wait().unwrap().is_some()
    })
    .await;
    if !ended {
        java.kill().unwrap();
        java.wait().unwrap();
    }
    // Two that both run Minecraft fight over the port, so one of them ends anyway.
    let printed = fs::read_to_string(printed).unwrap();
    assert!(printed.contains("Nobody wrote down"), "{name}: {printed}");
    assert!(!printed.contains("minecraft server"), "{name}: {printed}");
    test.wait_until_ready(&server).await;
    server.stop().await.unwrap();
    test.wait(&server, "stop", async |server| {
        !server.is_running().unwrap()
    })
    .await;
    assert_eq!(test.ended().await, End::Stopped, "{name}");
}

/// As when our record is lost. Before 1.16, Minecraft lets two servers run on one world.
async fn never_runs_beside_another(name: &'static str) {
    let test = Test::new(name);
    let first = test.start(Duration::ZERO).await;
    test.wait(&first, "take a connection", async |server| {
        server.state().await.is_ok()
    })
    .await;
    test.wait_until_ready(&first).await;
    fs::remove_file(test.run_folder().join("process")).unwrap();

    let second = test.launch(Duration::ZERO).start().await;
    let found = Server::find(&test.run_folder()).await.unwrap();
    // With a run folder of its own, only the lock in the folder of the server is left.
    let other = test.folder.join("other-run");
    let third = test.launch_in(&other, []).start().await.unwrap();
    let ended = until(Duration::from_secs(60), async || {
        !third.is_running().unwrap()
    })
    .await;
    let printed = fs::read_to_string(Output::file(&other)).unwrap();
    // As a backup does.
    let lock = fs::read(test.folder.join("copal-run.lock"));
    let refused = matches!(second, Err(StartError::AlreadyRunning));
    let Some(found) = found else {
        first.stop().await.unwrap();
        panic!("{name}: nobody finds it");
    };
    let answer = found.run("list").await;
    let killed = found.kill().await;
    found.stop().await.unwrap();
    test.wait(&found, "stop", async |server| !server.is_running().unwrap())
        .await;
    assert!(refused, "{name}: a second one started");
    assert_eq!(found.pid(), None, "{name}");
    assert!(answer.is_ok(), "{name}: {answer:?}");
    assert!(killed.is_err(), "{name}");
    lock.unwrap();
    assert!(ended, "{name}: {printed}");
    assert!(printed.contains("Another server runs"), "{name}: {printed}");
    assert!(!printed.contains("minecraft server"), "{name}: {printed}");
    let end = Server::ended(&other).await.unwrap();
    assert_eq!(end, Some(End::NeverReady { report: None }), "{name}");
    assert_eq!(test.ended().await, End::Stopped, "{name}");
}

async fn takes_no_commands_in_its_last_save(name: &'static str) {
    let test = Test::new(name);
    let server = test.start(Duration::ZERO).await;
    test.wait(&server, "take a connection", async |server| {
        server.state().await.is_ok()
    })
    .await;
    test.wait_until_ready(&server).await;
    assert!(matches!(server.stats().await, Err(RemoteError::Refused(_))));
    server.stop().await.unwrap();
    let mut refused = false;
    // Without a break, as its last save does not take long.
    let ends = async {
        loop {
            match server.run("list").await {
                Ok(_) => assert!(!refused, "{name} took a command again"),
                Err(RemoteError::Refused(_)) if !refused => {
                    refused = true;
                    // It may be gone before it answers.
                    let _ = server.stop().await;
                }
                Err(RemoteError::Refused(_)) => {}
                Err(RemoteError::Disconnected | RemoteError::Unreachable) => {
                    return;
                }
                Err(error) => panic!("{name}: {error}"),
            }
        }
    };
    clock::timeout(LIMIT, ends).await.expect("it stops");
    assert!(refused, "{name} says no while it saves");
    test.wait(&server, "stop", async |server| {
        !server.is_running().unwrap()
    })
    .await;
    let output = fs::read_to_string(server.output()).unwrap();
    assert!(!output.contains("The stop command failed"), "{output}");
    assert_eq!(test.ended().await, End::Stopped, "{name}");
}

struct Test {
    name: String,
    folder: PathBuf,
    port: u16,
}

impl Test {
    fn new(name: &str) -> Self {
        let folder = folder(name);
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

    /// Where that is differs per version.
    #[cfg(target_os = "linux")]
    fn saved(&self, name: &str) -> PathBuf {
        let mut folders = vec![self.folder.join("world")];
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    folders.push(path);
                } else if path.file_name().is_some_and(|file| file == name) {
                    return path;
                }
            }
        }
        panic!("{} never saved {name}", self.name);
    }

    fn run_folder(&self) -> PathBuf {
        self.folder.join("run")
    }

    async fn answers_a_ping(&self) {
        let version = self.name.split_once('-').unwrap().1;
        let old = version.starts_with("1.6.");
        let mut ping = Ping::new("127.0.0.1", self.port);
        if old {
            ping = ping.protocol_before_1_7(78);
        }
        // Minecraft only counts its players from the first tick on.
        let mut answer = None;
        until(Duration::from_secs(10), async || {
            answer = Some(ping.send().await.unwrap());
            answer.as_ref().unwrap().players.is_some()
        })
        .await;
        let status = answer.unwrap();
        let players = status.players.as_ref().unwrap();
        assert_eq!((players.online, players.max), (0, 20), "{}", self.name);
        assert!(status.description.is_some(), "{}", self.name);
        let named = &status.version.as_ref().unwrap().name;
        assert!(named.contains(version), "{} is {named}", self.name);
        assert_eq!(status.ping.is_none(), old, "{}", self.name);
    }

    /// Waits until the server tells about it.
    async fn hear(&self, events: &mut Events, wanted: Event) {
        let mut heard = Vec::new();
        let hears = async {
            while let Some(event) = events.next().await {
                if event == wanted {
                    return true;
                }
                heard.push(event);
            }
            false
        };
        let told = clock::timeout(LIMIT, hears).await == Ok(true);
        assert!(told, "{} never told {wanted:?}, but {heard:?}", self.name);
    }

    /// People share these texts when they ask for help.
    fn keeps_the_token(&self, text: &str) {
        let settings = self.run_folder().join("agent/agent.properties");
        let settings = fs::read_to_string(settings).unwrap();
        let token = settings.lines().next().unwrap();
        let token = token.strip_prefix("token=").unwrap();
        assert!(!text.contains(token), "{} shows its token", self.name);
    }

    async fn ended(&self) -> End {
        Server::ended(&self.run_folder())
            .await
            .unwrap()
            .expect("ended")
    }

    /// Runs a server that ends by itself, and tells how.
    async fn run_to_end(&self, start: Start) -> End {
        let server = start.start().await.unwrap();
        assert_eq!(Server::ended(&self.run_folder()).await.unwrap(), None);
        self.wait(&server, "stop by itself", async |server| {
            !server.is_running().unwrap()
        })
        .await;
        self.ended().await
    }

    fn launch(&self, idle_stop: Duration) -> Start {
        self.launch_with([]).idle_stop(idle_stop)
    }

    fn launch_with(
        &self,
        java_args: impl IntoIterator<Item = &'static str>,
    ) -> Start {
        self.launch_in(&self.run_folder(), java_args)
    }

    fn launch_in(
        &self,
        run_folder: &Path,
        java_args: impl IntoIterator<Item = &'static str>,
    ) -> Start {
        let launch =
            fs::read_to_string(self.folder.join("launch.txt")).unwrap();
        let mut lines = launch.lines();
        Start::new(lines.next().unwrap(), &self.folder, run_folder)
            .args(java_args)
            .args(lines)
            .idle_stop(Duration::ZERO)
    }

    async fn start(&self, idle_stop: Duration) -> Server {
        self.launch(idle_stop).start().await.unwrap()
    }

    async fn wait_until_ready(&self, server: &Server) {
        self.wait(server, "be ready", async |server| {
            match server.state().await {
                Ok(State::Ready) => true,
                Ok(State::Starting) => false,
                other => panic!("{}: {other:?}", self.name),
            }
        })
        .await;
    }

    async fn wait(
        &self,
        server: &Server,
        what: &str,
        mut done: impl AsyncFnMut(&Server) -> bool,
    ) {
        let mut is_done = false;
        until(LIMIT, async || {
            is_done = done(server).await;
            // Without the add-on no wait ever ends.
            let output =
                fs::read_to_string(server.output()).unwrap_or_default();
            assert!(
                is_done || !output.contains("[copal-run] Not connected"),
                "{}: {output}",
                self.name
            );
            is_done
                || !(what.starts_with("stop") || server.is_running().unwrap())
        })
        .await;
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
async fn let_run(time: Duration) {
    until(time, async || false).await;
}
