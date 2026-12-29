//! A real game, for a computer with a screen. `COPAL_RUN_GAME` names its folder, made by `get.sh`.
//! `cargo test -p copal-run --test game`

mod waiting;

use std::{env, fs, path::PathBuf, time::Duration};

use copal_run::{End, Output, RemoteError, Server, Start, State};

async fn wait(what: &str, done: impl AsyncFnMut() -> bool) {
    let limit = Duration::from_mins(3);
    assert!(waiting::until(limit, done).await, "never {what}");
}

#[tokio::test]
async fn runs_a_game() {
    let folder = PathBuf::from(
        env::var_os("COPAL_RUN_GAME").expect("COPAL_RUN_GAME is set"),
    );
    let run_folder = folder.join("run");
    let launch = fs::read_to_string(folder.join("launch.txt")).unwrap();
    let start = async || {
        let mut lines = launch.lines();
        let game = Start::game(lines.next().unwrap(), &folder, &run_folder)
            .args(lines);
        let game = game.start().await.unwrap();
        let mut output = Output::last(&run_folder, 0).await.unwrap();
        let mut printed = String::new();
        wait("in the menu", async || {
            let lines = output.read().await.unwrap();
            printed.extend(lines.iter().map(|line| format!("{line}\n")));
            assert!(game.is_running().unwrap(), "{printed}");
            printed.contains("textures/atlas/")
        })
        .await;
    };

    start().await;
    // As the launcher would after an update.
    let game = Server::find(&run_folder)
        .await
        .unwrap()
        .expect("still running");
    assert!(matches!(game.state().await.unwrap(), State::Misfit(_)));
    assert!(matches!(
        game.run("list").await,
        Err(RemoteError::Refused(_))
    ));
    game.stop().await.unwrap();
    wait("stopped", async || !game.is_running().unwrap()).await;
    assert_eq!(
        Server::ended(&run_folder).await.unwrap(),
        Some(End::Stopped)
    );

    start().await;
    let game = Server::find(&run_folder)
        .await
        .unwrap()
        .expect("still running");
    game.kill().await.unwrap();
    wait("killed", async || !game.is_running().unwrap()).await;
    assert_eq!(Server::ended(&run_folder).await.unwrap(), Some(End::Killed));
}
