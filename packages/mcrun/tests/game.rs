//! A real game, for a computer with a screen. `MCRUN_GAME` names its folder, made by `get.sh`.
//! `cargo test --test game -- --ignored`

use std::{
    env, fs,
    path::PathBuf,
    thread::sleep,
    time::{Duration, Instant},
};

use mcrun::{End, Error, Output, Server, Start, State};

fn wait(what: &str, mut done: impl FnMut() -> bool) {
    let started = Instant::now();
    while !done() {
        assert!(started.elapsed() < Duration::from_mins(3), "never {what}");
        sleep(Duration::from_millis(100));
    }
}

#[test]
#[ignore = "needs MCRUN_GAME"]
fn runs_a_game() {
    let folder = PathBuf::from(env::var_os("MCRUN_GAME").expect("MCRUN_GAME is set"));
    let run_folder = folder.join("run");
    let launch = fs::read_to_string(folder.join("launch.txt")).unwrap();
    let start = || {
        let mut lines = launch.lines();
        let game = Start::game(lines.next().unwrap(), &folder, &run_folder).args(lines);
        let mut game = game.start().unwrap();
        let mut output = Output::last(&run_folder, 0).unwrap();
        let mut printed = String::new();
        wait("in the menu", || {
            printed.extend(
                output
                    .read()
                    .unwrap()
                    .iter()
                    .map(|line| format!("{line}\n")),
            );
            assert!(game.is_running(), "{printed}");
            printed.contains("textures/atlas/")
        });
    };

    start();
    // As the launcher would after an update.
    let mut game = Server::find(&run_folder).unwrap().expect("still running");
    assert!(matches!(game.state().unwrap(), State::Misfit(_)));
    assert!(matches!(game.run("list"), Err(Error::Refused(_))));
    game.stop().unwrap();
    wait("stopped", || !game.is_running());
    assert_eq!(Server::ended(&run_folder).unwrap(), Some(End::Stopped));

    start();
    let mut game = Server::find(&run_folder).unwrap().expect("still running");
    game.kill().unwrap();
    wait("killed", || !game.is_running());
    assert_eq!(Server::ended(&run_folder).unwrap(), Some(End::Killed));
}
