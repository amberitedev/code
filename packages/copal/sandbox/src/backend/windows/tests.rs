//! Real sandboxes, started from this test program, that say what Windows let them do.

use std::{
    collections::BTreeSet,
    ffi::OsStr,
    io::{BufReader, PipeReader, PipeWriter, Read, Write},
    net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpListener, UdpSocket},
    os::windows::{
        io::{AsRawHandle, OwnedHandle},
        process::CommandExt,
    },
    panic::{AssertUnwindSafe, resume_unwind},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};

use copal_run::{End, Event, Server, Start, State, ping::Ping};
use futures::FutureExt;
use tokio::time::timeout;
use windows::{
    Win32::{
        Foundation::{
            CloseHandle, E_ACCESSDENIED, GENERIC_ALL, HANDLE, WAIT_OBJECT_0,
            WAIT_TIMEOUT, WIN32_ERROR,
        },
        Security::{
            AdjustTokenPrivileges, DACL_SECURITY_INFORMATION,
            Isolation::DeleteAppContainerProfile, LookupPrivilegeValueW,
            PSECURITY_DESCRIPTOR, SE_DEBUG_NAME, SE_PRIVILEGE_REMOVED,
            SECURITY_CAPABILITIES, SID_AND_ATTRIBUTES, SetKernelObjectSecurity,
            TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES,
        },
        Storage::FileSystem::WRITE_DAC,
        System::{
            Console::{
                CTRL_BREAK_EVENT, GenerateConsoleCtrlEvent, GetStdHandle,
                STD_ERROR_HANDLE, STD_OUTPUT_HANDLE,
            },
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW,
                JOB_OBJECT_LIMIT_BREAKAWAY_OK,
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JobObjectExtendedLimitInformation, OpenJobObjectW,
                SetInformationJobObject, TerminateJobObject,
            },
            StationsAndDesktops::{
                CreateDesktopW, CreateWindowStationW, DESKTOP_READOBJECTS,
                GetProcessWindowStation, GetThreadDesktop, OpenDesktopW,
                OpenWindowStationW, SetProcessWindowStation,
            },
            SystemServices::{JOB_OBJECT_TERMINATE, SE_GROUP_ENABLED},
            Threading::{
                CREATE_NO_WINDOW, CREATE_SUSPENDED, CreateProcessW,
                EXTENDED_STARTUPINFO_PRESENT, GetCurrentProcess,
                GetCurrentThreadId, GetExitCodeProcess, INFINITE, OpenProcess,
                OpenProcessToken, OpenThread,
                PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
                PROCESS_ACCESS_RIGHTS, PROCESS_DUP_HANDLE, PROCESS_INFORMATION,
                PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
                PROCESS_TERMINATE, PROCESS_VM_READ, STARTF_USESTDHANDLES,
                STARTUPINFOEXW, STARTUPINFOW, THREAD_GET_CONTEXT,
                TerminateProcess, WaitForSingleObject,
            },
        },
    },
    core::{PCWSTR, PWSTR, w},
};
use winreg::{RegKey, enums::HKEY_CURRENT_USER};

use super::{
    AttributeList, ProcThreadAttribute,
    acl::{AppliedAclLedger, Grant, GrantKind, PermissionType},
    appcontainer,
    desktop::name_of,
    localhost,
    sid::{Sid, wide},
};
use crate::{
    KeptPorts, LocalPrograms, SandboxChild, SandboxCommand, SandboxEnv,
    SandboxRules, SandboxStdio, SavedSandbox,
    api::service::tests::{request_that_says_nothing, service},
    backend::tests::{
        ACTIONS, DENIED, Fixture, INSIDE, LONG, OK, action, local_program,
        next_result, read, write,
    },
    take_tcp, take_udp,
};

/// What Windows knows about a [`Fixture`].
impl Fixture {
    fn sid(&self) -> String {
        appcontainer::create_app_container(
            self.identity.as_ref(),
            "copal-sandbox test".as_ref(),
        )
        .unwrap()
        .to_text()
        .unwrap()
    }

    /// Takes back what its sandboxes were given.
    pub(in crate::backend) fn take_back(&self) {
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
    command.extra_environment = [("SAY".into(), "hello".into())].into();
    // Without a folder for the helper it starts without this.
    command.rules.this_computer = true;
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

/// Java in a sandbox that may reach this computer, with our helper beside it.
struct Asking {
    child: Option<SandboxChild>,
    input: PipeWriter,
    output: BufReader<PipeReader>,
}

impl Asking {
    async fn start(fixture: &Fixture, closed_programs: Vec<PathBuf>) -> Self {
        let java = PathBuf::from(std::env::var_os("JAVA_HOME").unwrap());
        let folder = fixture.folder("Game");
        let program = folder.join("Connect.java");
        std::fs::write(&program, include_str!("tests/Connect.java")).unwrap();
        let mut command = fixture.command("a", &[]);
        command.is_jvm = true;
        command.executable = java.join("bin").join("java.exe");
        command.args = vec![program.clone().into()];
        command.shared_read_only_paths.push(java);
        command.read_write_paths.push(folder);
        command.helper_dir = fixture.dir.path().join("helper");
        command.closed_programs = closed_programs;
        command.extra_environment = [
            ("SAY".into(), "hello".into()),
            ("PROGRAM".into(), program.into()),
        ]
        .into();
        // Games have both.
        command.rules.internet = true;
        command.rules.this_computer = true;
        command.die_with_parent = false;
        let env = SandboxEnv::with_helper(helper_command).await.unwrap();
        let mut child = env.spawn(command).await.unwrap();
        let mut asking = Self {
            input: child.stdin.take().unwrap(),
            output: BufReader::new(child.stdout.take().unwrap()),
            child: Some(child),
        };
        next_result(&mut asking.output);
        asking
    }

    fn ask<const N: usize>(&mut self, addresses: [&str; N]) -> [String; N] {
        writeln!(self.input, "{}", addresses.join(" ")).unwrap();
        addresses.map(|_| next_result(&mut self.output))
    }
}

impl Asking {
    /// A Java that shares its ports and does what `tests/Ports.java` says, called `label`.
    async fn ports(fixture: &Fixture, label: &'static str) -> Self {
        Self::ports_with(fixture, label, []).await
    }

    /// With more Java arguments.
    async fn ports_with<const N: usize>(
        fixture: &Fixture,
        label: &'static str,
        arguments: [&'static str; N],
    ) -> Self {
        let java = PathBuf::from(std::env::var_os("JAVA_HOME").unwrap());
        let folder = fixture.folder(label);
        let program = folder.join("Ports.java");
        std::fs::write(&program, include_str!("tests/Ports.java")).unwrap();
        let mut command = fixture.command(label, &[]);
        command.is_jvm = true;
        command.executable = java.join("bin").join("java.exe");
        command.args = ["-Dsun.net.useExclusiveBind=false"]
            .into_iter()
            .chain(arguments)
            .map(Into::into)
            .chain([program.into()])
            .collect();
        command.shared_read_only_paths.push(java);
        command.read_write_paths.push(folder);
        command.extra_environment = [("NAME".into(), label.into())].into();
        command.rules = SandboxRules::server();
        command.helper_dir = fixture.dir.path().join("helper");
        command.die_with_parent = false;
        let env = SandboxEnv::with_helper(helper_command).await.unwrap();
        let mut child = env.spawn(command).await.unwrap();
        let mut asking = Self {
            input: child.stdin.take().unwrap(),
            output: BufReader::new(child.stdout.take().unwrap()),
            child: Some(child),
        };
        assert_eq!(next_result(&mut asking.output), "ready");
        asking
    }

    fn act(&mut self, line: &str) -> String {
        writeln!(self.input, "{line}").unwrap();
        next_result(&mut self.output)
    }
}

/// Without [`KeptPorts`] a server that is stopped or starts loses its players to another one.
#[cfg_attr(
    windows,
    ignore = "needs a firewall that does not ask about listening at every address"
)]
#[tokio::test(flavor = "multi_thread")]
async fn no_sandbox_takes_a_port_that_is_kept_for_another() {
    let fixture = Fixture::new();
    let mut server = Asking::ports(&fixture, "server").await;
    let mut thief = Asking::ports(&fixture, "thief").await;
    let process = server.child.as_ref().unwrap().id().unwrap();
    let network = network_address();

    for protocol in ["tcp", "udp"] {
        let none = BTreeSet::new();
        let keep = async |port| {
            let port = BTreeSet::from([port]);
            let (tcp, udp) = match protocol {
                "tcp" => (&port, &none),
                _ => (&none, &port),
            };
            KeptPorts::keep(tcp, udp, &none, true).await
        };
        // At 127.0.0.1 we listen ourselves for all of UDP.
        let localhost = (protocol == "tcp").then_some("127.0.0.1");
        for address in
            ["127.0.0.2", "::1", &network].into_iter().chain(localhost)
        {
            for how in ["plain", "reuse"] {
                let port = free_port();
                let listen = format!("open {protocol} 0.0.0.0 {port} plain");
                let steal = format!("open {protocol} {address} {port} {how}");

                let kept = keep(port).await.unwrap();
                let handed = tokio::spawn(kept.look_after(process));
                for _ in 0..TRIES {
                    assert_ne!(
                        thief.act(&steal),
                        OK,
                        "{steal}, while it is kept"
                    );
                }
                assert!(!handed.is_finished(), "{steal}");
                assert_eq!(server.act(&listen), OK, "{steal}");
                timeout(Duration::from_secs(5), handed)
                    .await
                    .unwrap()
                    .unwrap();
                assert_ne!(thief.act(&steal), OK, "{steal}, after the server");
                let who =
                    server.act(&format!("ask {protocol} {address} {port}"));
                assert_eq!(who, "server", "{steal}");
                server.act("close");

                assert_eq!(thief.act(&steal), OK, "{steal}, when it is free");
                let taken = keep(port).await.unwrap_err();
                assert_eq!(taken.0.ip().to_string(), address);
                thief.act("close");
            }
        }

        let port = free_port();
        let everywhere = format!("open {protocol} 0.0.0.0 {port} plain");
        assert_eq!(thief.act(&everywhere), OK);
        let taken = keep(port).await.unwrap_err();
        assert!(taken.0.ip().is_unspecified(), "{everywhere}");
        thief.act("close");
    }

    let port = free_port();
    let ports = BTreeSet::from([port]);
    let kept = KeptPorts::keep(&ports, &ports, &ports, true).await.unwrap();
    let steal = format!("open tcp 127.0.0.2 {port} plain");
    assert_ne!(thief.act(&steal), OK, "{steal}, while it is kept");
    let handed = tokio::spawn(kept.look_after(process));
    server.child.take().unwrap().kill().await.unwrap();
    timeout(Duration::from_secs(5), handed)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(thief.act(&steal), OK, "{steal}, when the server has ended");
    thief.child.take().unwrap().kill().await.unwrap();
}

/// Whatever another one does before and during a start, either the server gets everybody or the start
/// fails.
#[cfg_attr(
    windows,
    ignore = "needs a firewall that does not ask about listening at every address"
)]
#[tokio::test(flavor = "multi_thread")]
async fn a_port_that_changes_hands_is_the_servers_or_refused() {
    let fixture = Fixture::new();
    let mut server = Asking::ports(&fixture, "server").await;
    let mut thief = Asking::ports(&fixture, "thief").await;
    let process = server.child.as_ref().unwrap().id().unwrap();
    for protocol in ["tcp", "udp"] {
        let port = free_port();
        let (none, one) = (BTreeSet::new(), BTreeSet::from([port]));
        let (tcp, udp) = match protocol {
            "tcp" => (&one, &none),
            _ => (&none, &one),
        };
        assert_eq!(thief.act(&format!("switch {protocol} {port}")), OK);
        let mut started = 0;
        for start in 0..30 {
            let Ok(kept) = KeptPorts::keep(tcp, udp, &none, true).await else {
                continue;
            };
            let handed = tokio::spawn(kept.look_after(process));
            // Each time at another moment of the thief's.
            server.act(&format!("start {}", start * 7));
            let listen = format!("open {protocol} 0.0.0.0 {port} plain");
            if server.act(&listen) != OK {
                handed.abort();
                _ = handed.await;
                continue;
            }
            timeout(Duration::from_secs(5), handed)
                .await
                .unwrap()
                .unwrap();
            let network = network_address();
            // At 127.0.0.1 we keep only TCP.
            let localhost = (protocol == "tcp").then_some("127.0.0.1");
            for address in
                ["127.0.0.2", "::1", &network].into_iter().chain(localhost)
            {
                let who =
                    server.act(&format!("ask {protocol} {address} {port}"));
                assert_eq!(
                    who, "server",
                    "{protocol} {address}, start {start}"
                );
            }
            server.act("close");
            started += 1;
        }
        assert!(started > 0, "{protocol}");
        thief.act("close");
    }
    for mut program in [server, thief] {
        program.child.take().unwrap().kill().await.unwrap();
    }
}

/// Some packs start Java like that.
#[cfg_attr(
    windows,
    ignore = "needs a firewall that does not ask about listening at every address"
)]
#[tokio::test(flavor = "multi_thread")]
async fn nobody_takes_ipv6_from_a_server_without_it() {
    let fixture = Fixture::new();
    let only_ipv4 = ["-Djava.net.preferIPv4Stack=true"];
    let mut server = Asking::ports_with(&fixture, "server", only_ipv4).await;
    let mut thief = Asking::ports(&fixture, "thief").await;
    let process = server.child.as_ref().unwrap().id().unwrap();
    let port = free_port();
    let one = BTreeSet::from([port]);
    let kept = KeptPorts::keep(&one, &one, &one, true).await.unwrap();
    let handed = tokio::spawn(kept.look_after(process));
    for protocol in ["tcp", "udp"] {
        let listen = format!("open {protocol} 0.0.0.0 {port} plain");
        assert_eq!(server.act(&listen), OK);
    }
    for protocol in ["tcp", "udp"] {
        for address in ["127.0.0.2", "::1"] {
            let steal = format!("open {protocol} {address} {port} plain");
            for _ in 0..TRIES {
                assert_ne!(thief.act(&steal), OK, "{steal}");
            }
        }
        let who = server.act(&format!("ask {protocol} 127.0.0.2 {port}"));
        assert_eq!(who, "server", "{protocol}");
    }
    // Throwaway: what IPv6 only at every address gets, as a mod with native code could have it.
    {
        let everywhere = (std::net::Ipv6Addr::UNSPECIFIED, port);
        match TcpListener::bind(everywhere) {
            Ok(listener) => {
                listener.set_nonblocking(true).unwrap();
                for to in ["::1", "127.0.0.2"] {
                    let address: std::net::IpAddr = to.parse().unwrap();
                    let reached = std::net::TcpStream::connect_timeout(
                        &(address, port).into(),
                        Duration::from_secs(3),
                    );
                    let came = listener.accept().map(|(_, from)| from);
                    println!(
                        "MEASURED tcp [::] listens; to {to}: {reached:?}, it got {came:?}"
                    );
                }
            }
            Err(error) => println!("MEASURED tcp [::] refused: {error}"),
        }
        match UdpSocket::bind(everywhere) {
            Ok(socket) => {
                socket
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let from = UdpSocket::bind((std::net::Ipv6Addr::LOCALHOST, 0))
                    .unwrap();
                let sent = from.send_to(b"hello", ("::1", port));
                let got = socket.recv_from(&mut [0; 16]);
                println!(
                    "MEASURED udp [::] listens; to ::1: {sent:?}, it got {got:?}"
                );
            }
            Err(error) => println!("MEASURED udp [::] refused: {error}"),
        }
    }
    server.child.take().unwrap().kill().await.unwrap();
    timeout(Duration::from_secs(5), handed)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(thief.act(&format!("open tcp ::1 {port} plain")), OK);
    thief.child.take().unwrap().kill().await.unwrap();
}

/// The helper has them from then on, and this program can end.
#[cfg_attr(
    windows,
    ignore = "needs a firewall that does not ask about listening at every address"
)]
#[tokio::test(flavor = "multi_thread")]
async fn ports_stay_kept_without_us() {
    let fixture = Fixture::new();
    let mut server = Asking::ports(&fixture, "server").await;
    let mut thief = Asking::ports(&fixture, "thief").await;
    let process = server.child.as_ref().unwrap().id().unwrap();
    let port = free_port();
    let (none, one) = (BTreeSet::new(), BTreeSet::from([port]));
    let kept = KeptPorts::keep(&one, &one, &none, true).await.unwrap();
    let folder = fixture.dir.path().join("ports");
    timeout(
        Duration::from_secs(60),
        kept.hand_over(process, helper_command, folder),
    )
    .await
    .unwrap();

    for protocol in ["tcp", "udp"] {
        let steals = ["127.0.0.2", "::1", &network_address()]
            .map(|at| format!("open {protocol} {at} {port} plain"));
        for steal in &steals {
            for _ in 0..TRIES {
                assert_ne!(thief.act(steal), OK, "{steal}");
            }
        }
        let listen = format!("open {protocol} 0.0.0.0 {port} plain");
        assert_eq!(server.act(&listen), OK);
        for steal in &steals {
            assert_ne!(thief.act(steal), OK, "{steal}, after the server");
        }
        let who = server.act(&format!("ask {protocol} 127.0.0.2 {port}"));
        assert_eq!(who, "server", "{protocol}");
    }
    for mut program in [server, thief] {
        program.child.take().unwrap().kill().await.unwrap();
    }
}

/// Enough for us to look more than once in the meantime.
const TRIES: usize = 300;

fn free_port() -> u16 {
    let free = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    free.local_addr().unwrap().port()
}

/// Where other computers reach this one.
fn network_address() -> String {
    let udp = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).unwrap();
    udp.connect("192.0.2.1:9").unwrap();
    udp.local_addr().unwrap().ip().to_string()
}

/// For a server that listens everywhere, and for one that only listens at 127.0.0.2, which leaves
/// 127.0.0.1 open to anybody.
#[cfg_attr(
    windows,
    ignore = "needs a firewall that does not ask about listening at every address"
)]
#[tokio::test(flavor = "multi_thread")]
async fn no_sandbox_takes_127_0_0_1_from_us() {
    let fixture = Fixture::new();
    let mut server = Asking::ports(&fixture, "server").await;
    let mut thief = Asking::ports(&fixture, "thief").await;
    for protocol in ["tcp", "udp"] {
        let take = async |port| {
            let address = (Ipv4Addr::LOCALHOST, port).into();
            match protocol {
                "tcp" => take_tcp(address)
                    .await
                    .map(|it| Box::new(it.unwrap()) as Box<dyn std::any::Any>),
                _ => take_udp(address)
                    .await
                    .map(|it| Box::new(it.unwrap()) as Box<dyn std::any::Any>),
            }
        };
        for address in ["0.0.0.0", "127.0.0.2"] {
            for how in ["plain", "reuse"] {
                let port = free_port();
                let listen = format!("open {protocol} {address} {port} plain");
                let steal = format!("open {protocol} 127.0.0.1 {port} {how}");

                let ours = take(port).await.unwrap();
                assert_ne!(thief.act(&steal), OK, "{steal}, before {address}");
                assert_eq!(server.act(&listen), OK, "{listen}");
                assert_ne!(thief.act(&steal), OK, "{steal}, after {address}");
                let who =
                    server.act(&format!("ask {protocol} 127.0.0.2 {port}"));
                assert_eq!(who, "server", "{listen}");
                server.act("close");
                drop(ours);

                assert_eq!(thief.act(&steal), OK, "{steal}, when it is free");
                assert!(take(port).await.is_err(), "{steal}");
                thief.act("close");

                // Java itself is refused where another one listens at just its address.
                let steal = format!("open {protocol} {address} {port} {how}");
                assert_eq!(thief.act(&steal), OK, "{steal}");
                assert_ne!(server.act(&listen), OK, "{listen}, after {steal}");
                thief.act("close");
            }
        }
    }
    for mut program in [server, thief] {
        program.child.take().unwrap().kill().await.unwrap();
    }
}

#[ignore]
#[tokio::test(flavor = "multi_thread")]
async fn measure_close() {
    let fixture = Fixture::new();
    let java = PathBuf::from(std::env::var_os("JAVA_HOME").unwrap());
    let program = java.join("bin").join("java.exe");
    let folder = fixture.folder("close");
    let source = folder.join("Close.java");
    std::fs::write(&source, include_str!("tests/Close.java")).unwrap();
    for way in [
        "server-channel",
        "udp-channel",
        "server-socket",
        "udp-socket",
    ] {
        for _ in 0..3 {
            let outside = Command::new(&program)
                .arg(&source)
                .args([way, "1000"])
                .current_dir(&folder)
                .output()
                .unwrap();
            let mut command = fixture.command("close", &[]);
            command.is_jvm = true;
            command.executable = program.clone();
            command.args =
                vec![source.clone().into(), way.into(), "1000".into()];
            command.shared_read_only_paths.push(java.clone());
            command.read_write_paths.push(folder.clone());
            command.rules = SandboxRules::server();
            let env = SandboxEnv::with_helper(helper_command).await.unwrap();
            let mut child = env.spawn(command).await.unwrap();
            let mut said = String::new();
            BufReader::new(child.stdout.take().unwrap())
                .read_to_string(&mut said)
                .unwrap();
            let ended = child.wait().await.unwrap();
            let why = said.lines().find(|line| line.contains("EXCEPTION"));
            println!(
                "CLOSE {way} | outside {} | sandbox {ended:?} {} {why:?}",
                outside.status.success(),
                said.contains("result:done")
            );
        }
    }
}

/// Says everything back over UDP.
fn local_udp_program(port: u16) -> SocketAddr {
    let program = UdpSocket::bind((Ipv4Addr::LOCALHOST, port)).unwrap();
    let address = program.local_addr().unwrap();
    std::thread::spawn(move || {
        let mut packet = [0; 100];
        // An error is about somebody who did not wait for the answer.
        loop {
            if let Ok((length, from)) = program.recv_from(&mut packet) {
                _ = program.send_to(&packet[..length], from);
            }
        }
    });
    address
}

/// This test program, in which [`helper`] is what an App does first.
fn helper_command() -> Command {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command.args(["--exact", HELPER_TEST]);
    command
}

const HELPER_TEST: &str = "backend::windows::tests::helper";

/// Async, like the `main` of some programs.
#[tokio::test]
async fn helper() {
    let ours = std::env::args_os()
        .skip_while(|argument| argument != HELPER_TEST)
        .skip(1)
        .collect::<Vec<_>>();
    if !ours.is_empty() {
        assert!(crate::helper::run_with_args(ours).unwrap());
    }
}

/// In the order that they started: what carries connections, and then the keeper.
fn helpers_of(fixture: &Fixture) -> Vec<u32> {
    let folder = fixture.dir.path().join("helper");
    let folder = appcontainer::strip_verbatim_prefix(&folder);
    let mut helpers = super::lock::processes()
        .unwrap()
        .into_iter()
        .filter(|process| {
            localhost::look_at(*process).is_some_and(|process| {
                localhost::program_of(HANDLE(process.as_raw_handle()))
                    .is_ok_and(|program| {
                        Path::new(&program).starts_with(&folder)
                    })
            })
        })
        .collect::<Vec<_>>();
    helpers.sort_by_key(|process| {
        let process = copal_run::Process::running(*process).unwrap().unwrap();
        let text = process.to_text();
        text.split_once(' ').unwrap().1.parse::<u64>().unwrap()
    });
    helpers
}

fn open_to_end(process: u32) -> OwnedHandle {
    let access = PROCESS_TERMINATE | PROCESS_SYNCHRONIZE;
    let process = unsafe { OpenProcess(access, false, process) }.unwrap();
    super::to_owned_handle(process).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn java_reaches_this_computer_for_as_long_as_the_sandbox_runs() {
    let fixture = Fixture::new();
    let mut java = Asking::start(&fixture, Vec::new()).await;
    let program = local_program("program").await;
    let udp = local_udp_program(0);
    let nobody = {
        let free = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        free.local_addr().unwrap()
    };
    let asked = [
        &program.to_string(),
        &format!("localhost:{}", program.port()),
        &format!("nio/{program}"),
        &format!("again/{program}"),
        &format!("udp/{udp}"),
        &format!("udp/{nobody}"),
        "udp/itself",
        &nobody.to_string(),
        &format!("nio/{nobody}"),
        "itself",
    ];
    let heard = format!("program{}", " heard hello".repeat(LONG));
    let expected = [
        heard.as_str(),
        &heard,
        "connected",
        &heard,
        "hello hello hello",
        "PortUnreachableException",
        "hello hello hello",
        "ConnectException",
        "ConnectException",
        "itself!",
    ];
    let check = |java: &mut Asking| {
        for ((asked, heard), expected) in
            asked.iter().zip(java.ask(asked)).zip(expected)
        {
            assert!(heard == expected, "{asked} gives {heard:.60}");
        }
    };
    check(&mut java);

    // Everything that this program does for it.
    java.child = None;
    check(&mut java);

    // Java asked before it was there.
    let late = format!("udp/{}", local_udp_program(nobody.port()));
    assert_eq!(java.ask([late.as_str()]), ["hello hello hello"]);

    let helpers = helpers_of(&fixture);
    let [helper, _keeper] = helpers[..] else {
        panic!("one helper and a keeper, not {helpers:?}")
    };
    let process = open_to_end(helper);
    unsafe { TerminateProcess(HANDLE(process.as_raw_handle()), 1) }.unwrap();
    wait_for_the_end_of(&process);
    assert_eq!(
        java.ask([&program.to_string(), "itself"]),
        ["ConnectException", "itself!"]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn java_never_reaches_a_closed_program() {
    let fixture = Fixture::new();
    let ourselves = std::env::current_exe().unwrap();
    let mut java = Asking::start(&fixture, vec![ourselves]).await;
    // Only now, like a launcher that starts again during a game.
    for _ in 0..2 {
        let address = local_program("launcher").await.to_string();
        let program = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let udp = format!("udp/{}", program.local_addr().unwrap());
        assert_eq!(
            java.ask([&address, &udp]),
            ["ConnectException", "SocketTimeoutException"]
        );
        program.set_nonblocking(true).unwrap();
        let heard = program.recv_from(&mut [0; 100]).unwrap_err();
        assert_eq!(heard.kind(), std::io::ErrorKind::WouldBlock);
        java.child = None;
    }
    assert_eq!(java.ask(["itself"]), ["itself!"]);

    let [helper, _keeper] = helpers_of(&fixture)[..] else {
        panic!("one helper and a keeper")
    };
    let helper = open_to_end(helper);
    drop(java);
    wait_for_the_end_of(&helper);
}

#[test]
fn the_agent_opens_links_for_a_game_with_its_own_class_loader() {
    let dir = tempfile::tempdir().unwrap();
    let agent = crate::minecraft::create_sandbox_agent(dir.path()).unwrap();
    let folder = dir.path().join("net/minecraft/client/gui");
    std::fs::create_dir_all(&folder).unwrap();
    let program = folder.join("GuiScreen.java");
    std::fs::write(&program, include_str!("tests/GuiScreen.java")).unwrap();
    let java = PathBuf::from(std::env::var_os("JAVA_HOME").unwrap());
    let output = Command::new(java.join("bin").join("java.exe"))
        .arg(format!("-javaagent:{}", agent.display()))
        .arg("-Dmodrinth.sandboxagent.transform.openuri=true")
        .arg(program)
        .output()
        .unwrap();
    let [said, errors] = [&output.stdout, &output.stderr]
        .map(|output| String::from_utf8_lossy(output));
    assert_eq!(said.trim(), "taken", "{errors}");
}

#[tokio::test(flavor = "multi_thread")]
async fn java_reaches_only_the_service_of_the_next_run() {
    let fixture = Fixture::new();
    let java = PathBuf::from(std::env::var_os("JAVA_HOME").unwrap());
    let folder = fixture.folder("Game");
    let program = folder.join("Connect.java");
    std::fs::write(&program, include_str!("tests/Connect.java")).unwrap();
    let api = service().start(uuid::Uuid::nil()).unwrap();
    let known = api.save().unwrap();
    let mut local_programs = LocalPrograms::default();
    let addresses = [api.get_address(), local_program("other").await]
        .map(|program| local_programs.allow(program).to_string());
    let mut command = fixture.command("a", &[]);
    command.is_jvm = true;
    command.executable = java.join("bin").join("java.exe");
    command.args = addresses.map(Into::into).into();
    command.args.insert(0, program.into());
    command.shared_read_only_paths.push(java);
    command.read_write_paths.push(folder);
    command.local_programs = local_programs;
    command.extra_environment =
        [("SAY".into(), request_that_says_nothing(&known).into())].into();
    command.die_with_parent = false;
    let env = SandboxEnv::new().await.unwrap();
    let mut child = env.spawn(command).await.unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    _ = next_result(&mut output);
    let mut ask = || {
        input.write_all(b"\n").unwrap();
        [(); 2].map(|()| next_result(&mut output))
    };
    let [from_api, from_other] = ask();
    assert!(from_api.starts_with("HTTP/1.1 400"), "{from_api}");
    assert!(from_other.starts_with("other"), "{from_other}");

    let mut saved = child.saved().unwrap().clone();
    saved.api = Some(known);
    let saved = serde_json::to_string(&saved).unwrap();
    drop((child, api));
    let saved: SavedSandbox = serde_json::from_str(&saved).unwrap();
    let resumed = saved.resume(service()).unwrap();
    let [from_api, from_other] = ask();
    assert!(from_api.starts_with("HTTP/1.1 400"), "{from_api}");
    assert!(!from_other.starts_with("other"), "{from_other}");

    let process = saved.windows.open().unwrap().unwrap();
    drop(input);
    wait_for_the_end_of(&process);
    drop(resumed);
    saved.resume(service()).unwrap_err();
}

/// Started by a service, as on an installed Core. What we give a server is all it needs, and nothing of
/// it reaches us over 127.0.0.1. Each folder in `COPAL_RUN_SERVERS` is a server, as copal-run's
/// `tests/get.sh` makes them.
#[cfg_attr(windows, ignore = "needs Minecraft servers")]
#[tokio::test(flavor = "multi_thread")]
async fn a_service_runs_a_minecraft_server_in_one() {
    if !is_a_service(
        "backend::windows::tests::a_service_runs_a_minecraft_server_in_one",
    ) {
        return;
    }
    let servers = std::env::var_os("COPAL_RUN_SERVERS")
        .expect("COPAL_RUN_SERVERS is set");
    let mut tried = 0;
    for folder in std::fs::read_dir(servers).unwrap() {
        let folder = folder.unwrap().path();
        println!("{}", folder.display());
        minecraft_server(&folder).await;
        tried += 1;
    }
    assert_ne!(tried, 0);
}

async fn minecraft_server(folder: &Path) {
    let fixture = Fixture::new();
    let run_folder = fixture.dir.path().join("run");
    // Not 127.0.0.1, which a relay needs with this same port.
    let here = Ipv4Addr::new(127, 0, 0, 2);
    let free = TcpListener::bind((here, 0)).unwrap();
    let port = free.local_addr().unwrap().port();
    drop(free);
    std::fs::write(folder.join("eula.txt"), "eula=true\n").unwrap();
    std::fs::write(
        folder.join("server.properties"),
        format!(
            "server-ip={here}\nserver-port={port}\nonline-mode=false\n\
             level-type=flat\nview-distance=3\n"
        ),
    )
    .unwrap();
    let launch = std::fs::read_to_string(folder.join("launch.txt")).unwrap();
    let mut launch = launch.lines();
    let java = PathBuf::from(launch.next().unwrap()).with_extension("exe");

    let mut command = fixture.command("server", &[]);
    command.rules = SandboxRules::server();
    command.extra_environment.clear();
    command.is_jvm = true;
    command.die_with_parent = false;
    command.shared_read_only_paths =
        vec![java.parent().unwrap().parent().unwrap().to_owned()];
    command.stdin = SandboxStdio::Null;
    let start = Start::new(&java, folder, &run_folder)
        .args(launch)
        .sandbox(command.sid().unwrap());
    let env = SandboxEnv::without_desktop(None).await.unwrap();
    let runtime = tokio::runtime::Handle::current();
    let (give, child) = std::sync::mpsc::channel();
    let server = start
        .start_with(move |launch| {
            command.executable = launch.java;
            command.args = launch.args.into_iter().map(Into::into).collect();
            command.read_only_paths.push(launch.agent_folder);
            command.read_write_paths =
                vec![launch.folder.clone(), launch.java_folder];
            command.working_directory = Some(launch.folder);
            command.stdout = SandboxStdio::File(launch.output.try_clone()?);
            command.stderr = SandboxStdio::File(launch.output);
            let child = runtime
                .block_on(env.spawn(command))
                .map_err(|err| std::io::Error::other(format!("{err:#}")))?;
            let process = child.id().unwrap();
            give.send(child).unwrap();
            Ok(process)
        })
        .await
        .unwrap();
    let mut child = child.recv().unwrap();

    let plays = plays_and_stops(&server, SocketAddrV4::new(here, port));
    let plays = timeout(Duration::from_mins(5), plays);
    let played = AssertUnwindSafe(plays).catch_unwind().await;
    if !matches!(played, Ok(Ok(()))) {
        child.kill().await.unwrap();
        let said = std::fs::read(server.output()).unwrap_or_default();
        println!("{}", String::from_utf8_lossy(&said));
    }
    played.unwrap_or_else(|panic| resume_unwind(panic)).unwrap();
    child.wait().await.unwrap();
    let end = Server::ended(&run_folder).await.unwrap();
    assert_eq!(end, Some(End::Stopped));
    assert!(folder.join("world").join("level.dat").exists());
}

async fn plays_and_stops(server: &Server, minecraft: SocketAddrV4) {
    // Until Java has loaded, which it does not announce.
    let mut again = tokio::time::interval(Duration::from_millis(200));
    let mut events = loop {
        again.tick().await;
        match server.events().await {
            Ok(events) => break events,
            Err(err) => assert!(server.is_running().unwrap(), "{err}"),
        }
    };
    if server.state().await.unwrap() != State::Ready {
        while let Some(event) = events.next().await
            && event != Event::State(State::Ready)
        {}
    }
    let players = server.run("list").await.unwrap();
    assert!(players.contains("There are 0"), "{players}");

    // A player of this computer, who cannot reach a sandbox by themselves.
    let public = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0));
    let public = public.await.unwrap();
    let ping = Ping::new("127.0.0.1", public.local_addr().unwrap().port());
    let bring_in = async {
        let (player, real) = public.accept().await.unwrap();
        server.bring_in(player, real.ip(), minecraft, b"key").await
    };
    let (status, _) = tokio::join!(ping.send(), bring_in);
    assert!(status.unwrap().version.is_some());
    server.stop().await.unwrap();
}

fn wait_for_the_end_of(process: &OwnedHandle) {
    let process = HANDLE(process.as_raw_handle());
    let ended = unsafe { WaitForSingleObject(process, INFINITE) };
    assert_eq!(ended, WAIT_OBJECT_0);
}

#[tokio::test]
async fn a_clean_up_ends_what_the_sandbox_started() {
    let fixture = Fixture::new();
    let mut command =
        fixture.command("a", &["start-child".into(), "hold".into()]);
    command.die_with_parent = false;
    let mut sandbox = fixture.start(command).await;
    let started = sandbox.next().parse().unwrap();
    let started =
        unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, started) }.unwrap();
    let started = super::to_owned_handle(started).unwrap();
    assert_eq!(sandbox.next(), "holding");
    let mut again = fixture.start(fixture.command("a", &["hold".into()])).await;
    assert_eq!(again.next(), "holding");

    let saved = sandbox.child.saved().unwrap().clone();
    let first = saved.windows.open().unwrap().unwrap();
    saved.clean_up().unwrap_err();
    assert!(sandbox.child.try_wait().unwrap().is_none());
    // Closes its input, which ends the first process and not the one it started.
    drop(sandbox);
    wait_for_the_end_of(&first);
    let still_runs =
        unsafe { WaitForSingleObject(HANDLE(started.as_raw_handle()), 0) };
    assert_eq!(still_runs, WAIT_TIMEOUT);
    saved.clean_up().unwrap();
    let has_ended =
        unsafe { WaitForSingleObject(HANDLE(started.as_raw_handle()), 0) };
    assert_eq!(has_ended, WAIT_OBJECT_0);
    assert!(again.child.try_wait().unwrap().is_none());
    again.finish().await;
}

/// It refuses before it changes anything, so this needs no administrator.
#[test]
fn an_administrator_only_lets_one_sandbox_read_files() {
    const ONE: &str = "S-1-15-2-1-2-3-4-5-6-7";
    const OTHER: &str = "S-1-15-2-7-6-5-4-3-2-1";
    const ALL: &str = "S-1-15-2-1";
    use GrantKind::{File, RegistryKey};
    use PermissionType::{Read, Traverse, Write};
    for (identity, sid, kind, permission, expected) in [
        (ALL, ALL, File, Read, "is not a sandbox"),
        (ONE, OTHER, File, Read, "can't be asked for"),
        (ONE, ONE, RegistryKey, Read, "can't be asked for"),
        (ONE, ONE, File, Write, "can't be asked for"),
        (ONE, ONE, File, Traverse, "can't be asked for"),
    ] {
        let grant = Grant {
            sid: sid.into(),
            kind,
            path: r"C:\nothing-here".into(),
            permission,
        };
        let changes =
            serde_json::json!({ "identity": identity, "apply": [grant] });
        let refused = appcontainer::run_helper([changes.to_string().into()]);
        let refused = refused.unwrap_err().to_string();
        assert!(refused.contains(expected), "{refused}");
    }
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
    let add = action("add-pipe", &name);
    for (label, expected) in [("b", DENIED), ("a", OK)] {
        let command =
            fixture.command(label, &[open.clone(), make.clone(), add.clone()]);
        let mut sandbox = fixture.start(command).await;
        assert_eq!(sandbox.next(), expected, "{label}");
        assert_eq!(sandbox.next(), DENIED, "{label} makes one");
        // Windows counts it as writing, so who may open it can, and only fools itself with it.
        assert_eq!(sandbox.next(), expected, "{label} makes one by that name");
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

/// Not even in a folder that is its own.
#[tokio::test]
async fn a_sandbox_cannot_read_what_is_saved_of_it() {
    let fixture = Fixture::new();
    let folder = fixture.folder("a");
    let file = folder.join("saved.json");
    let mut command = fixture.command(
        "a",
        &["hold".into(), action("read", file.display()), read(&folder)],
    );
    command.die_with_parent = false;
    command.read_write_paths.push(folder);
    let mut sandbox = fixture.start(command).await;
    assert_eq!(sandbox.next(), "holding");
    let saved = sandbox.child.saved().unwrap();
    std::fs::write(&file, "of an earlier one").unwrap();
    saved.save(&file).unwrap();
    assert!(SavedSandbox::load(&file).unwrap().is_some());

    drop(sandbox.stdin.take());
    assert_eq!(sandbox.next(), DENIED);
    assert_eq!(sandbox.next(), OK);
    sandbox.finish().await;
}

#[tokio::test]
async fn a_service_gives_each_one_a_desktop_of_its_own() {
    if !is_a_service(
        "backend::windows::tests::a_service_gives_each_one_a_desktop_of_its_own",
    ) {
        return;
    }
    let fixture = Fixture::new();
    let actions = ["desktop", "change-station", "change-desktop", "hold"];
    let mut first = fixture
        .start(fixture.command("a", &actions.map(Into::into)))
        .await;
    let desktop = first.next();
    assert_eq!(first.next(), DENIED, "the station's permissions");
    assert_eq!(first.next(), DENIED, "its own desktop's permissions");
    assert_eq!(first.next(), "holding");
    // The same label shows that this works when it is allowed.
    for (label, expected) in [("b", DENIED), ("a", OK)] {
        let command =
            fixture.command(label, &[action("open-desktop", &desktop)]);
        let mut sandbox = fixture.start(command).await;
        assert_eq!(sandbox.next(), expected, "{label}");
        sandbox.finish().await;
    }
    first.finish().await;

    let java = PathBuf::from(std::env::var_os("JAVA_HOME").unwrap());
    let folder = fixture.folder("Game");
    let program = folder.join("Window.java");
    std::fs::write(&program, include_str!("tests/Window.java")).unwrap();
    let mut command = fixture.command("a", &[]);
    command.is_jvm = true;
    command.executable = java.join("bin").join("java.exe");
    command.args = vec![program.into()];
    command.shared_read_only_paths.push(java);
    command.read_write_paths.push(folder);
    let mut sandbox = fixture.start(command).await;
    assert_eq!(sandbox.next(), "true", "a window of Java");
    sandbox.finish().await;
}

/// Runs the test with this name again as a service has it: on a hidden desktop. `true` in there, and
/// everywhere else `false` once that one has passed.
fn is_a_service(test: &str) -> bool {
    const STAGE: &str = "COPAL_SANDBOX_TEST_STAGE";
    let program = std::env::current_exe().unwrap();
    let args = ["--exact", test, "--nocapture", "--include-ignored"];
    match std::env::var(STAGE).as_deref() {
        Ok("desktop") => {
            // For the next one, which starts with what this one has
            unsafe { std::env::set_var(STAGE, "service") };
            let command =
                format!("\"{}\" {}", program.display(), args.join(" "));
            std::process::exit(run_on_a_hidden_desktop(&command));
        }
        Ok(_) => true,
        Err(_) => {
            // So that no other test changes the same folders
            let _turn = Fixture::new();
            let done = Command::new(program)
                .args(args)
                .env(STAGE, "desktop")
                .output()
                .unwrap();
            let [said, errors] = [done.stdout, done.stderr]
                .map(|said| String::from_utf8_lossy(&said).into_owned());
            println!("{said}{errors}");
            assert!(done.status.success(), "{}", done.status);
            assert!(said.contains("1 passed"), "it did not run");
            false
        }
    }
}

/// Waits for its end, and tells how it ended. Moves this whole program to that desktop.
fn run_on_a_hidden_desktop(command: &str) -> i32 {
    const ALL: u32 = GENERIC_ALL.0;
    unsafe {
        let station =
            CreateWindowStationW(PCWSTR::null(), 0, ALL, None).unwrap();
        SetProcessWindowStation(station).unwrap();
        CreateDesktopW(
            w!("Default"),
            PCWSTR::null(),
            None,
            Default::default(),
            ALL,
            None,
        )
        .unwrap();
        let name = name_of(HANDLE(station.0)).unwrap();
        let mut desktop = wide(format!(r"{name}\Default"));
        let startup = STARTUPINFOW {
            cb: size_of::<STARTUPINFOW>() as u32,
            lpDesktop: PWSTR(desktop.as_mut_ptr()),
            dwFlags: STARTF_USESTDHANDLES,
            hStdOutput: GetStdHandle(STD_OUTPUT_HANDLE).unwrap(),
            hStdError: GetStdHandle(STD_ERROR_HANDLE).unwrap(),
            ..Default::default()
        };
        let mut process = PROCESS_INFORMATION::default();
        CreateProcessW(
            PCWSTR::null(),
            Some(PWSTR(wide(command).as_mut_ptr())),
            None,
            None,
            true,
            CREATE_NO_WINDOW,
            None,
            PCWSTR::null(),
            &startup,
            &mut process,
        )
        .unwrap();
        WaitForSingleObject(process.hProcess, INFINITE);
        let mut code = 0;
        GetExitCodeProcess(process.hProcess, &mut code).unwrap();
        code as i32
    }
}

#[tokio::test]
async fn a_sandbox_gets_no_more_memory_than_its_limit() {
    const MIB: u64 = 1024 * 1024;
    let fixture = Fixture::new();
    let mut command = fixture.command(
        "a",
        &[action("allocate", 64 * MIB), action("allocate", 512 * MIB)],
    );
    command.memory_limit = Some(256 * MIB);
    let mut sandbox = fixture.start(command).await;
    assert_eq!(sandbox.next(), OK);
    let refused = sandbox.next();
    assert!(refused.contains("out of memory"), "{refused}");
    sandbox.finish().await;
}

/// The one process that runs from our folder when the sandbox doesn't reach this computer.
fn keeper_of(fixture: &Fixture) -> u32 {
    let [keeper] = helpers_of(fixture)[..] else {
        panic!("one keeper")
    };
    keeper
}

/// As a hostile mod does. It starts when `input` says so.
async fn start_closing(
    fixture: &Fixture,
    actions: [&str; 3],
) -> crate::backend::tests::Running {
    // An administrator with this can open everything, and GitHub's machines are one.
    give_up_debugging();
    let mut command =
        fixture.command("a", &actions.map(|action| action.to_owned()));
    command.die_with_parent = false;
    command.helper_dir = fixture.dir.path().join("helper");
    let env = SandboxEnv::with_helper(helper_command).await.unwrap();
    fixture.start_in(env, command).await
}

#[tokio::test]
async fn a_sandbox_that_closed_itself_can_be_ended() {
    let fixture = Fixture::new();
    let mut sandbox =
        start_closing(&fixture, ["hold", "close-itself", "hold"]).await;
    assert_eq!(sandbox.next(), "holding");
    let id = sandbox.child.id().unwrap();
    let saved = sandbox.child.saved().unwrap().clone();
    let process = saved.windows.open().unwrap().unwrap();
    let mut input = sandbox.stdin.take().unwrap();
    input.write_all(b"\n").unwrap();
    assert_eq!(sandbox.next(), OK);
    assert_eq!(sandbox.next(), "holding");
    for access in [PROCESS_TERMINATE, PROCESS_ACCESS_RIGHTS(WRITE_DAC.0)] {
        let opened = unsafe { OpenProcess(access, false, id) };
        assert_eq!(opened.unwrap_err().code(), E_ACCESSDENIED, "{access:?}");
    }

    // Everything that the launcher has of it.
    drop(sandbox);
    let keeper = keeper_of(&fixture);
    let actions = [
        action("end-job", saved.windows.job_name()),
        action("open-process", keeper),
        action("end-process", keeper),
        "hold".into(),
    ];
    // Not even its own.
    let own = fixture.command("a", &actions[..3]);
    let mut own = fixture.start(own).await;
    let mut other = fixture.start(fixture.command("b", &actions)).await;
    for action in &actions[..3] {
        assert_eq!(own.next(), DENIED, "{action}");
        assert_eq!(other.next(), DENIED, "{action}");
    }
    own.finish().await;
    assert_eq!(other.next(), "holding");
    saved.clean_up().unwrap_err();
    assert!(still_runs(&process), "nobody asked to end it");

    let keeper = open_to_end(keeper);
    let saved = serde_json::to_string(&saved).unwrap();
    let saved: SavedSandbox = serde_json::from_str(&saved).unwrap();
    assert!(saved.kill().unwrap());
    wait_for_the_end_of(&process);
    wait_for_the_end_of(&keeper);
    assert!(!saved.kill().unwrap(), "its job is gone");
    saved.clean_up().unwrap();
    assert!(other.child.try_wait().unwrap().is_none());
    other.finish().await;
    drop(input);
}

#[tokio::test]
async fn a_clean_up_ends_what_closed_itself() {
    let fixture = Fixture::new();
    let mut sandbox =
        start_closing(&fixture, ["start-closed-child", "hold", "hold"]).await;
    let started = sandbox.next().parse().unwrap();
    assert_eq!(sandbox.next(), "holding");
    let opened = unsafe { OpenProcess(PROCESS_TERMINATE, false, started) };
    assert_eq!(opened.unwrap_err().code(), E_ACCESSDENIED);
    let started = copal_run::Process::running(started).unwrap().unwrap();
    let saved = sandbox.child.saved().unwrap().clone();
    let first = saved.windows.open().unwrap().unwrap();
    let keeper = open_to_end(keeper_of(&fixture));

    drop(sandbox);
    wait_for_the_end_of(&first);
    assert!(started.is_running().unwrap());
    assert!(
        still_runs(&keeper),
        "it has the only way to end the other one"
    );
    saved.clean_up().unwrap();
    // It waits until the job is empty.
    wait_for_the_end_of(&keeper);
    assert!(!started.is_running().unwrap());
}

#[tokio::test]
async fn a_sandbox_that_could_not_be_ended_later_does_not_start() {
    let fixture = Fixture::new();
    let mut command = fixture.command("a", &["hold".into()]);
    command.die_with_parent = false;
    command.helper_dir = fixture.dir.path().join("helper");
    // It knows nothing of our arguments.
    let other_program = || Command::new(std::env::current_exe().unwrap());
    let env = SandboxEnv::with_helper(other_program).await.unwrap();
    let failed = env.spawn(command).await.unwrap_err();
    assert!(format!("{failed:#}").contains("had the job"), "{failed:#}");
}

/// One of them would otherwise keep every later sandbox from starting.
#[test]
fn a_helper_that_never_gets_ready_is_ended() {
    // It waits for a line.
    let stuck = Command::new("cmd")
        .args(["/C", "set /p line="])
        .creation_flags(CREATE_NO_WINDOW.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let process = open_to_end(stuck.id());
    assert!(
        super::keeper::once_ready(stuck, Duration::from_millis(100)).is_err()
    );
    wait_for_the_end_of(&process);
}

#[tokio::test]
async fn a_damaged_helper_is_made_again() {
    let fixture = Fixture::new();
    let helper_dir = fixture.dir.path().join("helper");
    for is_damaged in [false, true] {
        if is_damaged {
            let mut copies = std::fs::read_dir(&helper_dir).unwrap();
            let copy = copies.next().unwrap().unwrap().path();
            // Windows can still hold on to what just ran, but lets it have another name.
            std::fs::rename(&copy, copy.with_extension("old.exe")).unwrap();
            std::fs::write(&copy, [0; 64]).unwrap();
        }
        let mut command = fixture.command("a", &["hold".into()]);
        command.die_with_parent = false;
        command.helper_dir = helper_dir.clone();
        let env = SandboxEnv::with_helper(helper_command).await.unwrap();
        let mut sandbox = fixture.start_in(env, command).await;
        assert_eq!(sandbox.next(), "holding");
        let keeper = open_to_end(keeper_of(&fixture));
        sandbox.finish().await;
        wait_for_the_end_of(&keeper);
    }
}

fn still_runs(process: &OwnedHandle) -> bool {
    let process = HANDLE(process.as_raw_handle());
    (unsafe { WaitForSingleObject(process, 0) }) == WAIT_TIMEOUT
}

/// From here on this program can open only what its person may. Who has no such right keeps none.
fn give_up_debugging() {
    let mut token = HANDLE::default();
    let mut change = TOKEN_PRIVILEGES {
        PrivilegeCount: 1,
        ..Default::default()
    };
    change.Privileges[0].Attributes = SE_PRIVILEGE_REMOVED;
    unsafe {
        LookupPrivilegeValueW(
            None,
            SE_DEBUG_NAME,
            &mut change.Privileges[0].Luid,
        )
        .unwrap();
        OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_ADJUST_PRIVILEGES,
            &mut token,
        )
        .unwrap();
        AdjustTokenPrivileges(token, false, Some(&change), 0, None, None)
            .unwrap();
        CloseHandle(token).unwrap();
    }
}

/// Lets nobody open a process anymore, nor change that, not even who it runs as.
fn close(process: HANDLE) -> std::io::Result<()> {
    let nobody =
        super::lock::Descriptor::new("D:P(D;;GA;;;WD)(D;;GA;;;OW)".into())
            .unwrap();
    let nobody = PSECURITY_DESCRIPTOR(nobody.attributes().lpSecurityDescriptor);
    unsafe {
        SetKernelObjectSecurity(process, DACL_SECURITY_INFORMATION, nobody)
    }
    .map_err(io_error)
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
    let keeper = (!die_with_parent).then(|| open_to_end(keeper_of(&fixture)));
    unsafe {
        if !die_with_parent {
            // As the next launcher does it.
            let saved = SavedSandbox::load(&saved_in(fixture.dir.path()));
            let name = saved.unwrap().unwrap().windows.job_name();
            let name = wide(name);
            let job = OpenJobObjectW(
                JOB_OBJECT_TERMINATE,
                false,
                PCWSTR(name.as_ptr()),
            );
            if job.is_err() {
                _ = TerminateProcess(process, 1);
            }
            let job = super::to_owned_handle(job.expect("nobody kept its job"))
                .unwrap();
            TerminateJobObject(HANDLE(job.as_raw_handle()), OURS).unwrap();
        }
        // Returns once Windows has ended it.
        assert_eq!(WaitForSingleObject(process, INFINITE), WAIT_OBJECT_0);
        let mut code = 0;
        GetExitCodeProcess(process, &mut code).unwrap();
        CloseHandle(process).unwrap();
        if let Some(keeper) = keeper {
            wait_for_the_end_of(&keeper);
        }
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

/// What only a sandbox on Windows is asked to do.
pub(in crate::backend) fn act(action: &str) -> std::io::Result<String> {
    let (name, argument) = action.split_once(' ').unwrap_or((action, ""));
    let number = || argument.parse::<u32>().unwrap();
    unsafe {
        match name {
            "read-registry" => {
                RegKey::predef(HKEY_CURRENT_USER)
                    .open_subkey(argument)?
                    .get_value::<String, _>("value")?;
            }
            "write-in" => {
                let file = PathBuf::from(std::env::var_os(argument).unwrap())
                    .join("file.txt");
                std::fs::write(&file, "written")?;
                return Ok(file.display().to_string());
            }
            "listen" => {
                let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
                let port = listener.local_addr()?.port();
                // It listens for as long as the sandbox runs.
                std::mem::forget(listener);
                return Ok(port.to_string());
            }
            "open-pipe" => {
                std::fs::File::open(format!(r"\\.\pipe\{argument}-in"))?;
            }
            "make-pipe" | "add-pipe" => {
                let runtime = tokio::runtime::Runtime::new()?;
                let _runtime = runtime.enter();
                let listen = if name == "make-pipe" {
                    copal_run::Pipe::listen
                } else {
                    copal_run::Pipe::listen_again
                };
                listen(argument, "S-1-15-3-1")?;
            }
            "desktop" => {
                let desktop =
                    GetThreadDesktop(GetCurrentThreadId()).map_err(io_error)?;
                return Ok(name_of(HANDLE(desktop.0)).unwrap());
            }
            "open-desktop" => {
                OpenDesktopW(
                    PCWSTR(wide(argument).as_ptr()),
                    Default::default(),
                    false,
                    DESKTOP_READOBJECTS.0,
                )
                .map_err(io_error)?;
            }
            "change-desktop" => {
                let desktop =
                    GetThreadDesktop(GetCurrentThreadId()).map_err(io_error)?;
                let name = name_of(HANDLE(desktop.0)).unwrap();
                OpenDesktopW(
                    PCWSTR(wide(name).as_ptr()),
                    Default::default(),
                    false,
                    WRITE_DAC.0,
                )
                .map_err(io_error)?;
            }
            "change-station" => {
                let station = GetProcessWindowStation().map_err(io_error)?;
                let name = name_of(HANDLE(station.0)).unwrap();
                OpenWindowStationW(
                    PCWSTR(wide(name).as_ptr()),
                    false,
                    WRITE_DAC.0,
                )
                .map_err(io_error)?;
            }
            "allocate" => {
                let size = argument.parse().unwrap();
                Vec::<u8>::new()
                    .try_reserve_exact(size)
                    .map_err(|_| std::io::ErrorKind::OutOfMemory)?;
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
                    sender.send(GetCurrentThreadId()).unwrap();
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
            "close-itself" => close(GetCurrentProcess())?,
            "end-job" => {
                let job = OpenJobObjectW(
                    JOB_OBJECT_TERMINATE,
                    false,
                    PCWSTR(wide(argument).as_ptr()),
                )
                .map_err(io_error)?;
                TerminateJobObject(job, 1).map_err(io_error)?;
            }
            "end-process" => {
                OpenProcess(PROCESS_TERMINATE, false, number())
                    .map_err(io_error)?;
            }
            "start-closed-child" => {
                let child = Command::new(std::env::current_exe()?)
                    .creation_flags(CREATE_SUSPENDED.0)
                    .spawn()?;
                close(HANDLE(child.as_raw_handle()))?;
                return Ok(child.id().to_string());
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

/// Where [`start_sandbox`] saves it.
fn saved_in(dir: &Path) -> PathBuf {
    dir.join("saved.json")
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
            SandboxEnv::with_helper(helper_command)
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
                    helper_dir: dir.join("helper"),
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
    if let Some(saved) = child.saved() {
        saved.save(&saved_in(&dir)).unwrap();
    }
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
