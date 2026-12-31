//! Throwaway: a real server that hangs in the race of its own start is asked to stop.
use std::{fs, path::PathBuf, time::{Duration, Instant}};

use copal_run::{Output, Server, Start};

#[tokio::test]
async fn stops_a_server_that_hangs() {
    let folder = PathBuf::from(std::env::var_os("SERVERS").unwrap()).join("w0");
    let run_folder = folder.join("run");
    let launch = fs::read_to_string(folder.join("launch.txt")).unwrap();
    let mut lines = launch.lines();
    let java = lines.next().unwrap();
    let hang = format!("-javaagent:{}", std::env::var("HANG").unwrap());
    let server = Start::new(java, &folder, &run_folder).args([hang.as_str()]).args(lines)
        .idle_stop(Duration::ZERO).start().await.unwrap();
    let output = || fs::read_to_string(Output::file(&run_folder)).unwrap_or_default();
    let started = Instant::now();
    while !output().contains("never gets done") && started.elapsed() < Duration::from_secs(90) {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    tokio::time::sleep(Duration::from_secs(20)).await;
    println!("20 s later: state {:?}, got past it: {}", server.state().await, output().contains("Starting minecraft server version"));
    let asked = Instant::now();
    println!("stop: {:?}", server.stop().await);
    while server.is_running().unwrap() && asked.elapsed() < Duration::from_secs(60) {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    println!("RESULT stopped {} after {:?}, {:?}", !server.is_running().unwrap(), asked.elapsed(), Server::ended(&run_folder).await);
    println!("{}", output());
    let _ = server.kill().await;
}
