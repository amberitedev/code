//! Games that go on when the program that started them ends. A small Java program is the game, and
//! this test program, started once more, is the one that ends.

use std::ffi::OsStr;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use copal_sandbox::minecraft::MinecraftCommand;
use futures::StreamExt;
use rsfx::Fiber;
#[cfg(unix)]
use tokio::io::AsyncReadExt;
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

use super::{GameRow, ProcessMetadata, Stop};
use crate::access::BoxFuture;
use crate::launcher::command_for;
use crate::state::tests::{add_instance, config, engine};
use crate::state::{Engine, InstanceHooks};
use crate::util::rpc::{RpcServer, RpcServerBuilder};

/// The data folder of the program that ends.
const OWNER: &str = "AMBERITE_TEST_GAME_OWNER";
/// Has that program end before it tells Java to start the game.
const EARLY: &str = "AMBERITE_TEST_ENDS_EARLY";
/// Has the game run in the sandbox.
const SANDBOXED: &str = "AMBERITE_TEST_SANDBOXED";
/// Has it start a second game too, both in the sandbox.
const TWO_SANDBOXED: &str = "AMBERITE_TEST_TWO_SANDBOXED";

/// What the App puts in the command of a game without a sandbox.
const REAL_TOKEN: &str = crate::launcher::sandbox::tests::REAL_TOKEN;

/// Does what a test puts in `say`, or prints it, and takes a moment to save when it is asked to close.
const GAME: &str = r#"
import java.io.*;
import java.lang.management.ManagementFactory;
import java.net.*;
import java.nio.file.*;
import java.util.stream.Collectors;
import java.util.stream.Stream;

public class Game {
    /// What another game said to an address of ours.
    static final StringBuffer heard = new StringBuffer();
    static String given;

    public static void main(String[] args) throws Exception {
        given = String.join(" ", args);
        Path say = Paths.get("say");
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            try {
                Thread.sleep(500);
                Files.createFile(Paths.get("saved"));
            } catch (Exception error) {
                error.printStackTrace();
            }
        }));
        System.out.write(new byte[] {(byte) 0xff, '\n'});
        System.out.println("game started");
        while (true) {
            if (Files.exists(say)) {
                String text = new String(Files.readAllBytes(say));
                if (text.equals("quit")) System.exit(0);
                if (!text.isEmpty()) {
                    Files.delete(say);
                    System.out.println(answer(text));
                }
            }
            Thread.sleep(20);
        }
    }

    static String answer(String text) {
        try {
            if (text.startsWith("read ")) {
                Files.readAllBytes(Paths.get(text.substring(5)));
                return "could read it";
            }
            if (text.startsWith("open ")) {
                new RandomAccessFile(text.substring(5), "rw").close();
                return "could open it";
            }
            if (text.startsWith("look for ")) {
                return (commandLines().contains(text.substring(9)) ? "saw " : "no sign of ") + text.substring(9);
            }
            if (text.startsWith("tell ")) {
                String[] parts = text.split(" ", 3);
                try (Socket test = new Socket("127.0.0.1", Integer.parseInt(parts[1]))) {
                    test.getOutputStream().write(answer(parts[2]).getBytes());
                }
                return "told";
            }
            if (text.startsWith("take ")) return "took" + take(text.substring(5).split(" "));
            if (text.equals("what did you hear")) return heard.toString();
            if (text.equals("what were you given")) return given;
            if (text.startsWith("were you given ")) {
                return given.equals("--accessToken " + text.substring(15)) ? "yes, I was" : given;
            }
            if (text.equals("where is the launcher")) {
                return System.getProperty("modrinth.sandboxagent.address");
            }
            if (text.startsWith("close with ")) {
                ProcessBuilder program = new ProcessBuilder(text.substring(11), "--exact",
                    "state::process::outlives::close_the_game", "--nocapture");
                String me = ManagementFactory.getRuntimeMXBean().getName().split("@")[0];
                program.environment().put("AMBERITE_TEST_GAME_TO_CLOSE", me);
                Process running = program.redirectErrorStream(true).start();
                String output = new BufferedReader(new InputStreamReader(running.getInputStream()))
                    .lines().collect(Collectors.joining("\n"));
                return "closed: " + running.waitFor() + " " + output;
            }
            return text.equals("ask the launcher") ? "launcher: " + ask() : text;
        } catch (IOException | InterruptedException | ReflectiveOperationException error) {
            return "failed: " + text;
        }
    }

    /// Of every program that this one can see. Java 8 cannot tell.
    static String commandLines() throws ReflectiveOperationException {
        if (System.getProperty("java.version").startsWith("1.")) return "";
        Class<?> program = Class.forName("java.lang.ProcessHandle");
        StringBuilder lines = new StringBuilder();
        Stream<?> all = (Stream<?>) program.getMethod("allProcesses").invoke(null);
        for (Object one : all.collect(Collectors.toList())) {
            lines.append(program.getMethod("info").invoke(one)).append('\n');
        }
        return lines.toString();
    }

    /// Answers as the launcher at each address that nobody has, and says which those were.
    static String take(String[] addresses) throws IOException {
        StringBuilder taken = new StringBuilder();
        for (String address : addresses) {
            String[] parts = address.split(":");
            ServerSocket server = new ServerSocket();
            try {
                server.bind(new InetSocketAddress(parts[0], Integer.parseInt(parts[1])));
            } catch (BindException error) {
                continue;
            }
            taken.append(" ").append(address);
            Thread thread = new Thread(() -> {
                while (true) {
                    try (Socket socket = server.accept()) {
                        BufferedReader lines = new BufferedReader(new InputStreamReader(socket.getInputStream()));
                        for (String line = lines.readLine(); line != null && !line.isEmpty(); line = lines.readLine()) {
                            heard.append(line);
                        }
                        socket.getOutputStream().write("HTTP/1.1 200 OK\r\n\r\n".getBytes());
                    } catch (IOException error) {
                        error.printStackTrace();
                    }
                }
            });
            thread.setDaemon(true);
            thread.start();
        }
        return taken.toString();
    }

    /// A request without content, which only who knows this game finds wrong.
    static String ask() throws IOException {
        URI launcher = URI.create("http://" + System.getProperty("modrinth.sandboxagent.address"));
        String request = "POST /sandboxapi/open-uri HTTP/1.1\r\nAuthorization: Bearer "
            + System.getProperty("modrinth.sandboxagent.secret") + "\r\n\r\n";
        try (Socket socket = new Socket(launcher.getHost(), launcher.getPort())) {
            socket.getOutputStream().write(request.getBytes());
            return new BufferedReader(new InputStreamReader(socket.getInputStream())).readLine();
        }
    }
}
"#;

/// The folder and version of the Java that `java` on this computer is.
fn java_home() -> (PathBuf, u32) {
    let about = Command::new("java")
        .args(["-XshowSettings:properties", "-version"])
        .output()
        .expect("the engine is built with a JDK");
    let about = String::from_utf8_lossy(&about.stderr).into_owned();
    let property = |name: &str| {
        about
            .lines()
            .find_map(|line| line.trim().strip_prefix(name))
            .unwrap_or_else(|| panic!("no {name:?} in {about}"))
    };
    let version = property("java.specification.version = ");
    // Java 8 says 1.8.
    let version = version.strip_prefix("1.").unwrap_or(version);
    (property("java.home = ").into(), version.parse().unwrap())
}

async fn start(
    engine: &Arc<Engine>,
    sandboxed: bool,
    prepare: impl AsyncFnOnce(&ProcessMetadata, &RpcServer) -> crate::Result<()>,
) -> crate::Result<ProcessMetadata> {
    start_named(engine, "a", sandboxed, |_| {}, prepare).await
}

async fn start_named(
    engine: &Arc<Engine>,
    name: &str,
    sandboxed: bool,
    change: impl FnOnce(&mut MinecraftCommand),
    prepare: impl AsyncFnOnce(&ProcessMetadata, &RpcServer) -> crate::Result<()>,
) -> crate::Result<ProcessMetadata> {
    let id = format!("local:{name}");
    let folder = instance_named(&engine.directories.config_dir, name);
    std::fs::create_dir_all(&folder).unwrap();
    let (home, java_version) = java_home();
    std::fs::write(folder.join("Game.java"), GAME).unwrap();
    // The `java` of a JDK 8 is in a folder of its own.
    let javac = [home.join("bin/javac"), home.join("../bin/javac")]
        .into_iter()
        .find(|javac| {
            javac
                .with_extension(std::env::consts::EXE_EXTENSION)
                .exists()
        })
        .expect("the engine is built with a JDK");
    let compiled = Command::new(javac)
        .arg("Game.java")
        .current_dir(&folder)
        .output()
        .unwrap();
    assert!(compiled.status.success(), "{compiled:?}");

    let rpc_server = RpcServerBuilder::new().launch().await?;
    let mut command = command_for(
        &engine.directories,
        (&id, folder),
        (home.join("bin").join("java"), java_version),
        "Game",
        &rpc_server,
        sandboxed,
    );
    change(&mut command);
    let sandbox_env = if sandboxed {
        engine.sandbox_env.as_ref().unwrap()
    } else {
        &engine.sandbox_env_noop
    };
    engine
        .process_manager
        .insert_new_process(
            Arc::downgrade(engine),
            &id,
            name,
            name,
            sandbox_env,
            sandboxed,
            command,
            // A player's own command around Java
            (cfg!(unix) && !sandboxed).then(|| vec!["env".to_owned()]),
            None,
            Vec::new(),
            false,
            rpc_server,
            prepare,
        )
        .await
}

/// The program that ends while its game runs, when [`leave_a_game`] runs it.
#[tokio::test(flavor = "multi_thread")]
async fn owner() {
    let Some(dir) = std::env::var_os(OWNER) else {
        return;
    };
    let engine = engine(PathBuf::from(dir)).await;
    add_instance(&engine, "local:a", "a").await;
    let early = std::env::var_os(EARLY).is_some();
    let two = std::env::var_os(TWO_SANDBOXED).is_some();
    let sandboxed = two || std::env::var_os(SANDBOXED).is_some();
    start(&engine, sandboxed, async |_, rpc_server| {
        if early {
            // Java has connected once it answers, and waits for us from then on.
            rpc_server
                .call_method_2::<()>("set_system_property", "a", "b")
                .await?;
            std::process::exit(0);
        }
        Ok(())
    })
    .await
    .unwrap();
    if two {
        add_instance(&engine, "local:b", "b").await;
        start_named(&engine, "b", true, |_| {}, async |_, _| Ok(()))
            .await
            .unwrap();
    }
    std::process::exit(0);
}

/// Has another program start a game in `dir`, and returns when that program has ended and nobody
/// writes to its output anymore.
async fn leave_a_game(dir: &Path, early: bool) {
    leave(dir, early.then_some(EARLY)).await;
}

async fn leave_a_sandboxed_game(dir: &Path) {
    leave(dir, Some(SANDBOXED)).await;
}

async fn leave(dir: &Path, how: Option<&str>) {
    let mut owner =
        tokio::process::Command::new(std::env::current_exe().unwrap());
    owner
        .args(["--exact", "state::process::outlives::owner", "--nocapture"])
        .env(OWNER, dir);
    if let Some(how) = how {
        owner.env(how, "1");
    }
    let ended = tokio::time::timeout(Duration::from_secs(60), owner.output())
        .await
        .expect(
            "the game holds on to the output of the program that started it",
        )
        .unwrap();
    assert!(
        ended.status.success(),
        "{}{}",
        String::from_utf8_lossy(&ended.stdout),
        String::from_utf8_lossy(&ended.stderr)
    );
}

fn instance(dir: &Path) -> PathBuf {
    instance_named(dir, "a")
}

fn instance_named(dir: &Path, name: &str) -> PathBuf {
    dir.join(crate::state::dirs::INSTANCES_FOLDER_NAME)
        .join(name)
}

fn say(dir: &Path, text: &str) {
    std::fs::write(instance(dir).join("say"), text).unwrap();
}

/// How a command line with the folder of that instance has it.
fn in_command_line(dir: &Path, name: &str) -> String {
    let folder = instance_named(Path::new(dir.file_name().unwrap()), name);
    folder.to_str().unwrap().to_owned()
}

/// Of every program of this person.
fn command_lines() -> String {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, UpdateKind};

    let mut system = sysinfo::System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_cmd(UpdateKind::Always),
    );
    let lines = system.processes().values().map(|process| {
        process
            .cmd()
            .join(OsStr::new(" "))
            .to_string_lossy()
            .into_owned()
    });
    lines.collect::<Vec<_>>().join("\n")
}

/// Where the token of a game without a sandbox is until it has read that.
fn secrets_dir(dir: &Path) -> PathBuf {
    dir.join(crate::state::dirs::METADATA_FOLDER_NAME)
        .join("launcher-files/secrets")
}

/// What a game answers to `text`, also while no App has its output.
#[cfg(unix)]
async fn answer_of(dir: &Path, name: &str, text: &str) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    std::fs::write(
        instance_named(dir, name).join("say"),
        format!("tell {port} {text}"),
    )
    .unwrap();
    let answer = tokio::time::timeout(Duration::from_secs(60), async {
        let mut answer = String::new();
        let (mut game, _) = listener.accept().await.unwrap();
        game.read_to_string(&mut answer).await.unwrap();
        answer
    });
    answer.await.expect("the game never answered")
}

/// The running games, once `is_so`.
async fn games(
    engine: &Engine,
    is_so: impl Fn(&[ProcessMetadata]) -> bool,
) -> Vec<ProcessMetadata> {
    let mut lists = std::pin::pin!(engine.process_manager.watch());
    tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let list = lists.next().await.unwrap();
            if is_so(&list) {
                return list;
            }
        }
    })
    .await
    .expect("the running games never changed to that")
}

async fn printed(engine: &Engine, text: &str) {
    printed_by(engine, "local:a", text).await;
}

async fn printed_by(engine: &Engine, id: &str, text: &str) {
    // Before the first look, so that no line is missed in between.
    let mut lines = std::pin::pin!(engine.feeds.logs().subscribe());
    let found = tokio::time::timeout(Duration::from_secs(60), async {
        while !log(engine, id).contains(text) {
            lines.next().await.unwrap();
        }
    });
    assert!(found.await.is_ok(), "no {text:?} in {}", log(engine, id));
}

fn log(engine: &Engine, id: &str) -> String {
    engine.process_manager.get_log_buffer(id).0.join("\n")
}

async fn seconds_played(engine: &Engine) -> i64 {
    sqlx::query_scalar(
        "SELECT recent_time_played + submitted_time_played FROM instances WHERE id = 'local:a'",
    )
    .fetch_one(engine.pool.pool())
    .await
    .unwrap()
}

/// Returns once that process is gone. It is not a child of this program.
async fn ended(pid: u32) {
    let (gone, is_gone) = oneshot::channel();
    // Not one of tokio's threads, which a test that fails would wait for.
    std::thread::spawn(move || {
        wait_for(pid);
        let _ = gone.send(());
    });
    tokio::time::timeout(Duration::from_secs(60), is_gone)
        .await
        .expect("the process never ended")
        .unwrap();
}

/// Not with `sysinfo`, which looks at the exit code: Windows sets that before the process is gone.
#[cfg(windows)]
fn wait_for(pid: u32) {
    use windows::Win32::Foundation::WAIT_OBJECT_0;
    use windows::Win32::System::Threading::{
        INFINITE, OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject,
    };
    use windows::core::Owned;

    // SAFETY: it takes no pointers, and only gives us a handle that we own.
    let process = unsafe {
        OpenProcess(PROCESS_SYNCHRONIZE, false, pid)
            .map(|process| Owned::new(process))
    };
    if let Ok(process) = process {
        // SAFETY: a valid process handle.
        let waited = unsafe { WaitForSingleObject(*process, INFINITE) };
        assert_eq!(waited, WAIT_OBJECT_0);
    }
}

#[cfg(unix)]
fn wait_for(pid: u32) {
    let pid = sysinfo::Pid::from_u32(pid);
    let mut system = sysinfo::System::new();
    system.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
    if let Some(process) = system.process(pid) {
        process.wait();
    }
}

/// And not two of them.
async fn assert_an_hour(engine: &Engine) {
    let played = seconds_played(engine).await;
    assert!((3600..5400).contains(&played), "{played}");
}

/// As if the game started that long ago.
async fn move_back(dir: &Path, seconds: i64) {
    let db = crate::state::db::open_in(dir).await;
    sqlx::query("UPDATE running_games SET started_at = started_at - ?1, counted_until = counted_until - ?1")
        .bind(seconds)
        .execute(db.pool())
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_game_that_kept_running_is_a_normal_one_again() {
    let dir = tempfile::tempdir().unwrap();
    let dir = dir.path();
    leave_a_game(dir, false).await;
    say(dir, "printed while nobody looked");
    move_back(dir, 3600).await;
    let forgotten = secrets_dir(dir).join("of a game that never started");
    std::fs::write(&forgotten, REAL_TOKEN).unwrap();

    let engine = engine(dir.to_owned()).await;
    assert!(!forgotten.exists());
    let game = games(&engine, |games| games.len() == 1).await.remove(0);
    assert_eq!(game.instance_id, "local:a");
    assert_eq!(game.instance_path, "a");
    assert_eq!(game.stop, Stop::Ask);
    assert!((chrono::Utc::now() - game.start_time).num_seconds() >= 3600);
    assert!(engine.process_manager.is_running("local:a"));
    // A line that is not UTF-8 ends nothing.
    printed(&engine, "\u{fffd}").await;
    printed(&engine, "game started").await;
    printed(&engine, "printed while nobody looked").await;
    say(dir, "printed now");
    printed(&engine, "printed now").await;

    engine.process_manager.stop("local:a", false).await.unwrap();
    let asked = games(&engine, |games| {
        games.is_empty() || games[0].stop != Stop::Ask
    })
    .await;
    assert_eq!(asked[0].stop, Stop::Asked);
    games(&engine, <[_]>::is_empty).await;
    assert!(instance(dir).join("saved").exists());
    assert!(!engine.process_manager.is_running("local:a"));
    assert_an_hour(&engine).await;
    assert!(GameRow::all(&engine.pool).await.unwrap().is_empty());
    let crashes = engine.process_manager.watch_crashes().next().await.unwrap();
    assert!(crashes.is_empty(), "{crashes:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_game_whose_record_is_lost_is_a_normal_one_again() {
    let dir = tempfile::tempdir().unwrap();
    let dir = dir.path();
    leave_a_game(dir, false).await;
    lose_record(dir);

    let engine = engine(dir.to_owned()).await;
    assert!(engine.process_manager.is_running("local:a"));
    games(&engine, |games| games.len() == 1).await;
    printed(&engine, "game started").await;
    let forced = engine.process_manager.stop("local:a", true).await;
    assert!(
        forced
            .unwrap_err()
            .to_string()
            .contains("restart this computer")
    );

    engine.process_manager.stop("local:a", false).await.unwrap();
    games(&engine, <[_]>::is_empty).await;
    assert!(instance(dir).join("saved").exists());
    assert!(!engine.process_manager.is_running("local:a"));
}

#[tokio::test(flavor = "multi_thread")]
#[cfg_attr(target_os = "linux", ignore = "needs Bubblewrap")]
async fn a_sandboxed_game_whose_record_is_lost_is_a_normal_one_again() {
    let dir = sandbox_dir();
    let dir = dir.path();
    leave_a_sandboxed_game(dir).await;
    lose_record(dir);

    let engine = engine(dir.to_owned()).await;
    games(&engine, |games| games.len() == 1).await;
    engine.process_manager.stop("local:a", false).await.unwrap();
    games(&engine, <[_]>::is_empty).await;
    assert!(instance(dir).join("saved").exists());
}

fn lose_record(dir: &Path) {
    let run_folder = crate::state::dirs::run_folder(dir, "local:a");
    std::fs::remove_file(run_folder.join("process")).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_game_that_ended_meanwhile_still_counts() {
    let dir = tempfile::tempdir().unwrap();
    let dir = dir.path();
    leave_a_game(dir, false).await;
    move_back(dir, 3600).await;
    let run_folder = crate::state::dirs::run_folder(dir, "local:a");
    let server = copal_run::Server::find(&run_folder).await.unwrap().unwrap();
    say(dir, "quit");
    ended(server.pid().unwrap()).await;
    assert!(!server.is_running().unwrap());

    let engine = engine(dir.to_owned()).await;
    assert!(engine.process_manager.get_all().is_empty());
    assert!(!engine.process_manager.is_running("local:a"));
    assert_an_hour(&engine).await;
    assert!(GameRow::all(&engine.pool).await.unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn play_time_that_cannot_be_saved_is_counted_later() {
    let dir = tempfile::tempdir().unwrap();
    let dir = dir.path();
    leave_a_game(dir, false).await;
    move_back(dir, 3600).await;
    let run_folder = crate::state::dirs::run_folder(dir, "local:a");
    let server = copal_run::Server::find(&run_folder).await.unwrap().unwrap();
    say(dir, "quit");
    ended(server.pid().unwrap()).await;
    sqlx::query(
        "CREATE TRIGGER full BEFORE UPDATE OF recent_time_played ON instances BEGIN SELECT RAISE(ABORT, 'full'); END",
    )
    .execute(crate::state::db::open_in(dir).await.pool())
    .await
    .unwrap();

    let engine = engine(dir.to_owned()).await;
    assert!(engine.process_manager.is_running("local:a"));
    assert_eq!(seconds_played(&engine).await, 0);
    let pool = engine.pool.clone();
    let mut left = std::pin::pin!(engine.pool.reactive(
        [::instances::changes::keys::INSTANCES],
        move || {
            let pool = pool.clone();
            async move {
                Ok::<_, rsfx::Never>(GameRow::all(&pool).await.unwrap().len())
            }
        },
    ));
    assert_eq!(left.next().await.unwrap().unwrap(), 1);

    sqlx::query("DROP TRIGGER full")
        .execute(engine.pool.pool())
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(60), async {
        while left.next().await.unwrap().unwrap() > 0 {}
    })
    .await
    .expect("nobody tried again");
    assert_an_hour(&engine).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_java_whose_owner_is_gone_before_the_game_starts_ends() {
    let dir = tempfile::tempdir().unwrap();
    let dir = dir.path();
    leave_a_game(dir, true).await;
    let run_folder = crate::state::dirs::run_folder(dir, "local:a");
    if let Some(server) = copal_run::Server::find(&run_folder).await.unwrap() {
        ended(server.pid().unwrap()).await;
    }

    let engine = engine(dir.to_owned()).await;
    assert!(!engine.process_manager.is_running("local:a"));
    assert_eq!(seconds_played(&engine).await, 0);
    assert!(GameRow::all(&engine.pool).await.unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_java_that_never_got_to_start_the_game_is_ended() {
    let dir = tempfile::tempdir().unwrap();
    let dir = dir.path();
    leave_a_game(dir, false).await;
    sqlx::query("UPDATE running_games SET launched = FALSE")
        .execute(crate::state::db::open_in(dir).await.pool())
        .await
        .unwrap();
    let run_folder = crate::state::dirs::run_folder(dir, "local:a");
    let server = copal_run::Server::find(&run_folder).await.unwrap().unwrap();

    let engine = engine(dir.to_owned()).await;
    assert!(engine.process_manager.get_all().is_empty());
    assert!(!engine.process_manager.is_running("local:a"));
    ended(server.pid().unwrap()).await;
    assert!(!server.is_running().unwrap());
    assert_eq!(seconds_played(&engine).await, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn one_program_at_a_time_has_the_games() {
    let dir = tempfile::tempdir().unwrap();
    let first = engine(dir.path().to_owned()).await;
    let of_first = secrets_dir(dir.path()).join("of a game that starts");
    std::fs::create_dir_all(of_first.parent().unwrap()).unwrap();
    std::fs::write(&of_first, REAL_TOKEN).unwrap();
    let second = Engine::new(config(dir.path().to_owned()).await).await;
    assert!(second.is_err_and(|error| {
        error.to_string().contains("another Amberite process")
    }));
    assert!(of_first.exists());
    drop(first);
}

#[tokio::test(flavor = "multi_thread")]
async fn only_force_ends_a_game_without_saving() {
    let dir = tempfile::tempdir().unwrap();
    let dir = dir.path();
    let engine = engine(dir.to_owned()).await;
    add_instance(&engine, "local:a", "a").await;
    start(&engine, false, async |_, _| Ok(())).await.unwrap();
    printed(&engine, "game started").await;

    engine.process_manager.stop("local:a", true).await.unwrap();
    games(&engine, <[_]>::is_empty).await;
    assert!(!instance(dir).join("saved").exists());
    let crashes = engine.process_manager.watch_crashes().next().await.unwrap();
    assert!(crashes.is_empty(), "{crashes:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_start_that_fails_leaves_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_owned()).await;
    add_instance(&engine, "local:a", "a").await;
    let failed =
        start(&engine, false, async |_, _| anyhow::bail!("no luck")).await;
    assert!(failed.unwrap_err().to_string().starts_with("no luck"));
    let run_folder = engine.directories.run_folder("local:a");
    assert!(
        copal_run::Server::find(&run_folder)
            .await
            .unwrap()
            .is_none()
    );
    assert!(!engine.process_manager.is_running("local:a"));
    assert!(GameRow::all(&engine.pool).await.unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_launch_goes_on_when_nobody_waits_for_it() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_owned()).await;
    add_instance(&engine, "local:a", "a").await;
    let (waits, java_waits) = oneshot::channel();
    let (go, goes) = oneshot::channel();
    let launch = Fiber::spawn({
        let engine = Arc::clone(&engine);
        async move {
            start(&engine, false, async move |_, _| {
                waits.send(()).unwrap();
                Ok(goes.await?)
            })
            .await
        }
    });
    java_waits.await.unwrap();

    launch.handle().interrupt();
    assert!(engine.process_manager.is_running("local:a"));
    assert!(engine.process_manager.stop("local:a", true).await.is_err());
    go.send(()).unwrap();
    printed(&engine, "game started").await;
    games(&engine, |games| games.len() == 1).await;

    engine.process_manager.stop("local:a", true).await.unwrap();
    games(&engine, <[_]>::is_empty).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn closing_every_game_waits_until_they_have_saved() {
    let dir = tempfile::tempdir().unwrap();
    let dir = dir.path();
    let engine = engine(dir.to_owned()).await;
    add_instance(&engine, "local:a", "a").await;
    start(&engine, false, async |_, _| Ok(())).await.unwrap();
    printed(&engine, "game started").await;

    let closed = engine.process_manager.close_all();
    tokio::time::timeout(Duration::from_secs(60), closed)
        .await
        .expect("the game never closed");
    assert!(instance(dir).join("saved").exists());
    assert!(!engine.process_manager.is_running("local:a"));
}

/// Bubblewrap cannot give a sandbox something in `/tmp`.
fn sandbox_dir() -> tempfile::TempDir {
    crate::launcher::sandbox::serve_every_test();
    if cfg!(target_os = "linux") {
        let program = std::env::current_exe().unwrap();
        tempfile::tempdir_in(program.parent().unwrap()).unwrap()
    } else {
        tempfile::tempdir().unwrap()
    }
}

/// The App with its accounts, which says which one it was asked for.
struct Accounts(mpsc::UnboundedSender<Uuid>);

impl InstanceHooks for Accounts {
    fn minecraft_token<'a>(
        &'a self,
        account: Uuid,
    ) -> BoxFuture<'a, crate::Result<Option<String>>> {
        self.0.send(account).unwrap();
        Box::pin(async { Ok(Some("token".to_owned())) })
    }
}

#[tokio::test(flavor = "multi_thread")]
#[cfg_attr(target_os = "linux", ignore = "needs Bubblewrap")]
async fn a_sandboxed_game_starts() {
    let dir = sandbox_dir();
    let engine = engine(dir.path().to_owned()).await;
    add_instance(&engine, "local:a", "a").await;
    start(&engine, true, async |_, _| Ok(())).await.unwrap();
    printed(&engine, "game started").await;
    assert!(engine.process_manager.is_running("local:a"));
    let kept = engine.directories.sandbox_file("local:a");
    assert!(kept.exists());

    engine.process_manager.stop("local:a", true).await.unwrap();
    games(&engine, <[_]>::is_empty).await;
    assert!(!kept.exists());
}

#[tokio::test(flavor = "multi_thread")]
#[cfg_attr(target_os = "linux", ignore = "needs Bubblewrap")]
async fn a_sandboxed_game_that_cannot_start_leaves_nothing() {
    let dir = sandbox_dir();
    let engine = engine(dir.path().to_owned()).await;
    add_instance(&engine, "local:a", "a").await;
    let kept = engine.directories.sandbox_file("local:a");
    start(&engine, true, async |_, _| {
        assert!(kept.exists());
        anyhow::bail!("no luck")
    })
    .await
    .unwrap_err();
    assert!(!kept.exists());
    assert!(!engine.process_manager.is_running("local:a"));
    assert!(GameRow::all(&engine.pool).await.unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
#[cfg_attr(target_os = "linux", ignore = "needs Bubblewrap")]
async fn a_sandboxed_game_that_kept_running_is_a_normal_one_again() {
    let dir = sandbox_dir();
    let dir = dir.path();
    leave_a_sandboxed_game(dir).await;

    let (asked, mut accounts) = mpsc::unbounded_channel();
    let mut config = config(dir.to_owned()).await;
    config.hooks = Some(Arc::new(Accounts(asked)));
    let engine = Engine::new(config).await.unwrap();
    let game = games(&engine, |games| games.len() == 1).await.remove(0);
    assert_eq!(game.stop, Stop::Ask);
    printed(&engine, "game started").await;

    // It is asked for once the sandbox can ask us again.
    let account =
        tokio::time::timeout(Duration::from_secs(60), accounts.recv());
    assert_eq!(account.await.unwrap(), Some(Uuid::nil()));
    say(dir, "ask the launcher");
    printed(&engine, "launcher: HTTP/1.1 400").await;
    let kept = engine.directories.sandbox_file("local:a");
    say(
        dir,
        &format!("read {}", instance(dir).join("Game.java").display()),
    );
    printed(&engine, "could read it").await;
    let of_another = engine.directories.sandbox_file("local:b");
    std::fs::copy(&kept, &of_another).unwrap();
    for file in [&kept, &of_another] {
        let read = format!("read {}", file.display());
        say(dir, &read);
        printed(&engine, &format!("failed: {read}")).await;
    }

    engine.process_manager.stop("local:a", false).await.unwrap();
    games(&engine, <[_]>::is_empty).await;
    assert!(instance(dir).join("saved").exists());
    assert!(!kept.exists());
    assert!(GameRow::all(&engine.pool).await.unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
#[cfg_attr(target_os = "linux", ignore = "needs Bubblewrap")]
async fn a_sandboxed_game_that_ended_meanwhile_is_cleaned_up() {
    let dir = sandbox_dir();
    let dir = dir.path();
    leave_a_sandboxed_game(dir).await;
    let run_folder = crate::state::dirs::run_folder(dir, "local:a");
    let server = copal_run::Server::find(&run_folder).await.unwrap().unwrap();
    let kept = run_folder.with_added_extension("sandbox.json");
    let saved: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&kept).unwrap()).unwrap();
    let leftovers: Vec<PathBuf> =
        serde_json::from_value(saved["leftovers"].clone()).unwrap();
    assert!(!leftovers.is_empty());
    say(dir, "quit");
    ended(server.pid().unwrap()).await;

    let engine = engine(dir.to_owned()).await;
    assert!(!engine.process_manager.is_running("local:a"));
    for path in leftovers.iter().chain([&kept]) {
        let gone = std::fs::symlink_metadata(path).unwrap_err();
        assert_eq!(gone.kind(), io::ErrorKind::NotFound, "{path:?}");
    }
}

#[tokio::test(flavor = "multi_thread")]
#[cfg_attr(target_os = "linux", ignore = "needs Bubblewrap")]
async fn a_sandboxed_game_goes_on_when_its_file_is_broken() {
    let dir = sandbox_dir();
    let dir = dir.path();
    leave_a_sandboxed_game(dir).await;
    let run_folder = crate::state::dirs::run_folder(dir, "local:a");
    let kept = run_folder.with_added_extension("sandbox.json");
    assert!(kept.exists());
    std::fs::write(&kept, "broken").unwrap();

    let engine = engine(dir.to_owned()).await;
    games(&engine, |games| games.len() == 1).await;
    say(dir, "printed now");
    printed(&engine, "printed now").await;

    engine.process_manager.stop("local:a", false).await.unwrap();
    games(&engine, <[_]>::is_empty).await;
    assert!(instance(dir).join("saved").exists());
    assert!(!kept.exists());
}

/// Windows runs the other tests without one.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
#[cfg_attr(target_os = "linux", ignore = "needs Bubblewrap")]
async fn a_sandboxed_game_without_a_network_has_the_launcher() {
    let dir = sandbox_dir();
    let dir = dir.path();
    let engine = engine(dir.to_owned()).await;
    add_instance(&engine, "local:a", "a").await;
    let offline = |command: &mut MinecraftCommand| {
        command.rules.internet = false;
        command.rules.this_computer = false;
    };
    start_named(&engine, "a", true, offline, async |_, _| Ok(()))
        .await
        .unwrap();
    printed(&engine, "game started").await;
    say(dir, "ask the launcher");
    printed(&engine, "launcher: HTTP/1.1 400").await;

    engine.process_manager.stop("local:a", true).await.unwrap();
    games(&engine, <[_]>::is_empty).await;
}

/// Windows lets no game listen where another one connects to.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
#[cfg_attr(target_os = "linux", ignore = "needs Bubblewrap")]
async fn a_sandboxed_game_cannot_take_the_place_of_the_launcher() {
    let dir = sandbox_dir();
    let dir = dir.path();
    leave(dir, Some(TWO_SANDBOXED)).await;
    let kept = crate::state::dirs::run_folder(dir, "local:a")
        .with_added_extension("sandbox.json");
    let saved: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&kept).unwrap()).unwrap();

    let of_launcher = format!("127.0.0.1:{}", saved["api"]["port"]);
    let of_a = answer_of(dir, "a", "where is the launcher").await;
    let (_, port_of_a) = of_a.split_once(':').unwrap();
    let take = format!("take {of_launcher} {of_a} 0.0.0.0:{port_of_a}");
    let taken = answer_of(dir, "b", &take).await;
    assert!(taken.contains(&of_launcher), "nobody has it now: {taken}");
    let answer = answer_of(dir, "a", "ask the launcher").await;
    assert!(!answer.contains("200"), "{answer} from the other game");
    assert_eq!(answer_of(dir, "b", "what did you hear").await, "");

    let secret = |name: &str| saved["api"][name].as_str().unwrap();
    let token = secret("dummy_access_token");
    let given = answer_of(dir, "a", "what were you given").await;
    assert_eq!(given, format!("--accessToken {token}"));

    let folder = saved["relay"]["folder"].as_str().unwrap();
    let read = format!("read {folder}/command-line");
    assert_eq!(answer_of(dir, "a", &read).await, "could read it");
    assert_eq!(answer_of(dir, "b", &read).await, format!("failed: {read}"));
    let open = format!("open {folder}/ask");
    assert_eq!(answer_of(dir, "a", &open).await, "could open it");
    assert_eq!(answer_of(dir, "b", &open).await, format!("failed: {open}"));

    let engine = engine(dir.to_owned()).await;
    games(&engine, |games| games.len() == 2).await;
    for name in ["a", "b"] {
        let answer = answer_of(dir, name, "ask the launcher").await;
        assert!(answer.contains("HTTP/1.1 400"), "{name} got {answer}");
    }
    assert_eq!(answer_of(dir, "b", "what did you hear").await, "");
    for id in ["local:a", "local:b"] {
        engine.process_manager.stop(id, true).await.unwrap();
    }
    games(&engine, <[_]>::is_empty).await;
}

/// `a` runs in the sandbox, and `b` without one.
#[tokio::test(flavor = "multi_thread")]
#[cfg_attr(target_os = "linux", ignore = "needs Bubblewrap")]
async fn a_sandboxed_game_cannot_find_the_token_of_another_one() {
    let dir = sandbox_dir();
    let dir = dir.path();
    let engine = engine(dir.to_owned()).await;
    for (name, sandboxed) in [("a", true), ("b", false)] {
        add_instance(&engine, &format!("local:{name}"), name).await;
        start_named(&engine, name, sandboxed, |_| {}, async |_, _| Ok(()))
            .await
            .unwrap();
    }
    printed(&engine, "game started").await;
    printed_by(&engine, "local:b", "game started").await;

    // macOS shows a sandbox what other programs started with.
    let of_b = in_command_line(dir, "b");
    say(dir, &format!("look for {of_b}"));
    let sees = if cfg!(target_os = "macos") {
        "saw"
    } else {
        "no sign of"
    };
    printed(&engine, &format!("{sees} {of_b}")).await;
    say(dir, &format!("look for {REAL_TOKEN}"));
    printed(&engine, &format!("no sign of {REAL_TOKEN}")).await;

    // Where the token of `b` was until it had read that.
    let secrets = secrets_dir(dir);
    assert_eq!(std::fs::read_dir(&secrets).unwrap().count(), 0);
    let of_another = secrets.join("another");
    std::fs::write(&of_another, REAL_TOKEN).unwrap();
    let read = format!("read {}", of_another.display());
    say(dir, &read);
    printed(&engine, &format!("failed: {read}")).await;

    for id in ["local:a", "local:b"] {
        engine.process_manager.stop(id, true).await.unwrap();
    }
    games(&engine, <[_]>::is_empty).await;
}

#[tokio::test(flavor = "multi_thread")]
#[cfg_attr(target_os = "linux", ignore = "needs Bubblewrap")]
async fn a_sandboxed_game_has_no_secret_on_its_command_line() {
    let dir = sandbox_dir();
    let dir = dir.path();
    let engine = engine(dir.to_owned()).await;
    add_instance(&engine, "local:a", "a").await;
    start(&engine, true, async |_, _| Ok(())).await.unwrap();
    printed(&engine, "game started").await;

    let kept = engine.directories.sandbox_file("local:a");
    let saved: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&kept).unwrap()).unwrap();
    let listed = command_lines();
    assert!(listed.contains(&in_command_line(dir, "a")), "{listed}");
    for name in ["dummy_access_token", "account_key", "secret"] {
        let hidden = saved["api"][name].as_str().unwrap();
        assert!(!listed.contains(hidden), "{name} is in {listed}");
    }
    assert!(!listed.contains("token="), "{listed}");

    engine.process_manager.stop("local:a", true).await.unwrap();
    games(&engine, <[_]>::is_empty).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_game_without_a_sandbox_has_no_secret_on_its_command_line() {
    let dir = tempfile::tempdir().unwrap();
    let dir = dir.path();
    let engine = engine(dir.to_owned()).await;
    add_instance(&engine, "local:a", "a").await;
    start(&engine, false, async |_, _| Ok(())).await.unwrap();
    printed(&engine, "game started").await;
    say(dir, &format!("were you given {REAL_TOKEN}"));
    printed(&engine, "yes, I was").await;

    let listed = command_lines();
    assert!(listed.contains(&in_command_line(dir, "a")), "{listed}");
    for hidden in [REAL_TOKEN, "ipc.token"] {
        assert!(!listed.contains(hidden), "{hidden} is in {listed}");
    }
    assert_eq!(std::fs::read_dir(secrets_dir(dir)).unwrap().count(), 0);

    engine.process_manager.stop("local:a", true).await.unwrap();
    games(&engine, <[_]>::is_empty).await;
}

/// What a hostile mod can do in a sandbox: nobody can open the game anymore, nor change that.
#[cfg(windows)]
#[test]
fn close_the_game() {
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Security::Authorization::{
        ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    };
    use windows::Win32::Security::{
        DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR,
        SetKernelObjectSecurity,
    };
    use windows::Win32::Storage::FileSystem::WRITE_DAC;
    use windows::Win32::System::Threading::{
        OpenProcess, PROCESS_ACCESS_RIGHTS,
    };
    use windows::core::{Owned, w};

    let Ok(game) = std::env::var("AMBERITE_TEST_GAME_TO_CLOSE") else {
        return;
    };
    let mut nobody = PSECURITY_DESCRIPTOR::default();
    // SAFETY: the text ends in a zero, the handle is ours, and Windows makes the descriptor.
    unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            w!("D:P(D;;GA;;;WD)(D;;GA;;;OW)"),
            SDDL_REVISION_1,
            &raw mut nobody,
            None,
        )
        .unwrap();
        let access = PROCESS_ACCESS_RIGHTS(WRITE_DAC.0);
        let game: Owned<HANDLE> = Owned::new(
            OpenProcess(access, false, game.parse().unwrap()).unwrap(),
        );
        SetKernelObjectSecurity(*game, DACL_SECURITY_INFORMATION, nobody)
            .unwrap();
    }
}

/// GitHub's machines are an administrator, who may open everything with this.
#[cfg(windows)]
fn give_up_debugging() {
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Security::{
        AdjustTokenPrivileges, LookupPrivilegeValueW, SE_DEBUG_NAME,
        SE_PRIVILEGE_REMOVED, TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES,
    };
    use windows::Win32::System::Threading::{
        GetCurrentProcess, OpenProcessToken,
    };
    use windows::core::Owned;

    let mut change = TOKEN_PRIVILEGES {
        PrivilegeCount: 1,
        ..Default::default()
    };
    change.Privileges[0].Attributes = SE_PRIVILEGE_REMOVED;
    let mut token = HANDLE::default();
    // SAFETY: everything they fill in is here, and the token is ours.
    unsafe {
        LookupPrivilegeValueW(
            None,
            SE_DEBUG_NAME,
            &raw mut change.Privileges[0].Luid,
        )
        .unwrap();
        OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_ADJUST_PRIVILEGES,
            &raw mut token,
        )
        .unwrap();
        let token = Owned::new(token);
        AdjustTokenPrivileges(
            *token,
            false,
            Some(&raw const change),
            0,
            None,
            None,
        )
        .unwrap();
    }
}

#[cfg(windows)]
#[tokio::test(flavor = "multi_thread")]
async fn a_sandboxed_game_that_closed_itself_can_still_be_ended() {
    give_up_debugging();
    let dir = sandbox_dir();
    let dir = dir.path();
    leave_a_sandboxed_game(dir).await;
    let program = instance(dir).join("closes.exe");
    std::fs::copy(std::env::current_exe().unwrap(), &program).unwrap();
    say(dir, &format!("close with {}", program.display()));

    let engine = engine(dir.to_owned()).await;
    printed(&engine, "closed: 0").await;
    games(&engine, |games| games.len() == 1).await;
    let run_folder = engine.directories.run_folder("local:a");
    let server = copal_run::Server::find(&run_folder).await.unwrap().unwrap();
    server.kill().await.unwrap_err();
    assert!(server.is_running().unwrap());

    engine.process_manager.stop("local:a", true).await.unwrap();
    games(&engine, <[_]>::is_empty).await;
    assert!(!server.is_running().unwrap());
    assert!(!engine.directories.sandbox_file("local:a").exists());
}

/// On other systems its leftovers go, and nothing happens to the game.
#[cfg(windows)]
#[tokio::test(flavor = "multi_thread")]
async fn a_sandboxed_game_that_seems_to_have_ended_is_not_killed() {
    let dir = sandbox_dir();
    let dir = dir.path();
    leave_a_sandboxed_game(dir).await;
    let run_folder = crate::state::dirs::run_folder(dir, "local:a");
    let server = copal_run::Server::find(&run_folder).await.unwrap().unwrap();
    let process = run_folder.join("process");
    let record = std::fs::read(&process).unwrap();
    let other = format!("{} 1\n", server.pid().unwrap());
    std::fs::write(&process, other).unwrap();

    let engine = engine(dir.to_owned()).await;
    assert!(engine.process_manager.get_all().is_empty());
    assert!(engine.process_manager.is_running("local:a"));
    assert!(server.is_running().unwrap());

    std::fs::write(&process, record).unwrap();
    games(&engine, |games| games.len() == 1).await;
    engine.process_manager.stop("local:a", false).await.unwrap();
    games(&engine, <[_]>::is_empty).await;
    assert!(instance(dir).join("saved").exists());
}
