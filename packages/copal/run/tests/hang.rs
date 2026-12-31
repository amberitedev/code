//! Throwaway: how often does Paper 1.16.5 hang while it starts, with and without our agent?
use std::{collections::BTreeMap, fs, path::{Path, PathBuf}, process::{Command, Stdio}, sync::{Arc, Mutex}, time::{Duration, Instant}};

use copal_run::{Output, Start, State};

const PASSED: &str = "Starting minecraft server version";
const HANGS_AFTER: Duration = Duration::from_secs(45);

fn dump(pid: u32, what: &str) {
    let jstack = Path::new(&std::env::var("JAVA_HOME_21_X64").unwrap()).join("bin/jstack");
    for round in 0..2 {
        let out = Command::new(&jstack).args(["-l", &pid.to_string()]).output().unwrap();
        println!("DUMP {what} {round}\n{}{}\nEND", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        std::thread::sleep(Duration::from_secs(2));
    }
}

fn empty(folder: &Path) {
    for entry in fs::read_dir(folder).unwrap().flatten() {
        if entry.file_name().to_string_lossy().starts_with("world") {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn how_often() {
    let minutes: u64 = std::env::var("MINUTES").unwrap().parse().unwrap();
    let until = Instant::now() + Duration::from_secs(minutes * 60);
    let counts = Arc::new(Mutex::new(BTreeMap::<&str, (u32, u32)>::new()));
    let mut all = Vec::new();
    for worker in 0..3_usize {
        let counts = counts.clone();
        all.push(tokio::spawn(async move {
            let folder = PathBuf::from(std::env::var("SERVERS").unwrap()).join(format!("w{worker}"));
            let run_folder = folder.join("run");
            let launch = fs::read_to_string(folder.join("launch.txt")).unwrap();
            let mut round = worker;
            while Instant::now() < until {
                let mode = ["agent", "plain"][round % 2];
                round += 1;
                empty(&folder);
                let mut lines = launch.lines();
                let java = lines.next().unwrap();
                let started = Instant::now();
                let hung;
                if mode == "plain" {
                    let log = folder.join("plain.log");
                    let file = fs::File::create(&log).unwrap();
                    let mut child = Command::new(java).arg("-Dterminal.jline=false").args(lines).current_dir(&folder)
                        .stdin(Stdio::null()).stdout(file.try_clone().unwrap()).stderr(file).spawn().unwrap();
                    loop {
                        tokio::time::sleep(Duration::from_millis(100)).await;
                        if fs::read_to_string(&log).unwrap_or_default().contains(PASSED) { hung = false; break; }
                        assert!(child.try_wait().unwrap().is_none(), "ended: {}", fs::read_to_string(&log).unwrap());
                        if started.elapsed() > HANGS_AFTER { hung = true; break; }
                    }
                    if hung { println!("LOG {}", fs::read_to_string(&log).unwrap()); dump(child.id(), mode); }
                    child.kill().unwrap();
                    child.wait().unwrap();
                } else {
                    let server = Start::new(java, &folder, &run_folder).args(lines).idle_stop(Duration::ZERO).start().await.unwrap();
                    let read = || fs::read_to_string(Output::file(&run_folder)).unwrap_or_default();
                    loop {
                        tokio::time::sleep(Duration::from_millis(100)).await;
                        if matches!(server.state().await, Ok(State::Ready)) { hung = false; break; }
                        if read().contains(PASSED) { hung = false; break; }
                        assert!(server.is_running().unwrap(), "ended: {}", read());
                        if started.elapsed() > HANGS_AFTER { hung = true; break; }
                    }
                    if hung { println!("LOG {}", read()); dump(server.pid(), mode); }
                    server.kill().await.unwrap();
                    while server.is_running().unwrap() { tokio::time::sleep(Duration::from_millis(20)).await; }
                }
                let mut counts = counts.lock().unwrap();
                let count = counts.entry(mode).or_default();
                count.0 += 1;
                count.1 += u32::from(hung);
                if hung { println!("HUNG {mode}"); }
            }
        }));
    }
    for one in all { one.await.unwrap(); }
    println!("RESULT (starts, hung): {:?}", counts.lock().unwrap());
}
