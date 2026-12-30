//! Real sandboxes, started from this test program, that say what Windows let them do.

use std::{
    ffi::OsStr,
    io::{BufRead, BufReader, PipeReader, PipeWriter, Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream},
    os::windows::{
        io::{AsRawHandle, OwnedHandle},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Mutex, MutexGuard, PoisonError},
};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use windows::{
    Win32::{
        Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0, WIN32_ERROR},
        Security::{
            Isolation::DeleteAppContainerProfile, SECURITY_CAPABILITIES,
            SID_AND_ATTRIBUTES,
        },
        System::{
            Console::{CTRL_BREAK_EVENT, GenerateConsoleCtrlEvent},
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW,
                JOB_OBJECT_LIMIT_BREAKAWAY_OK,
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JobObjectExtendedLimitInformation, SetInformationJobObject,
            },
            SystemServices::SE_GROUP_ENABLED,
            Threading::{
                CREATE_NO_WINDOW, CREATE_SUSPENDED, CreateProcessW,
                EXTENDED_STARTUPINFO_PRESENT, GetExitCodeProcess, INFINITE,
                OpenProcess, OpenThread,
                PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
                PROCESS_DUP_HANDLE, PROCESS_INFORMATION,
                PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
                PROCESS_TERMINATE, PROCESS_VM_READ, STARTUPINFOEXW,
                STARTUPINFOW, THREAD_GET_CONTEXT, TerminateProcess,
                WaitForSingleObject,
            },
        },
    },
    core::PCWSTR,
};
use winreg::{RegKey, enums::HKEY_CURRENT_USER};

use super::{
    AttributeList, ProcThreadAttribute,
    acl::{AppliedAclLedger, Grant, PermissionType},
    appcontainer,
    sid::{Sid, wide},
};
use crate::{
    LocalPrograms, SandboxChild, SandboxCommand, SandboxEnv, SandboxRules,
    SandboxStdio,
};

/// The test that a sandbox runs. Outside of one it does nothing.
const INSIDE: &str = "backend::windows::tests::inside";
const ACTIONS: &str = "COPAL_SANDBOX_TEST_ACTIONS";
const OK: &str = "ok";
const DENIED: &str = "permission denied";

/// Tests change the permissions of the same folders above theirs, so they take turns.
static TURN: Mutex<()> = Mutex::new(());

/// One identity with its folders, taken back when dropped.
struct Fixture {
    identity: String,
    dir: tempfile::TempDir,
    _turn: MutexGuard<'static, ()>,
}

impl Fixture {
    fn new() -> Self {
        let turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
        Self {
            identity: format!("CopalSandboxTest.{}", uuid::Uuid::now_v7()),
            dir: tempfile::tempdir().unwrap(),
            _turn: turn,
        }
    }

    /// A folder with a file in it.
    fn folder(&self, name: &str) -> PathBuf {
        let folder = self.dir.path().join(name);
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("file.txt"), name).unwrap();
        folder
    }

    fn command(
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

    async fn start(&self, command: SandboxCommand) -> Running {
        let mut child = SandboxEnv::new()
            .await
            .unwrap()
            .spawn(command)
            .await
            .unwrap();
        Running {
            results: BufReader::new(child.stdout.take().unwrap()),
            stdin: child.stdin.take(),
            child,
        }
    }

    fn sid(&self) -> String {
        appcontainer::create_app_container(
            self.identity.as_ref(),
            "copal-sandbox test".as_ref(),
        )
        .unwrap()
        .to_text()
        .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let sid = self.sid();
        let ledger = AppliedAclLedger::open(&sid).unwrap();
        for grant in ledger
            .lock()
            .unwrap()
            .prepare(Vec::new())
            .unwrap()
            .old_effective()
        {
            // What needs an administrator was never given.
            _ = appcontainer::revoke_grant(grant);
        }
        _ = RegKey::predef(HKEY_CURRENT_USER)
            .delete_subkey(format!(r"Software\MinecraftSandbox\{sid}"));
        _ = unsafe {
            DeleteAppContainerProfile(PCWSTR(wide(&self.identity).as_ptr()))
        };
    }
}

struct Running {
    child: SandboxChild,
    stdin: Option<PipeWriter>,
    results: BufReader<PipeReader>,
}

impl Running {
    /// What the next action did.
    fn next(&mut self) -> String {
        next_result(&mut self.results)
    }

    /// Ends one that holds, by closing its input.
    async fn finish(mut self) {
        drop(self.stdin.take());
        self.child.wait().await.unwrap();
    }
}

/// The test harness prints lines of its own around ours.
fn next_result(output: &mut impl BufRead) -> String {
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

fn action(name: &str, argument: impl std::fmt::Display) -> String {
    format!("{name} {argument}")
}

fn read(path: &Path) -> String {
    action("read", path.join("file.txt").display())
}

fn write(path: &Path) -> String {
    action("write", path.join("file.txt").display())
}

#[tokio::test]
async fn two_labels_reach_only_their_own_folders() {
    let fixture = Fixture::new();
    let [folder_a, folder_b, shared] =
        ["a", "b", "shared"].map(|name| fixture.folder(name));
    let actions = [
        &folder_a,
        &folder_b,
        &fixture.dir.path().join("private").join("a"),
        &fixture.dir.path().join("private").join("b"),
    ]
    .into_iter()
    .flat_map(|folder| [read(folder), write(folder)])
    .chain([read(&shared), write(&shared), "hold".into()])
    .collect::<Vec<_>>();
    for label in ["a", "b"] {
        fixture.folder(&format!("private/{label}"));
    }

    // Both run at once, so each one starts or stays with the other's folders given out.
    let mut running = Vec::new();
    for (label, folder) in [("a", &folder_a), ("b", &folder_b)] {
        let mut command = fixture.command(label, &actions);
        command.read_write_paths.push(folder.clone());
        command.shared_read_only_paths.push(shared.clone());
        running.push(fixture.start(command).await);
    }
    let mut results = Vec::new();
    for sandbox in &mut running {
        results.push(
            (0..actions.len())
                .map(|_| sandbox.next())
                .collect::<Vec<_>>(),
        );
    }
    for sandbox in running {
        sandbox.finish().await;
    }

    let own = [OK, OK];
    let other = [DENIED, DENIED];
    let read_only = [OK, DENIED];
    let holding = ["holding"].as_slice();
    assert_eq!(
        results[0],
        [&own[..], &other, &own, &other, &read_only, holding].concat()
    );
    assert_eq!(
        results[1],
        [&other[..], &own, &other, &own, &read_only, holding].concat()
    );
}

#[tokio::test]
async fn a_sandbox_cannot_open_another_ones_processes() {
    let fixture = Fixture::new();
    let folder = fixture.folder("a");
    let mut command = fixture.command(
        "a",
        &["own-thread".into(), "start-child".into(), "hold".into()],
    );
    command.read_write_paths.push(folder);
    let mut target = fixture.start(command).await;
    let thread = target.next();
    let grandchild = target.next();
    assert!(
        grandchild.parse::<u32>().is_ok(),
        "start-child: {grandchild}"
    );
    assert_eq!(target.next(), "holding");
    let process = target.child.id().unwrap();

    let actions = [
        action("open-process", process),
        action("open-thread", thread),
        action("open-process", &grandchild),
    ];
    // The same label shows that each of these works when it is allowed.
    for (label, expected) in [("b", DENIED), ("a", OK)] {
        let mut sandbox = fixture.start(fixture.command(label, &actions)).await;
        for action in &actions {
            assert_eq!(sandbox.next(), expected, "{label}: {action}");
        }
        sandbox.finish().await;
    }
    target.child.kill().await.unwrap();
}

#[tokio::test]
async fn a_sandbox_cannot_take_another_ones_label() {
    let fixture = Fixture::new();
    let folder = fixture.folder("a");
    let mut command = fixture.command("a", &["hold".into()]);
    command.read_write_paths.push(folder.clone());
    let mut owner = fixture.start(command).await;
    assert_eq!(owner.next(), "holding");

    let label = appcontainer::label_sid(&fixture.command("a", &[]))
        .unwrap()
        .to_text()
        .unwrap();
    let own = appcontainer::label_sid(&fixture.command("b", &[]))
        .unwrap()
        .to_text()
        .unwrap();
    let sid = fixture.sid();
    // We may, so what stops a sandbox is not a mistake in the call.
    start_with_label(&sid, &label).unwrap();
    // A sandbox may only start others below itself, which have four more numbers.
    let below = format!("{sid}-1-2-3-4");
    let actions =
        [&own, &label].map(|label| format!("use-label {below} {label}"));
    let mut thief = fixture.start(fixture.command("b", &actions)).await;
    // Windows accepts its own label, and then lacks a folder that nobody made.
    let own = thief.next();
    assert!(own.ends_with("(os error 2)"), "{own}");
    assert_eq!(thief.next(), DENIED);
    thief.finish().await;
    owner.finish().await;
}

#[tokio::test]
async fn a_game_can_join_a_server_on_the_same_computer() {
    let fixture = Fixture::new();
    let mut command =
        fixture.command("server", &["listen".into(), "hold".into()]);
    command.rules.internet = true;
    let mut server = fixture.start(command).await;
    let port = server.next();
    assert_eq!(server.next(), "holding");

    let mut command = fixture.command("game", &[action("connect", port)]);
    command.rules.internet = true;
    let mut game = fixture.start(command).await;
    assert_eq!(game.next(), OK);
    game.finish().await;
    server.finish().await;
}

#[tokio::test]
async fn each_sandbox_has_its_own_home_and_temporary_folder() {
    let fixture = Fixture::new();
    let names = ["TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA"];
    let command =
        fixture.command("a", &names.map(|name| action("write-in", name)));
    let mut sandbox = fixture.start(command).await;
    let private = fixture.dir.path().join("private").join("a");
    for name in names {
        let written = sandbox.next();
        assert!(
            Path::new(&written).starts_with(&private),
            "{name}: {written}"
        );
    }
    sandbox.finish().await;
}

#[tokio::test]
async fn a_start_that_fails_takes_its_access_back() {
    let fixture = Fixture::new();
    let folder = fixture.folder("a");
    let mut command = fixture.command("a", &[]);
    command.executable = fixture.dir.path().join("a").join("file.txt");
    command.read_write_paths.push(folder.clone());
    SandboxEnv::new()
        .await
        .unwrap()
        .spawn(command)
        .await
        .unwrap_err();

    let label = appcontainer::label_sid(&fixture.command("a", &[])).unwrap();
    let grant = Grant::from_path(
        &label.to_text().unwrap(),
        &folder,
        PermissionType::Write,
    )
    .unwrap()
    .unwrap();
    assert!(!appcontainer::is_grant_listed(&grant).unwrap());
    let ledger = AppliedAclLedger::open(&fixture.sid()).unwrap();
    let mut prepared = ledger.lock().unwrap().prepare(Vec::new()).unwrap();
    prepared.finalize_pruning(&[]).unwrap();
    assert_eq!(prepared.old_effective(), []);
}

fn run(program: &str, args: &[&OsStr]) {
    let done = Command::new(program).args(args).output().unwrap();
    assert!(done.status.success(), "{done:?}");
}

/// Runs the Java of this computer, which building the agent needs too.
#[tokio::test]
async fn java_finds_its_files_below_a_folder_of_an_administrator() {
    let fixture = Fixture::new();
    let closed = fixture.folder(r"Own\Closed");
    let user = std::env::var("USERNAME").unwrap();
    // On GitHub it has permissions of its own, which would stay
    run("icacls", &[closed.as_os_str(), "/reset".as_ref()]);
    // As in a folder that an administrator made, the user can do all but change its permissions
    run(
        "icacls",
        &[
            closed.as_os_str(),
            "/inheritance:r".as_ref(),
            "/grant:r".as_ref(),
            "*S-1-3-4:M".as_ref(),
            format!("{user}:(OI)(CI)(IO)F").as_ref(),
        ],
    );
    let folder = fixture.folder(r"Own\Closed\Game").canonicalize().unwrap();
    let folder = appcontainer::strip_verbatim_prefix(&folder);
    let outside = fixture.folder("outside");
    for (link, to) in [
        (folder.join("link"), &outside),
        (closed.join("link"), &folder),
    ] {
        run(
            "cmd",
            &[
                "/C".as_ref(),
                "mklink".as_ref(),
                "/J".as_ref(),
                link.as_ref(),
                to.as_ref(),
            ],
        );
    }
    let program = folder.join("Paths.java");
    std::fs::write(&program, include_str!("tests/Paths.java")).unwrap();

    let java = PathBuf::from(std::env::var_os("JAVA_HOME").unwrap());
    let mut command = fixture.command("a", &[]);
    command.is_jvm = true;
    command.executable = java.join("bin").join("java.exe");
    command.args = vec![program.into(), folder.clone().into()];
    command.shared_read_only_paths.push(java);
    command.read_write_paths.push(folder.clone());
    let mut sandbox = fixture.start(command).await;

    let real = folder.join("file.txt");
    assert_eq!(sandbox.next(), real.display().to_string());
    assert_eq!(sandbox.next(), "AccessDeniedException");
    assert_eq!(sandbox.next(), "NoSuchFileException");
    assert_eq!(sandbox.next(), "true", "a temporary file");
    assert_eq!(sandbox.next(), "true", "free space");
    assert_eq!(sandbox.next(), "0", "free space of a missing file");
    assert_eq!(sandbox.next(), "true", "writing a zip");
    assert_eq!(sandbox.next(), "false", "writing to Java itself");
    for what in ["a link in", "another file in", "the names in"] {
        assert_eq!(sandbox.next(), "AccessDeniedException", "{what} Closed");
    }
    sandbox.finish().await;
}

/// Makes an answer several times longer than what a pipe holds.
const LONG: usize = 20_000;

/// A program on this computer that answers with its name and what it was told until the end.
async fn local_program(name: &'static str) -> SocketAddr {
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

// Several threads, because these tests wait for a sandbox while the pipes have to go on.
#[tokio::test(flavor = "multi_thread")]
async fn java_reaches_only_the_local_programs_it_is_given() {
    let fixture = Fixture::new();
    let java = PathBuf::from(std::env::var_os("JAVA_HOME").unwrap());
    let folder = fixture.folder("Game");
    let program = folder.join("Connect.java");
    std::fs::write(&program, include_str!("tests/Connect.java")).unwrap();
    let programs =
        [local_program("first").await, local_program("second").await];
    let other = local_program("other").await;
    let mut local_programs = LocalPrograms::default();
    let [first, second] =
        programs.map(|program| local_programs.allow(program).to_string());
    let mut command = fixture.command("a", &[]);
    command.is_jvm = true;
    command.executable = java.join("bin").join("java.exe");
    command.args = [first.clone(), second, first, other.to_string()]
        .map(Into::into)
        .into();
    command.args.insert(0, program.into());
    command.shared_read_only_paths.push(java);
    command.read_write_paths.push(folder);
    command.local_programs = local_programs;
    // Nobody gave the permission for this, so it starts without it.
    command.rules.this_computer = true;
    let env = SandboxEnv::new().await.unwrap();
    assert!(!env.this_computer_is_allowed(&fixture.identity).unwrap());
    let mut sandbox = fixture.start(command).await;

    // Outside of a sandbox a program can be first, but gets nothing and does not keep the game out.
    let pipe = format!(r"\\.\pipe\{}", sandbox.next());
    let mut from_us = std::fs::File::open(format!("{pipe}-in")).unwrap();
    let mut to_us = std::fs::File::options()
        .write(true)
        .open(format!("{pipe}-out"))
        .unwrap();
    to_us.write_all(&[7; 64]).unwrap();
    let mut heard = Vec::new();
    _ = from_us.read_to_end(&mut heard);
    assert_eq!(heard.len(), 64, "only what the launcher proves itself with");
    drop((from_us, to_us));

    let input = sandbox.stdin.as_mut().unwrap();
    input.write_all(b"\n").unwrap();
    for name in ["first", "second", "first"] {
        let answer = format!("{name}{}", " heard hello".repeat(LONG));
        assert!(sandbox.next() == answer, "all of what {name} says");
    }
    assert_eq!(sandbox.next(), "ConnectException", "another local program");
    sandbox.finish().await;
}

#[tokio::test]
async fn a_pipe_is_for_one_sandbox() {
    let fixture = Fixture::new();
    let label = appcontainer::label_sid(&fixture.command("a", &[])).unwrap();
    let name = format!("copal-sandbox-test-{}", uuid::Uuid::now_v7());
    let _pipe =
        copal_run::Pipe::listen(&name, &label.to_text().unwrap()).unwrap();
    let open = action("open-pipe", &name);
    let make = action("make-pipe", format!("{name}-next"));
    for (label, expected) in [("b", DENIED), ("a", OK)] {
        let command = fixture.command(label, &[open.clone(), make.clone()]);
        let mut sandbox = fixture.start(command).await;
        assert_eq!(sandbox.next(), expected, "{label}");
        assert_eq!(sandbox.next(), DENIED, "{label} makes one");
        sandbox.finish().await;
    }
}

#[tokio::test]
async fn no_sandbox_is_let_into_the_top_folders() {
    let fixture = Fixture::new();
    let mut command = fixture.command("a", &["hold".into()]);
    command.read_write_paths.push(fixture.folder("a"));
    let mut sandbox = fixture.start(command).await;
    assert_eq!(sandbox.next(), "holding");

    let ledger = AppliedAclLedger::open(&fixture.sid()).unwrap();
    let given = ledger
        .lock()
        .unwrap()
        .prepare(Vec::new())
        .unwrap()
        .old_effective()
        .iter()
        .map(|grant| PathBuf::from(&grant.path))
        .collect::<Vec<_>>();
    let users = PathBuf::from(std::env::var_os("PUBLIC").unwrap());
    let users = users.parent().unwrap().canonicalize().unwrap();
    assert!(!given.is_empty());
    for path in given {
        assert!(path.parent().is_some() && path != users, "{path:?}");
    }
    sandbox.finish().await;
}

/// Or a Java installed there would need an administrator.
#[test]
fn windows_lets_every_sandbox_read_program_files() {
    let fixture = Fixture::new();
    let program_files =
        PathBuf::from(std::env::var_os("ProgramFiles").unwrap());
    let grant =
        Grant::from_path(&fixture.sid(), &program_files, PermissionType::Read)
            .unwrap()
            .unwrap();
    assert!(appcontainer::is_already_granted(&grant).unwrap());
}

/// How the program that started a sandbox goes away.
#[derive(Clone, Copy, Debug)]
enum Ending {
    IsKilled,
    /// The terminal it runs in closes, which ends every program that shares its console.
    ConsoleEnds,
    /// It was itself in the job of another program, such as an updater, which closes.
    OuterJobCloses,
}

fn outlives_its_starter(die_with_parent: bool, ending: Ending) -> bool {
    let fixture = Fixture::new();
    let start = format!(
        "start-sandbox {die_with_parent} {} {}",
        fixture.identity,
        fixture.dir.path().display()
    );
    let mut actions = vec!["hold", start.as_str(), "hold"];
    if matches!(ending, Ending::ConsoleEnds) {
        actions.push("end-console");
    }
    let mut starter = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", INSIDE, "--nocapture", "--test-threads=1"])
        .env(ACTIONS, actions.join("\n"))
        // A console that is not the one of these tests.
        .creation_flags(CREATE_NO_WINDOW.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut output = BufReader::new(starter.stdout.take().unwrap());
    let mut input = starter.stdin.take().unwrap();
    assert_eq!(next_result(&mut output), "holding");
    let outer_job = match ending {
        Ending::OuterJobCloses => Some(outer_job(&starter)),
        Ending::IsKilled | Ending::ConsoleEnds => None,
    };
    input.write_all(b"\n").unwrap();

    let process = next_result(&mut output).parse().unwrap();
    let process = unsafe {
        OpenProcess(
            PROCESS_SYNCHRONIZE
                | PROCESS_TERMINATE
                | PROCESS_QUERY_LIMITED_INFORMATION,
            false,
            process,
        )
    }
    .unwrap();
    assert_eq!(next_result(&mut output), "holding");
    match ending {
        Ending::ConsoleEnds => drop(input),
        Ending::IsKilled => starter.kill().unwrap(),
        Ending::OuterJobCloses => drop(outer_job),
    }
    let ended = starter.wait().unwrap();
    if matches!(ending, Ending::ConsoleEnds) {
        assert!(!ended.success(), "the console did not end it: {ended}");
    }

    // Only one that still runs can end with a code of ours.
    const OURS: u32 = 77;
    unsafe {
        if !die_with_parent {
            _ = TerminateProcess(process, OURS);
        }
        // Returns once Windows has ended it.
        assert_eq!(WaitForSingleObject(process, INFINITE), WAIT_OBJECT_0);
        let mut code = 0;
        GetExitCodeProcess(process, &mut code).unwrap();
        CloseHandle(process).unwrap();
        code == OURS
    }
}

/// Puts a program in a job that kills what is in it when it closes, and that it may leave.
fn outer_job(program: &std::process::Child) -> OwnedHandle {
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags =
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
    unsafe {
        let job = CreateJobObjectW(None, PCWSTR::null()).unwrap();
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        )
        .unwrap();
        AssignProcessToJobObject(job, HANDLE(program.as_raw_handle())).unwrap();
        super::to_owned_handle(job).unwrap()
    }
}

#[test]
fn a_detached_sandbox_keeps_running_when_its_starter_is_gone() {
    for ending in [
        Ending::IsKilled,
        Ending::ConsoleEnds,
        Ending::OuterJobCloses,
    ] {
        assert!(outlives_its_starter(false, ending), "{ending:?}");
    }
}

#[test]
fn any_other_sandbox_ends_with_its_starter() {
    assert!(!outlives_its_starter(true, Ending::IsKilled));
}

#[test]
fn inside() {
    let Ok(actions) = std::env::var(ACTIONS) else {
        return;
    };
    // Dropped at the end, so what an action made is there for as long as this runs.
    let mut kept = Vec::<Box<dyn std::any::Any>>::new();
    for action in actions.lines() {
        let result = match act(action, &mut kept) {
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

fn act(
    action: &str,
    kept: &mut Vec<Box<dyn std::any::Any>>,
) -> std::io::Result<String> {
    let (name, argument) = action.split_once(' ').unwrap_or((action, ""));
    let number = || argument.parse::<u32>().unwrap();
    unsafe {
        match name {
            "read" => _ = std::fs::read(argument)?,
            "write" => std::fs::write(argument, "written")?,
            "write-in" => {
                let file = PathBuf::from(std::env::var_os(argument).unwrap())
                    .join("file.txt");
                std::fs::write(&file, "written")?;
                return Ok(file.display().to_string());
            }
            "hold" | "park" => return Ok("holding".into()),
            "listen" => {
                let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
                let port = listener.local_addr()?.port();
                kept.push(Box::new(listener));
                return Ok(port.to_string());
            }
            "connect" => {
                _ = TcpStream::connect((
                    Ipv4Addr::LOCALHOST,
                    argument.parse().unwrap(),
                ))?;
            }
            "open-pipe" => {
                std::fs::File::open(format!(r"\\.\pipe\{argument}-in"))?;
            }
            "make-pipe" => {
                let runtime = tokio::runtime::Runtime::new()?;
                let _runtime = runtime.enter();
                copal_run::Pipe::listen(argument, "S-1-15-3-1")?;
            }
            "end-console" => {
                GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, 0)
                    .map_err(io_error)?;
                loop {
                    std::thread::park();
                }
            }
            "own-thread" => {
                // A thread made later, which Windows guards with the token's default.
                let (sender, receiver) = std::sync::mpsc::channel();
                std::thread::spawn(move || {
                    sender
                        .send(
                            windows::Win32::System::Threading::GetCurrentThreadId(),
                        )
                        .unwrap();
                    loop {
                        std::thread::park();
                    }
                });
                return Ok(receiver.recv().unwrap().to_string());
            }
            "open-thread" => {
                OpenThread(THREAD_GET_CONTEXT, false, number())
                    .map_err(io_error)?;
            }
            "open-process" => {
                for access in [PROCESS_DUP_HANDLE, PROCESS_VM_READ] {
                    OpenProcess(access, false, number()).map_err(io_error)?;
                }
            }
            "start-child" => {
                let child = Command::new(std::env::current_exe()?)
                    // It never runs. Not every Windows lets a sandbox open `NUL` to keep it quiet.
                    .creation_flags(CREATE_SUSPENDED.0)
                    .spawn()?;
                return Ok(child.id().to_string());
            }
            "use-label" => {
                let (identity, label) = argument.split_once(' ').unwrap();
                start_with_label(identity, label)?;
            }
            "start-sandbox" => {
                let mut arguments = argument.splitn(3, ' ');
                let mut next = || arguments.next().unwrap().to_owned();
                let die_with_parent = next() == "true";
                let identity = next();
                let dir = PathBuf::from(next());
                return Ok(start_sandbox(die_with_parent, identity, dir));
            }
            _ => panic!("unknown action {action}"),
        }
    }
    Ok(OK.into())
}

/// Stands in for the App or a Core.
fn start_sandbox(
    die_with_parent: bool,
    identity: String,
    dir: PathBuf,
) -> String {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let child = runtime
        .block_on(async {
            SandboxEnv::new()
                .await?
                .spawn(SandboxCommand {
                    executable: std::env::current_exe()?,
                    args: ["--exact", INSIDE, "--nocapture"]
                        .map(Into::into)
                        .into(),
                    extra_environment: [(ACTIONS.into(), "park".into())].into(),
                    rules: SandboxRules {
                        environment: ["SystemRoot".into()].into(),
                        ..Default::default()
                    },
                    private_dir: dir.join("private"),
                    label: "server".into(),
                    may_elevate: false,
                    app_container_name: identity.into(),
                    app_container_description: "copal-sandbox test".into(),
                    die_with_parent,
                    stdout: SandboxStdio::Null,
                    stderr: SandboxStdio::Null,
                    ..Default::default()
                })
                .await
        })
        .unwrap();
    child.id().unwrap().to_string()
}

/// Starts a process with this identity and a label, which this one may not have itself.
fn start_with_label(identity: &str, label: &str) -> std::io::Result<()> {
    let identity = Sid::parse(identity).unwrap();
    let label = Sid::parse(label).unwrap();
    let mut capabilities = [SID_AND_ATTRIBUTES {
        Sid: label.as_psid(),
        Attributes: SE_GROUP_ENABLED as u32,
    }];
    let capabilities = SECURITY_CAPABILITIES {
        AppContainerSid: identity.as_psid(),
        Capabilities: capabilities.as_mut_ptr(),
        CapabilityCount: 1,
        Reserved: 0,
    };
    let attributes = [ProcThreadAttribute {
        attribute: PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES as usize,
        value: (&raw const capabilities).cast(),
        size: size_of::<SECURITY_CAPABILITIES>(),
    }];
    let attributes = AttributeList::new(&attributes).unwrap();
    let startup = STARTUPINFOEXW {
        StartupInfo: STARTUPINFOW {
            cb: size_of::<STARTUPINFOEXW>() as u32,
            ..Default::default()
        },
        lpAttributeList: attributes.as_raw(),
    };
    let mut started = PROCESS_INFORMATION::default();
    unsafe {
        CreateProcessW(
            PCWSTR(wide(std::env::current_exe()?).as_ptr()),
            None,
            None,
            None,
            false,
            CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT,
            None,
            None,
            &startup.StartupInfo,
            &mut started,
        )
        .map_err(io_error)?;
        TerminateProcess(started.hProcess, 0).map_err(io_error)
    }
}

/// The Win32 code inside the error, which `std` knows the kind of.
fn io_error(err: windows::core::Error) -> std::io::Error {
    match WIN32_ERROR::from_error(&err) {
        Some(code) => std::io::Error::from_raw_os_error(code.0 as i32),
        None => err.into(),
    }
}
