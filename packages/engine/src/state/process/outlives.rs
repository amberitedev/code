//! Games that go on when the program that started them ends. A small Java program is the game, and
//! this test program, started once more, is the one that ends.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use futures::StreamExt;
use rsfx::Fiber;
use tokio::sync::oneshot;

use super::{GameRow, ProcessMetadata, Stop};
use crate::launcher::command_for;
use crate::state::Engine;
use crate::state::tests::{add_instance, config, engine};
use crate::util::rpc::{RpcServer, RpcServerBuilder};

/// The data folder of the program that ends.
const OWNER: &str = "AMBERITE_TEST_GAME_OWNER";
/// Has that program end before it tells Java to start the game.
const EARLY: &str = "AMBERITE_TEST_ENDS_EARLY";

/// Prints what a test puts in `say`, and takes a moment to save when it is asked to close.
const GAME: &str = r#"
import java.nio.file.*;

public class Game {
    public static void main(String[] args) throws Exception {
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
                    System.out.println(text);
                }
            }
            Thread.sleep(20);
        }
    }
}
"#;

/// The folder of the Java that `java` on this computer is.
fn java_home() -> PathBuf {
    let about = Command::new("java")
        .args(["-XshowSettings:properties", "-version"])
        .output()
        .expect("the engine is built with a JDK");
    let about = String::from_utf8_lossy(&about.stderr).into_owned();
    let home = about
        .lines()
        .find_map(|line| line.trim().strip_prefix("java.home = "))
        .unwrap_or_else(|| panic!("no java.home in {about}"));
    PathBuf::from(home)
}

async fn start(
    engine: &Arc<Engine>,
    sandboxed: bool,
    prepare: impl AsyncFnOnce(&ProcessMetadata, &RpcServer) -> crate::Result<()>,
) -> crate::Result<ProcessMetadata> {
    let folder = instance(&engine.directories.config_dir);
    std::fs::create_dir_all(&folder).unwrap();
    let home = java_home();
    std::fs::write(folder.join("Game.java"), GAME).unwrap();
    let compiled = Command::new(home.join("bin/javac"))
        .arg("Game.java")
        .current_dir(&folder)
        .output()
        .unwrap();
    assert!(compiled.status.success(), "{compiled:?}");

    let rpc_server = RpcServerBuilder::new().launch().await?;
    let command = command_for(
        &engine.directories,
        ("local:a", folder),
        home.join("bin").join("java"),
        "Game",
        &rpc_server,
        sandboxed,
    );
    let sandbox_env = if sandboxed {
        engine.sandbox_env.as_ref().unwrap()
    } else {
        &engine.sandbox_env_noop
    };
    engine
        .process_manager
        .insert_new_process(
            Arc::downgrade(engine),
            "local:a",
            "a",
            "A",
            sandbox_env,
            sandboxed,
            command,
            None,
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
    start(&engine, false, async |_, rpc_server| {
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
    std::process::exit(0);
}

/// Has another program start a game in `dir`, and returns when that program has ended and nobody
/// writes to its output anymore.
async fn leave_a_game(dir: &Path, early: bool) {
    let mut owner =
        tokio::process::Command::new(std::env::current_exe().unwrap());
    owner
        .args(["--exact", "state::process::outlives::owner", "--nocapture"])
        .env(OWNER, dir);
    if early {
        owner.env(EARLY, "1");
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
    dir.join(crate::state::dirs::INSTANCES_FOLDER_NAME)
        .join("a")
}

fn say(dir: &Path, text: &str) {
    std::fs::write(instance(dir).join("say"), text).unwrap();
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
    // Before the first look, so that no line is missed in between.
    let mut lines = std::pin::pin!(engine.feeds.logs().subscribe());
    let found = tokio::time::timeout(Duration::from_secs(60), async {
        while !log(engine).contains(text) {
            lines.next().await.unwrap();
        }
    });
    assert!(found.await.is_ok(), "no {text:?} in {}", log(engine));
}

fn log(engine: &Engine) -> String {
    engine
        .process_manager
        .get_log_buffer("local:a")
        .0
        .join("\n")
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

    let engine = engine(dir.to_owned()).await;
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
async fn a_game_that_ended_meanwhile_still_counts() {
    let dir = tempfile::tempdir().unwrap();
    let dir = dir.path();
    leave_a_game(dir, false).await;
    move_back(dir, 3600).await;
    let run_folder = crate::state::dirs::run_folder(dir, "local:a");
    let server = copal_run::Server::find(&run_folder).await.unwrap().unwrap();
    say(dir, "quit");
    ended(server.pid()).await;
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
    ended(server.pid()).await;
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
        [crate::changes::keys::INSTANCES],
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
        ended(server.pid()).await;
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
    ended(server.pid()).await;
    assert!(!server.is_running().unwrap());
    assert_eq!(seconds_played(&engine).await, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn one_program_at_a_time_has_the_games() {
    let dir = tempfile::tempdir().unwrap();
    let first = engine(dir.path().to_owned()).await;
    let second = Engine::new(config(dir.path().to_owned()).await).await;
    assert!(second.is_err_and(|error| {
        error.to_string().contains("another Amberite process")
    }));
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
#[cfg_attr(target_os = "linux", ignore = "needs Bubblewrap")]
async fn a_sandboxed_game_starts() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_owned()).await;
    add_instance(&engine, "local:a", "a").await;
    start(&engine, true, async |_, _| Ok(())).await.unwrap();
    printed(&engine, "game started").await;
    assert!(engine.process_manager.is_running("local:a"));

    engine.process_manager.stop("local:a", true).await.unwrap();
    games(&engine, <[_]>::is_empty).await;
}
