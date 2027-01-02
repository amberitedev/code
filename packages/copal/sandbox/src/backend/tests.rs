//! Real sandboxes, started from this test program, that say what the system let them do.

use std::{
    io::{BufRead, BufReader, PipeReader, PipeWriter, Read},
    net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
};

#[cfg(target_os = "macos")]
use std::net::UdpSocket;

use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::{
    PathRule, SandboxChild, SandboxCommand, SandboxEnv, SandboxError,
    SandboxRules, SandboxStdio,
};

/// The test that a sandbox runs. Outside of one it does nothing.
pub(super) const INSIDE: &str = "backend::tests::inside";
pub(super) const ACTIONS: &str = "COPAL_SANDBOX_TEST_ACTIONS";
pub(super) const OK: &str = "ok";
pub(super) const DENIED: &str = "permission denied";

/// Tests change the permissions of the same folders above theirs, so they take turns.
static TURN: Mutex<()> = Mutex::new(());

/// One identity with its folders, taken back when dropped.
pub(super) struct Fixture {
    pub identity: String,
    pub dir: tempfile::TempDir,
    _turn: MutexGuard<'static, ()>,
}

impl Fixture {
    pub fn new() -> Self {
        let turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
        let program = std::env::current_exe().unwrap();
        Self {
            identity: format!("CopalSandboxTest.{}", uuid::Uuid::now_v7()),
            // Linux can't give a sandbox something in `/tmp`.
            dir: if cfg!(target_os = "linux") {
                tempfile::tempdir_in(program.parent().unwrap()).unwrap()
            } else {
                tempfile::tempdir().unwrap()
            },
            _turn: turn,
        }
    }

    /// A folder with a file in it.
    pub fn folder(&self, name: &str) -> PathBuf {
        let folder = self.dir.path().join(name);
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("file.txt"), name).unwrap();
        folder
    }

    pub fn command(
        &self,
        label: &'static str,
        actions: &[String],
    ) -> SandboxCommand {
        SandboxCommand {
            executable: std::env::current_exe().unwrap(),
            args: ["--exact", INSIDE, "--nocapture", "--test-threads=1"]
                .map(Into::into)
                .into(),
            extra_environment: [(ACTIONS.into(), actions.join("\n").into())]
                .into(),
            rules: SandboxRules {
                environment: ["SystemRoot".into()].into(),
                ..Default::default()
            },
            private_dir: self.dir.path().join("private").join(label),
            label: label.into(),
            // Never show an administrator prompt from a test.
            may_elevate: false,
            app_container_name: self.identity.clone().into(),
            app_container_description: "copal-sandbox test".into(),
            die_with_parent: true,
            stdin: SandboxStdio::Pipe,
            stdout: SandboxStdio::Pipe,
            stderr: SandboxStdio::Inherit,
            ..Default::default()
        }
    }

    pub async fn start(&self, command: SandboxCommand) -> Running {
        let env = if command.rules.desktop {
            SandboxEnv::new().await
        } else {
            SandboxEnv::without_desktop(None).await
        };
        self.start_in(env.unwrap(), command).await
    }

    pub async fn start_in(
        &self,
        env: SandboxEnv,
        command: SandboxCommand,
    ) -> Running {
        let mut child = env.spawn(command).await.unwrap();
        Running {
            results: BufReader::new(child.stdout.take().unwrap()),
            stdin: child.stdin.take(),
            child,
        }
    }

    /// What each action does in one sandbox with these rules.
    async fn results(
        &self,
        rules: SandboxRules,
        actions: &[String],
    ) -> Vec<String> {
        let mut command = self.command("a", actions);
        command.rules = rules;
        command.rules.environment.insert("SystemRoot".into());
        let mut sandbox = self.start(command).await;
        let results = actions.iter().map(|_| sandbox.next()).collect();
        sandbox.finish().await;
        results
    }
}

#[cfg(windows)]
impl Drop for Fixture {
    fn drop(&mut self) {
        self.take_back();
    }
}

pub(super) struct Running {
    pub child: SandboxChild,
    pub stdin: Option<PipeWriter>,
    results: BufReader<PipeReader>,
}

impl Running {
    /// What the next action did.
    pub fn next(&mut self) -> String {
        next_result(&mut self.results)
    }

    /// Ends one that holds, by closing its input.
    pub async fn finish(mut self) {
        drop(self.stdin.take());
        self.child.wait().await.unwrap();
    }
}

/// The test harness prints lines of its own around ours.
pub(super) fn next_result(output: &mut impl BufRead) -> String {
    let mut seen = String::new();
    loop {
        let mut line = String::new();
        let length = output.read_line(&mut line).unwrap();
        assert_ne!(length, 0, "the sandbox ended without a result: {seen}");
        if let Some((_, result)) = line.split_once("result:") {
            return result.trim_end().to_owned();
        }
        seen.push_str(&line);
    }
}

pub(super) fn action(name: &str, argument: impl std::fmt::Display) -> String {
    format!("{name} {argument}")
}

pub(super) fn read(path: &Path) -> String {
    action("read", path.join("file.txt").display())
}

pub(super) fn write(path: &Path) -> String {
    action("write", path.join("file.txt").display())
}

#[test]
fn inside() {
    let Ok(actions) = std::env::var(ACTIONS) else {
        return;
    };
    for action in actions.lines() {
        let result = match act(action) {
            Ok(result) => result,
            Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => {
                DENIED.to_owned()
            }
            Err(err) => format!("error: {err}"),
        };
        println!("\nresult:{result}");
        if action == "hold" {
            _ = std::io::stdin().read(&mut [0]);
        }
        if action == "park" {
            loop {
                std::thread::park();
            }
        }
    }
}

fn act(action: &str) -> std::io::Result<String> {
    let (name, argument) = action.split_once(' ').unwrap_or((action, ""));
    match name {
        "read" => _ = std::fs::read(argument)?,
        "write" => std::fs::write(argument, "written")?,
        "list" => _ = std::fs::read_dir(argument)?,
        "append" => _ = std::fs::File::options().append(true).open(argument)?,
        "hold" | "park" => return Ok("holding".into()),
        "connect" => {
            _ = TcpStream::connect((
                Ipv4Addr::LOCALHOST,
                argument.parse().unwrap(),
            ))?;
        }
        #[cfg(target_os = "macos")]
        "listen" => _ = TcpListener::bind(argument)?,
        #[cfg(target_os = "macos")]
        "listen-udp" => _ = UdpSocket::bind(argument)?,
        #[cfg(target_os = "macos")]
        "connectx" => connectx(argument.parse().unwrap())?,
        #[cfg(target_os = "macos")]
        "remove-folder" => std::fs::remove_dir(argument)?,
        #[cfg(target_os = "macos")]
        "move-folder" => {
            let (from, to) = argument.split_once(' ').unwrap();
            std::fs::rename(from, to)?;
        }
        #[cfg(target_os = "macos")]
        "start-in-another-group" => {
            use std::os::unix::process::CommandExt;
            _ = std::process::Command::new("/bin/sh")
                .args(["-c", "sleep 20; echo still here"])
                .process_group(0)
                .spawn()?;
        }
        "variable" => {
            if std::env::var_os(argument).is_none() {
                return Ok("not set".into());
            }
        }
        #[cfg(target_os = "linux")]
        "start-sleeper" => {
            _ = std::process::Command::new("/usr/bin/sleep")
                .arg("infinity")
                .spawn()?;
        }
        #[cfg(target_os = "linux")]
        "connect-bus" => {
            let address = std::env::var("DBUS_SESSION_BUS_ADDRESS").unwrap();
            let path = address.strip_prefix("unix:path=").unwrap();
            _ = std::os::unix::net::UnixStream::connect(path)?;
        }
        #[cfg(windows)]
        _ => return super::windows::tests::act(action),
        #[cfg(not(windows))]
        _ => panic!("unknown action {action}"),
    }
    Ok(OK.into())
}

/// Gives a UDP socket its own port with the call that looks at no rule for it. It can't connect to port 0,
/// but keeps the port.
#[cfg(target_os = "macos")]
fn connectx(port: u16) -> std::io::Result<()> {
    use std::{
        io::Error,
        os::fd::{AsRawFd, FromRawFd, OwnedFd},
        ptr::{from_ref, null, null_mut},
    };

    let address = |port: u16| libc::sockaddr_in {
        sin_len: size_of::<libc::sockaddr_in>() as u8,
        sin_family: libc::AF_INET as libc::sa_family_t,
        sin_port: port.to_be(),
        sin_addr: libc::in_addr {
            s_addr: u32::from(Ipv4Addr::LOCALHOST).to_be(),
        },
        sin_zero: [0; 8],
    };
    let length = size_of::<libc::sockaddr_in>() as libc::socklen_t;
    let (own, target) = (address(port), address(0));
    let ends = libc::sa_endpoints_t {
        sae_srcif: 0,
        sae_srcaddr: from_ref(&own).cast(),
        sae_srcaddrlen: length,
        sae_dstaddr: from_ref(&target).cast(),
        sae_dstaddrlen: length,
    };
    unsafe {
        let socket = libc::socket(libc::AF_INET, libc::SOCK_DGRAM, 0);
        if socket < 0 {
            return Err(Error::last_os_error());
        }
        let socket = OwnedFd::from_raw_fd(socket);
        let result = libc::connectx(
            socket.as_raw_fd(),
            from_ref(&ends),
            0,
            0,
            null(),
            0,
            null_mut(),
            null_mut(),
        );
        if result != 0 {
            return Err(Error::last_os_error());
        }
    }
    Ok(())
}

/// A rule, what a sandbox does with it, and whether that works with the rule alone.
struct Row {
    rules: SandboxRules,
    action: String,
    works: bool,
}

/// A row for each rule that a program can notice on this system. None of it works without a rule.
fn rows(fixture: &Fixture, port: u16) -> Vec<Row> {
    let folder = fixture.folder("folder");
    // A new rule stops this from compiling, so that it gets a row here, or a reason for none.
    let SandboxRules {
        // `blocks_beat_what_the_command_gives`
        paths: _,
        never: _,
        folders: _,
        registry_keys: _,
        environment: _,
        // Only that it opens nothing here. A test doesn't connect to other computers.
        internet: _,
        this_computer: _,
        // `a_sandbox_cannot_listen_on_the_port_of_another_program`
        never_listen: _,
        desktop: _,
        // Need a desktop that is running.
        portals: _,
        // `api::service::tests`
        requests: _,
    } = SandboxRules::default();
    vec![
        Row {
            rules: SandboxRules {
                folders: vec![folder.clone()],
                ..Default::default()
            },
            action: write(&folder),
            works: true,
        },
        Row {
            rules: SandboxRules {
                environment: ["PATH".into()].into(),
                ..Default::default()
            },
            action: action("variable", "PATH"),
            works: true,
        },
        // On Windows it is only for Java, which has its own tests.
        #[cfg(not(windows))]
        Row {
            rules: SandboxRules {
                this_computer: true,
                // Linux can't tell them apart.
                internet: cfg!(target_os = "linux"),
                ..Default::default()
            },
            action: action("connect", port),
            works: true,
        },
        #[cfg(not(target_os = "linux"))]
        Row {
            rules: SandboxRules {
                internet: true,
                ..Default::default()
            },
            action: action("connect", port),
            works: false,
        },
        #[cfg(windows)]
        Row {
            rules: SandboxRules {
                registry_keys: vec![registry_key(fixture)],
                ..Default::default()
            },
            action: action("read-registry", registry_key(fixture)),
            works: true,
        },
        // Windows doesn't need it.
        #[cfg(not(windows))]
        Row {
            rules: SandboxRules {
                desktop: true,
                ..Default::default()
            },
            // Sound plugins, and files that the player picked.
            action: action(
                "list",
                if cfg!(target_os = "macos") {
                    "/Library/Audio/Plug-Ins"
                } else {
                    "/run/flatpak/doc"
                },
            ),
            works: true,
        },
    ]
}

#[cfg(windows)]
fn registry_key(fixture: &Fixture) -> String {
    format!(r"Software\{}", fixture.identity)
}

#[cfg_attr(target_os = "linux", ignore = "needs `bwrap` and `xdg-dbus-proxy`")]
#[tokio::test]
async fn each_rule_allows_one_thing_and_nothing_works_without_one() {
    let fixture = Fixture::new();
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    #[cfg(windows)]
    let registry = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    #[cfg(windows)]
    registry
        .create_subkey(registry_key(&fixture))
        .unwrap()
        .0
        .set_value("value", &"value")
        .unwrap();

    let rows = rows(&fixture, port);
    let actions = rows
        .iter()
        .map(|row| row.action.clone())
        .collect::<Vec<_>>();
    let closed = fixture.results(SandboxRules::default(), &actions).await;
    for (action, result) in actions.iter().zip(&closed) {
        assert_ne!(result, OK, "{action} without a rule");
    }
    for row in rows {
        let results = fixture.results(row.rules, &actions).await;
        for (action, result) in actions.iter().zip(&results) {
            assert_eq!(
                result == OK,
                *action == row.action && row.works,
                "{action} with the rule for {}: {result}",
                row.action
            );
        }
    }
    #[cfg(windows)]
    registry.delete_subkey(registry_key(&fixture)).unwrap();
}

/// Each thing that a default was opened for, and the nearest thing that stays closed: whether a game
/// has it, and a server.
fn default_rows() -> Vec<(String, bool, bool)> {
    let variable = |name| action("variable", name);
    #[cfg_attr(windows, expect(unused_mut, reason = "it has no others"))]
    let mut rows = vec![
        (variable("SteamGameId"), true, false),
        (variable("SteamAppUser"), false, false),
    ];
    // What is in it depends on the player: `a_game_gets_no_keyboard_that_the_player_can_read`
    #[cfg(target_os = "linux")]
    rows.push((action("list", "/dev/input"), true, false));
    #[cfg(target_os = "macos")]
    for root in ["/opt/homebrew", "/usr/local"] {
        for (folder, open) in [("Cellar", true), ("var", false)] {
            let folder = Path::new(root).join(folder);
            if folder.exists() {
                rows.push((action("list", folder.display()), open, open));
            }
        }
    }
    rows
}

/// Runs itself again with what Steam sets for a program that it starts.
#[cfg_attr(target_os = "linux", ignore = "needs `bwrap` and `xdg-dbus-proxy`")]
#[tokio::test]
async fn the_defaults_open_what_mods_need_and_nothing_next_to_it() {
    const AGAIN: &str = "COPAL_SANDBOX_TEST_BY_STEAM";
    let fixture = Fixture::new();
    if std::env::var_os(AGAIN).is_none() {
        let output = std::process::Command::new(
            std::env::current_exe().unwrap(),
        )
        .args([
            "--exact",
            "backend::tests::the_defaults_open_what_mods_need_and_nothing_next_to_it",
            "--include-ignored",
        ])
        .envs([(AGAIN, "1"), ("SteamGameId", "1"), ("SteamAppUser", "me")])
        .output()
        .unwrap();
        let text = String::from_utf8_lossy(&output.stdout);
        assert!(text.contains("1 passed"), "{output:?}");
        return;
    }

    let rows = default_rows();
    let actions = rows.iter().map(|row| row.0.clone()).collect::<Vec<_>>();
    let game = SandboxRules {
        // A test leaves the player's documents alone.
        folders: Vec::new(),
        ..SandboxRules::game()
    };
    let game = fixture.results(game, &actions).await;
    let server = fixture.results(SandboxRules::server(), &actions).await;
    for (index, (action, in_game, in_server)) in rows.iter().enumerate() {
        let results = [&game[index], &server[index]];
        assert_eq!(
            results.map(|result| result == OK),
            [*in_game, *in_server],
            "{action} in a game and a server: {results:?}"
        );
    }
}

#[cfg_attr(target_os = "linux", ignore = "needs `bwrap`")]
#[tokio::test]
async fn blocks_beat_what_the_command_gives() {
    let fixture = Fixture::new();
    let folder = fixture.folder("folder");
    let mut command = fixture.command("a", &[read(&folder), write(&folder)]);
    command.read_write_paths.push(folder.clone());
    command.rules.paths = vec![PathRule::Unblock(folder.clone())];
    command.rules.never = vec![PathRule::HardBlockWrite(folder.clone())];
    let mut sandbox = fixture.start(command).await;
    assert_eq!(sandbox.next(), OK);
    assert_ne!(sandbox.next(), OK);
    sandbox.finish().await;

    let mut command = fixture.command("a", &[]);
    command.read_only_paths.push(folder.clone());
    command.rules.never = vec![PathRule::HardBlock(folder)];
    let env = SandboxEnv::without_desktop(None).await.unwrap();
    env.spawn(command).await.unwrap_err();
}

/// CI also runs it where the system forbids sandboxes, and says who does.
#[cfg_attr(target_os = "linux", ignore = "needs `bwrap`")]
#[tokio::test]
async fn a_check_says_what_is_wrong() {
    let fixture = Fixture::new();
    let env = SandboxEnv::without_desktop(None).await.unwrap();
    let works = env.check(fixture.command("a", &[])).await;
    if let Ok(expected) = std::env::var("COPAL_SANDBOX_TEST_FORBIDDEN_BY") {
        let error = works.unwrap_err();
        let Some(SandboxError::Forbidden { by, output }) = error.downcast_ref()
        else {
            panic!("{error:?}");
        };
        assert_eq!(format!("{by:?}"), expected, "{output}");
        return;
    }
    works.unwrap();

    let mut command = fixture.command("a", &[]);
    command.args = vec!["--no-such-option".into()];
    let error = env.check(command).await.unwrap_err();
    assert!(
        matches!(
            error.downcast_ref(),
            Some(SandboxError::ProgramFailed { output, .. })
                if output.contains("no-such-option")
        ),
        "{error:?}"
    );
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_bubblewrap_that_is_not_there_is_named() {
    let error = SandboxEnv::without_desktop(Some("/no/bwrap".into()))
        .await
        .unwrap_err();
    assert!(matches!(
        error.downcast_ref(),
        Some(SandboxError::NoBubblewrap)
    ));
}

#[cfg_attr(target_os = "linux", ignore = "needs `bwrap`")]
#[tokio::test]
async fn output_goes_to_a_file_that_no_rule_gives() {
    let fixture = Fixture::new();
    let path = fixture.dir.path().join("output.log");
    let output = std::fs::File::options()
        .append(true)
        .create(true)
        .open(&path)
        .unwrap();
    let mut command = fixture.command(
        "a",
        &[
            action("append", path.display()),
            action("variable", ACTIONS),
        ],
    );
    command.stdout = SandboxStdio::File(output);
    let mut child = SandboxEnv::without_desktop(None)
        .await
        .unwrap()
        .spawn(command)
        .await
        .unwrap();
    assert!(child.stdout.is_none());
    child.wait().await.unwrap();
    let mut output = std::fs::File::open(&path).map(BufReader::new).unwrap();
    assert_ne!(next_result(&mut output), OK);
    assert_eq!(next_result(&mut output), OK);
}

#[cfg(unix)]
#[cfg_attr(target_os = "linux", ignore = "needs `bwrap`")]
#[tokio::test]
async fn its_process_group_is_the_whole_sandbox() {
    let fixture = Fixture::new();
    let mut command = fixture.command("a", &["park".into()]);
    command.die_with_parent = false;
    let mut sandbox = fixture.start(command).await;
    assert_eq!(sandbox.next(), "holding");
    let group = -(sandbox.child.id().unwrap() as libc::pid_t);
    assert_eq!(unsafe { libc::kill(group, libc::SIGKILL) }, 0);
    // Its output ends only once every process inside has.
    sandbox.results.read_to_end(&mut Vec::new()).unwrap();
    assert!(!sandbox.child.wait().await.unwrap().success());
}

#[cfg(unix)]
#[cfg_attr(target_os = "linux", ignore = "needs `bwrap` and `xdg-dbus-proxy`")]
#[tokio::test]
async fn what_it_leaves_behind_stays_until_it_has_ended() {
    let fixture = Fixture::new();
    let mut command = fixture.command("a", &["hold".into()]);
    // On macOS it runs on either way.
    command.die_with_parent = cfg!(target_os = "macos");
    // Without it Bubblewrap leaves nothing.
    command.rules.desktop = true;
    let mut sandbox = fixture.start(command).await;
    assert_eq!(sandbox.next(), "holding");
    let Running {
        child,
        stdin,
        mut results,
    } = sandbox;
    let file = fixture.dir.path().join("saved.json");
    child.saved().unwrap().save(&file).unwrap();
    let file_mode = std::os::unix::fs::MetadataExt::mode(
        &std::fs::metadata(&file).unwrap(),
    );
    assert_eq!(file_mode & 0o777, 0o600);
    let saved = crate::SavedSandbox::load(&file).unwrap().unwrap();
    drop(child);
    // On Linux the second one is a socket, which goes at once. The sandbox has its own hold on it.
    assert!(saved.leftovers[0].exists());

    drop(stdin);
    results.read_to_end(&mut Vec::new()).unwrap();
    saved.clean_up().unwrap();
    assert!(!saved.leftovers.iter().any(|path| path.exists()));
}

#[cfg(target_os = "linux")]
#[cfg_attr(target_os = "linux", ignore = "needs `bwrap`")]
#[tokio::test]
async fn it_ends_with_its_first_process() {
    let fixture = Fixture::new();
    let command = fixture.command("a", &["start-sleeper".into()]);
    let mut sandbox = fixture.start(command).await;
    assert_eq!(sandbox.next(), OK);
    // The sleeper has it too, and never ends by itself.
    sandbox.results.read_to_end(&mut Vec::new()).unwrap();
    assert!(sandbox.child.wait().await.unwrap().success());
}

/// Runs itself again with nothing of this desktop, as a service has it.
#[cfg(target_os = "linux")]
#[cfg_attr(target_os = "linux", ignore = "needs `bwrap`")]
#[tokio::test]
async fn a_service_starts_one_with_its_own_bubblewrap() {
    const BUBBLEWRAP: &str = "COPAL_SANDBOX_TEST_BUBBLEWRAP";
    let Some(bubblewrap) = std::env::var_os(BUBBLEWRAP) else {
        let bubblewrap = super::linux::find_command("bwrap")
            .await
            .unwrap()
            .into_os_string();
        let output = std::process::Command::new(
            std::env::current_exe().unwrap(),
        )
        .args([
            "--exact",
            "backend::tests::a_service_starts_one_with_its_own_bubblewrap",
            "--ignored",
        ])
        .env_clear()
        .env(BUBBLEWRAP, bubblewrap)
        .output()
        .unwrap();
        let text = String::from_utf8_lossy(&output.stdout);
        assert!(text.contains("1 passed"), "{output:?}");
        return;
    };
    let fixture = Fixture::new();
    let env = SandboxEnv::without_desktop(Some(bubblewrap.into()))
        .await
        .unwrap();
    let folder = fixture.folder("folder");
    let mut command = fixture.command("a", &[write(&folder)]);
    command.rules = SandboxRules::server();
    command.read_write_paths.push(folder);
    command.die_with_parent = false;
    let mut child = env.spawn(command).await.unwrap();
    let mut results = BufReader::new(child.stdout.take().unwrap());
    assert_eq!(next_result(&mut results), OK);
    assert!(child.saved().unwrap().leftovers.is_empty());
    assert!(child.wait().await.unwrap().success());

    let mut command = fixture.command("a", &[]);
    command.rules.desktop = true;
    let error = env.spawn(command).await.unwrap_err();
    assert!(error.to_string().contains("without a desktop"), "{error}");
}

#[cfg(target_os = "linux")]
#[cfg_attr(
    target_os = "linux",
    ignore = "needs `bwrap`, `xdg-dbus-proxy` and a session bus"
)]
#[tokio::test]
async fn it_reaches_the_desktop_when_its_starter_is_gone() {
    let fixture = Fixture::new();
    let connect = || "connect-bus".to_owned();
    let actions = [connect(), "hold".into(), connect()];
    let mut command = fixture.command("a", &actions);
    command.rules.desktop = true;
    command.die_with_parent = false;
    let mut sandbox = fixture.start(command).await;
    assert_eq!(sandbox.next(), OK);
    assert_eq!(sandbox.next(), "holding");
    let Running {
        child,
        stdin,
        mut results,
    } = sandbox;
    let saved = child.saved().unwrap().clone();
    drop(child);
    drop(stdin);
    assert_eq!(next_result(&mut results), OK);
    results.read_to_end(&mut Vec::new()).unwrap();
    saved.clean_up().unwrap();
}

/// Makes an answer several times longer than what a pipe holds.
pub(super) const LONG: usize = 20_000;

/// A program on this computer that answers with its name and what it was told until the end.
pub(super) async fn local_program(name: &'static str) -> SocketAddr {
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            tokio::spawn(async move {
                stream.write_all(name.as_bytes()).await.unwrap();
                let mut heard = String::new();
                stream.read_to_string(&mut heard).await.unwrap();
                let answer = format!(" heard {heard}").repeat(LONG);
                stream.write_all(answer.as_bytes()).await.unwrap();
            });
        }
    });
    address
}

/// With the internet as a game has it, and without. Linux then has no network at all.
#[cfg(unix)]
#[cfg_attr(target_os = "linux", ignore = "needs `bwrap` and `xdg-dbus-proxy`")]
#[tokio::test(flavor = "multi_thread")]
async fn java_reaches_only_the_local_programs_it_is_given() {
    let fixture = Fixture::new();
    let java = PathBuf::from(std::env::var_os("JAVA_HOME").unwrap());
    let folder = fixture.folder("Game");
    let program = folder.join("Connect.java");
    std::fs::write(&program, include_str!("windows/tests/Connect.java"))
        .unwrap();
    let programs =
        [local_program("first").await, local_program("second").await];
    let other = local_program("other").await;
    for internet in [true, false] {
        let mut local_programs = crate::LocalPrograms::default();
        let [first, second] =
            programs.map(|program| local_programs.allow(program).to_string());
        let again = format!("again/{first}");
        let mut command = fixture.command("a", &[]);
        command.is_jvm = true;
        command.executable = java.join("bin").join("java");
        command.args = [first, second, again, other.to_string()]
            .map(Into::into)
            .into();
        command.args.insert(0, program.clone().into());
        command.shared_read_only_paths.push(java.clone());
        command.read_write_paths.push(folder.clone());
        command.working_directory = Some(folder.clone());
        command.local_programs = local_programs;
        command.extra_environment = [
            ("SAY".into(), "hello".into()),
            ("PROGRAM".into(), program.clone().into()),
        ]
        .into();
        command.rules.internet = internet;
        command.rules.desktop = internet;
        // As a game has it. No system but Windows really keeps them apart for Java.
        command.rules.this_computer = internet;
        let mut sandbox = fixture.start(command).await;
        _ = sandbox.next();
        std::io::Write::write_all(sandbox.stdin.as_mut().unwrap(), b"\n")
            .unwrap();
        for name in ["first", "second", "first"] {
            let answer = format!("{name}{}", " heard hello".repeat(LONG));
            assert!(sandbox.next() == answer, "all of what {name} says");
        }
        assert_eq!(sandbox.next().starts_with("other"), internet);
        sandbox.finish().await;
    }
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn a_sandbox_cannot_listen_on_the_port_of_another_program() {
    let fixture = Fixture::new();
    let other = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)).unwrap();
    let taken = other.local_addr().unwrap().port();
    let mut addresses = ["0.0.0.0", "127.0.0.1", "[::]", "[::1]"]
        .map(String::from)
        .to_vec();
    // The address for other computers. Connecting a UDP socket sends nothing.
    let udp = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).unwrap();
    if udp.connect("192.0.2.1:9").is_ok() {
        addresses.push(udp.local_addr().unwrap().ip().to_string());
    }
    let mut closed = vec![action("connectx", taken)];
    for address in addresses {
        for name in ["listen", "listen-udp"] {
            closed.push(action(name, format!("{address}:{taken}")));
        }
    }
    let open = [
        action("listen", "0.0.0.0:0"),
        action("listen-udp", "0.0.0.0:0"),
        action("connect", taken),
    ];
    let actions = [closed.as_slice(), &open].concat();

    let rules = SandboxRules {
        never_listen: [taken].into(),
        ..SandboxRules::server()
    };
    let results = fixture.results(rules, &actions).await;
    for (index, (action, result)) in actions.iter().zip(&results).enumerate() {
        let expected = if index < closed.len() { DENIED } else { OK };
        assert_eq!(result, expected, "{action}");
    }
}

/// The next sandbox would get what a link there leads to.
#[cfg(target_os = "macos")]
#[tokio::test]
async fn a_sandbox_cannot_take_its_folder_away() {
    let fixture = Fixture::new();
    let own = fixture.dir.path().join("own");
    std::fs::create_dir(&own).unwrap();
    let other = fixture.folder("other");
    let moved = format!("{} {}", own.display(), other.join("own").display());
    let actions = [
        action("move-folder", moved),
        action("remove-folder", own.display()),
        write(&own),
    ];
    let mut command = fixture.command("a", &actions);
    command.read_write_paths = vec![own, other];
    let mut sandbox = fixture.start(command).await;
    for (action, expected) in actions.iter().zip([DENIED, DENIED, OK]) {
        assert_eq!(sandbox.next(), expected, "{action}");
    }
    sandbox.finish().await;
}

/// Linux and Windows end all of a sandbox by themselves.
#[cfg(target_os = "macos")]
#[tokio::test]
async fn what_leaves_the_group_of_a_sandbox_ends_with_it() {
    let fixture = Fixture::new();
    let actions = ["start-in-another-group".to_owned(), "hold".to_owned()];
    let mut sandbox = fixture.start(fixture.command("a", &actions)).await;
    assert_eq!(sandbox.next(), OK);
    sandbox.next();
    let Running {
        mut child,
        stdin: _stdin,
        mut results,
    } = sandbox;
    child.kill().await.unwrap();
    child.wait().await.unwrap();

    // Ends when nothing has the other side anymore.
    let mut said = String::new();
    results.read_to_string(&mut said).unwrap();
    assert!(!said.contains("still here"), "{said}");
}
