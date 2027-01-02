use std::{
    collections::BTreeSet,
    ffi::{CStr, CString, OsString},
    fmt::Write as _,
    os::unix::ffi::{OsStrExt, OsStringExt},
    path::{Path, PathBuf},
    sync::Arc,
};

use anyhow::{Context, Result};
use async_trait::async_trait;
use derive_more::Debug;

use crate::{
    ExposedPath, SandboxCommand, SandboxExitStatus, SandboxRules, SavedSandbox,
    backend::{
        Backend, Helpers, SandboxChild, SandboxChildOp, SandboxEnv,
        SandboxHandleOp,
        pathset::ReadWritePathSet,
        relay,
        unix::{self, UnixChild},
    },
    local_programs::LocalProgram,
    path_access::{PathPermission, PathRules},
    util::{RawStringVec, resolve_path},
};

use super::SandboxHandle;

#[derive(Debug)]
pub struct Macos;

#[async_trait]
impl Backend for Macos {
    async fn init(
        _make_helper: crate::helper::MakeHelper,
    ) -> Result<Box<dyn SandboxEnv>> {
        let dev_null =
            super::unix::open_dev_null().context("opening /dev/null")?;
        Ok(Box::new(MacosEnv { dev_null }))
    }
}

#[derive(Debug, Clone)]
#[debug("MacosEnv")]
pub struct MacosEnv {
    dev_null: libc::c_int,
}

#[async_trait]
impl SandboxEnv for MacosEnv {
    async fn spawn(
        &self,
        command: SandboxCommand,
    ) -> Result<crate::SandboxChild> {
        let env = self.clone();
        let runtime = tokio::runtime::Handle::current();
        crate::backend::run_on_spawn_thread(move || {
            let _runtime = runtime.enter();
            spawn(&env, command)
        })
        .await?
    }
}

fn spawn(
    env: &MacosEnv,
    mut command: SandboxCommand,
) -> Result<crate::SandboxChild> {
    let SandboxRules {
        paths: _,
        never: _,
        folders: _,
        registry_keys: _,
        environment: _,
        internet,
        this_computer,
        never_listen,
        desktop,
        portals: _,
        requests: _,
    } = command.rules.clone();
    let resolved_executable = resolve_path(&command.executable)?;

    let temp_root = confstr(libc::_CS_DARWIN_USER_TEMP_DIR)
        .map(OsString::from_vec)
        .map(PathBuf::from)
        .context("macOS user temporary directory is unavailable")?
        .canonicalize()
        .context("resolving macOS user temporary directory")?;
    let temp_dir = tempfile::Builder::new()
        .prefix("modrinth-sandbox-")
        .tempdir_in(&temp_root)
        .context("creating sandbox temporary directory")?;

    let temp_path = temp_dir.path().to_path_buf();
    command.read_write_paths.push(temp_path.clone());

    command
        .extra_environment
        .insert("TMPDIR".into(), temp_path.clone().into());
    if command.is_jvm {
        let mut java_temp_argument = OsString::from("-Djava.io.tmpdir=");
        java_temp_argument.push(&temp_path);
        command.args.insert(0, java_temp_argument.into());
        // Else every Java has a file in one folder, and whoever may write there can end the others.
        command.args.insert(0, "-XX:+PerfDisableSharedMem".into());
        if !internet {
            // Java says `::ffff:127.0.0.1` otherwise, which `localhost` in a rule is not.
            command
                .args
                .insert(0, "-Djava.net.preferIPv4Stack=true".into());
        }
    }

    let environment = command.take_environment();
    let home =
        std::env::var_os("HOME").context("`HOME` not set in environment")?;
    let mut sandbox_profile = SandboxProfile::new(home);

    if desktop {
        sandbox_profile.push(DESKTOP);
    }
    let relay = relay::start(&mut command, &temp_root)?;
    let programs = relay.as_ref().map(|relay| &*relay.saved.programs);
    sandbox_profile.push(&network(
        internet,
        this_computer,
        programs.unwrap_or_default(),
    ));
    if let Some(relay) = &relay {
        // Only what is there already: it can't make, replace or delete anything
        sandbox_profile.push("(allow file-read* file-write-data (subpath ");
        sandbox_profile.push_path(relay.folder.path().as_os_str().into());
        sandbox_profile.push("))\n");
    }
    sandbox_profile.push(&closed_ports(&never_listen));

    if command.is_jvm && desktop {
        let cache_root = confstr(libc::_CS_DARWIN_USER_CACHE_DIR)
            .map(OsString::from_vec)
            .map(PathBuf::from)
            .context("macOS user cache directory is unavailable")?
            .canonicalize()
            .context("resolving macOS user cache directory")?;
        sandbox_profile.push("(allow file-write* file-read* file-map-executable process-exec (subpath ");
        sandbox_profile.push_path(
            cache_root.join("net.java.openjdk.java").into_os_string(),
        );
        sandbox_profile.push("))\n");
    }

    for path in &command.ensure_dirs_exist {
        std::fs::create_dir_all(path)
            .with_context(|| format!("creating directory {path:?}"))?;
    }

    let (path_set, path_rules) = command.take_paths()?;
    for path in path_set.iter_read_only() {
        sandbox_profile.allow_read(path);
    }
    for path in path_set.iter_read_write() {
        sandbox_profile.allow_read_write(path);
    }
    for path in path_set.iter_read_write() {
        sandbox_profile.keep_folder(path);
    }

    sandbox_profile.push(PROTECT);

    let (sandbox_profile, sandbox_params) = sandbox_profile.finish()?;

    let (pipes, child) = unix::spawn(
        resolved_executable.into(),
        command.args,
        environment,
        command.stdin,
        command.stdout,
        command.stderr,
        command.working_directory,
        Vec::new(),
        env.dev_null,
        false,
        sandbox_profile,
        sandbox_params,
    )
    .context("spawning child")?;

    let mut leftovers = vec![temp_dir.keep()];
    let (relay, saved_relay) = relay
        .map(|relay| {
            leftovers.push(relay.folder.keep());
            (relay.task, relay.saved)
        })
        .unzip();
    let saved = SavedSandbox {
        path_set,
        path_rules,
        leftovers: leftovers.clone(),
        api: None,
        relay: saved_relay,
    };
    let mut child = crate::SandboxChild {
        stdin: pipes.stdin,
        stdout: pipes.stdout,
        stderr: pipes.stderr,
        on_finish: command.on_finish,
        leftovers,
        handle: resume(&saved),
        // Nothing on macOS ends it with this program, whatever `die_with_parent` says.
        saved: Some(saved),
        imp: SandboxChild::Macos(MacosChild {
            child,
            _helpers: Helpers { _relay: relay },
        }),
    };

    for on_start in command.on_start {
        (on_start)(&mut child);
    }

    Ok(child)
}

pub fn resume(saved: &SavedSandbox) -> SandboxHandle {
    SandboxHandle::Macos(MacosSandboxHandle {
        path_set: Arc::new(saved.path_set.clone()),
        path_rules: Arc::new(saved.path_rules.clone()),
    })
}

#[derive(Debug)]
pub struct MacosChild {
    child: UnixChild,
    _helpers: Helpers,
}

#[async_trait]
impl SandboxChildOp for MacosChild {
    fn id(&self) -> Option<u32> {
        self.child.id()
    }

    fn try_wait(&mut self) -> Result<Option<SandboxExitStatus>> {
        self.child.try_wait()
    }

    async fn wait(&mut self) -> Result<SandboxExitStatus> {
        self.child.wait().await
    }

    async fn kill(&mut self) -> Result<()> {
        self.child.kill().await
    }
}

#[derive(Clone, Debug)]
pub struct MacosSandboxHandle {
    path_set: Arc<ReadWritePathSet>,
    path_rules: Arc<PathRules>,
}

impl SandboxHandleOp for MacosSandboxHandle {
    fn expose_path(
        &self,
        _path: &Path,
        _permission: PathPermission,
    ) -> anyhow::Result<ExposedPath> {
        Err(anyhow::anyhow!("unsupported"))
    }

    fn is_path_readable(&self, path: &Path) -> bool {
        self.path_set.can_read(path.to_path_buf())
    }

    fn is_path_writable(&self, path: &Path) -> bool {
        self.path_set.can_write(path.to_path_buf())
    }

    fn is_path_blocked(&self, path: &Path) -> bool {
        self.path_rules.is_blocked(path)
    }
}

fn confstr(name: libc::c_int) -> Option<Vec<u8>> {
    let size = unsafe { libc::confstr(name, std::ptr::null_mut(), 0) };
    if size == 0 {
        return None;
    }

    let mut buf = vec![0_u8; size];
    let new_size =
        unsafe { libc::confstr(name, buf.as_mut_ptr().cast(), size) };
    assert_eq!(size, new_size);
    buf.truncate(size - 1);
    Some(buf)
}

struct SandboxProfile {
    profile: OsString,
    params: Vec<(OsString, OsString)>,
}

impl SandboxProfile {
    fn new(home: OsString) -> Self {
        Self {
            profile: OsString::from(BASE_PROFILE),
            params: vec![("HOME".into(), home)],
        }
    }

    fn push(&mut self, text: &str) {
        self.profile.push(text);
    }

    fn push_path(&mut self, path: OsString) {
        let name = format!("PATH_{}", self.params.len());
        self.profile.push("(param \"");
        self.profile.push(&name);
        self.profile.push("\")");
        self.params.push((name.into(), path));
    }

    fn allow_read(&mut self, path: &Path) {
        let Ok(path) = path.canonicalize() else {
            return;
        };
        if path.is_dir() {
            self.push("(allow file-read* file-map-executable process-exec file-issue-extension (subpath ");
        } else {
            self.push("(allow file-read* file-map-executable process-exec file-issue-extension (literal ");
        }
        self.push_path(path.into_os_string());
        self.push("))\n");
    }

    fn allow_read_write(&mut self, path: &Path) {
        let Ok(path) = path.canonicalize() else {
            return;
        };
        if path.is_dir() {
            self.push("(allow file-write* file-link file-read* file-map-executable process-exec file-issue-extension (subpath ");
        } else {
            self.push("(allow file-write* file-read* file-map-executable process-exec file-issue-extension (literal ");
        }
        self.push_path(path.into_os_string());
        self.push("))\n");
    }

    /// Keeps a link from taking the place of the folder, as the next sandbox would get what it leads to.
    /// Comes after everything that the sandbox may write.
    fn keep_folder(&mut self, path: &Path) {
        if let Ok(path) = path.canonicalize()
            && path.is_dir()
        {
            self.push("(deny file-write-unlink file-write-create (literal ");
            self.push_path(path.into_os_string());
            self.push("))\n");
        }
    }

    fn finish(self) -> Result<(CString, RawStringVec)> {
        let profile = CString::new(self.profile.into_encoded_bytes())
            .context("converting sandbox profile to C-string")?;

        let mut params = RawStringVec::with_capacity(self.params.len() * 2);
        for (name, value) in self.params {
            params.push_os(name)?;
            params
                .push_os(value)
                .context("sandbox path contained a null byte")?;
        }

        Ok((profile, params))
    }
}

// View debug logs with `log stream --style compact --predicate 'eventMessage CONTAINS "Sandbox: "`

static BASE_PROFILE: &str = r#"
(version 1)
(deny default)
(import "system.sb")

; Debugging
; (debug deny)

; Defines
(define (home path)
  (string-append (param "HOME") path))

; Basic rules
(deny nvram*)
(deny process-info*)
(deny file-link)
(allow process-fork)
(allow signal (target same-sandbox))
(allow process-info-pidinfo)
(allow
  process-info-pidfdinfo
  process-info-pidfileportinfo
  process-info-setcontrol
  process-info-dirtycontrol
  process-info-rusage
  process-info-ledger
  (target self))
(allow sysctl-write (sysctl-name "kern.tcsm_enable"))

; Allow any symlink to be resolved
(allow file-read-metadata)

; Allow reading some system files
(allow file-read*
  (literal "/private/etc/hosts")
  (literal "/private/etc/passwd")
  (literal "/private/etc/resolv.conf")
  (literal "/private/etc/ssl/cert.pem")
  (literal "/private/etc/ssl/openssl.cnf")
  (literal "/private/var/run/resolv.conf")
  (literal (home "/.CFUserTextEncoding")))
(allow file-read* process-exec
  (subpath "/bin")
  (subpath "/sbin")
  (subpath "/usr/bin")
  (subpath "/usr/sbin"))
; Programs from Homebrew, such as the `ffmpeg` that ReplayMod looks for. Not its `etc` and `var`, which
; hold the passwords and data of databases
(allow file-read* file-map-executable process-exec
  (subpath "/opt/homebrew/bin")
  (subpath "/opt/homebrew/Cellar")
  (subpath "/opt/homebrew/opt")
  (subpath "/usr/local/bin")
  (subpath "/usr/local/Cellar")
  (subpath "/usr/local/opt"))
(allow file-read* file-write*
  (subpath "/dev/fd"))

(allow user-preference-read
  (preference-domain
    "com.apple.MobileAsset"
    "kcfpreferencesanyapplication"
    "net.java.openjdk.java"))

(allow mach-lookup
  ; Core
  (global-name "com.apple.CoreServices.coreservicesd")
  (global-name "com.apple.coreservices.appleevents")
  (global-name "com.apple.coreservices.launchservicesd")
  (global-name "com.apple.coreservices.quarantine-resolver")
  (global-name "com.apple.DiskArbitration.diskarbitrationd")
  (global-name "com.apple.pbs.fetch_services")
  (global-name "com.apple.spindump")
  (global-name "com.apple.mobileassetd")
  (global-name "com.apple.mobileassetd.v2")
  (global-name "com.apple.distributed_notifications@1v3")
  (global-name "com.apple.distributed_notifications@Uv3")
  (global-name "com.apple.SystemConfiguration.configd")
  (global-name "com.apple.uiintelligencesupport.agent")
  (global-name "com.apple.pluginkit.pkd"))
"#;

static DESKTOP: &str = r#"
(allow hid-control)
(system-graphics)

(allow file-read*
  (subpath (home "/Library/Audio"))
  (subpath "/Library/Audio/Plug-Ins"))

(allow user-preference-read
  (preference-domain
    "com.apple.HIToolbox"
    ; Text-to-speech
    "com.apple.accessibility"
    "com.apple.universalaccess"
    "com.apple.speech.recognition.applespeechrecognition.prefs"
    "com.apple.speakselection"
    "com.apple.voiceservices"
    "com.apple.assistant.backedup"
    "com.apple.speech.voice.prefs"))

(allow mach-lookup
  (global-name "com.apple.pasteboard.1")
  ; TCCD (Popup for microphone, webcam, etc.)
  (global-name "com.apple.tccd")
  (global-name "com.apple.tccd.system")
  ; Input
  (global-name "com.apple.tsm.uiserver")
  (global-name "com.apple.inputanalyticsd")
  (global-name "com.apple.inputmethodkit.launchagent")
  (global-name "com.apple.inputmethodkit.launcher")
  (global-name "com.apple.inputmethodkit.getxpcendpoint")
  (global-name "com.apple.iohideventsystem")
  (global-name "com.apple.touchbarserver.mig")
  ; Windowing
  (global-name "com.apple.windowmanager.server")
  (global-name "com.apple.windowserver.active")
  (global-name "com.apple.window_proxies")
  (global-name "com.apple.dock.server")
  (global-name "com.apple.dock.fullscreen")
  ; Fonts
  (global-name "com.apple.fonts")
  (global-name "com.apple.FontObjectsServer")
  ; Audio
  (global-name "com.apple.audio.AudioComponentPrefs")
  (global-name "com.apple.audio.AudioComponentRegistrar")
  (global-name "com.apple.audio.AudioSession")
  (global-name "com.apple.audio.audiohald")
  (global-name "com.apple.audio.coreaudiod")
  (global-name "com.apple.audioanalyticsd"))

; Audio Input/Output
(allow device-microphone)
(allow iokit-open-user-client
  (require-all
    (iokit-connection "AppleHDAEngineInput")
      (iokit-user-client-class
        "IOAudioControlUserClient"
        "IOAudioEngineUserClient")))
(allow mach-lookup
  (xpc-service-name "com.apple.audio.AudioConverterService")
  (global-name "com.apple.cmio.registerassistantservice.system-extensions")
  (global-name "com.apple.relatived.public")
  (global-name "com.apple.relatived.status")
  (global-name "com.apple.relatived.tempest"))
"#;

static PROTECT: &str = r#"
(deny network-outbound (literal "/private/var/run/cupsd"))
(deny network-outbound (remote ip "localhost:631"))
(deny file-write-xattr (xattr "com.apple.quarantine") (with no-log))
(deny file-read-xattr file-write-xattr (xattr-prefix "com.apple.security.private."))
"#;

fn network(
    internet: bool,
    this_computer: bool,
    programs: &[LocalProgram],
) -> String {
    let mut profile = String::new();
    if internet {
        profile.push_str(INTERNET);
    }
    if this_computer {
        profile.push_str(THIS_COMPUTER);
        return profile;
    }
    // `INTERNET` has it too. After the rule below, macOS would ignore the ports that are allowed.
    if !internet && !programs.is_empty() {
        profile.push_str("(system-network)\n");
    }
    // The last rule that matches a connection counts.
    profile.push_str("(deny network-outbound (remote ip \"localhost:*\"))\n");
    for program in programs {
        // Where our agent listens for it
        let port = program.inside.port();
        _ = writeln!(
            profile,
            "(allow network-outbound (remote ip \"localhost:{port}\"))\n\
             (allow network-bind network-inbound (local ip \"localhost:{port}\"))"
        );
    }
    profile
}

/// Comes after [`network`], as the last rule that matches counts. `network-bind` alone is not enough: a
/// bind to port 0 gets a port without that check. `network-inbound` then keeps it from listening or
/// receiving there, and `network-outbound` from connecting a UDP socket first, which receives without a
/// check.
///
/// `connectx` gives a socket that receives already any port without a check, and macOS has no rule for
/// that call. So no UDP socket may share a port. Java only asks for that to receive multicasts.
fn closed_ports(ports: &BTreeSet<u16>) -> String {
    let mut profile = String::new();
    for port in ports {
        _ = writeln!(
            profile,
            "(deny network-bind network-inbound network-outbound (local ip \"*:{port}\"))"
        );
    }
    if !ports.is_empty() {
        profile.push_str(
            "(deny socket-option-set (require-all
                (socket-type SOCK_DGRAM)
                (socket-option-name SO_REUSEADDR SO_REUSEPORT)))\n",
        );
    }
    profile
}

/// Ends everything that still runs in the sandbox with the temporary folder `own`. A program leaves the
/// process group of its sandbox when it wants to.
pub(crate) fn end_all(own: &Path) -> Result<()> {
    let path = |path: &Path| CString::new(path.as_os_str().as_bytes());
    let other = path(&own.with_added_extension("other"))?;
    let own = path(own)?;
    // One can start another while we look, and end before we see either.
    let mut clean = 0;
    for _ in 0..200 {
        let mut ended = false;
        for pid in processes()? {
            // Programs of Apple have sandboxes too, and some may write in every temporary folder.
            if is_sandboxed(pid)
                && may_write(pid, &own)
                && !may_write(pid, &other)
            {
                // SAFETY: takes no pointers.
                ended |= unsafe { libc::kill(pid, libc::SIGKILL) } == 0;
            }
        }
        clean = if ended { 0 } else { clean + 1 };
        if clean == 3 {
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    anyhow::bail!("it starts programs faster than they can be ended")
}

/// Those of this account.
fn processes() -> Result<Vec<libc::pid_t>> {
    const PROC_UID_ONLY: u32 = 4;
    let mut pids: Vec<libc::pid_t> = vec![0; 1024];
    loop {
        let size = size_of_val(pids.as_slice());
        // SAFETY: it writes at most `size` bytes.
        let filled = unsafe {
            libc::proc_listpids(
                PROC_UID_ONLY,
                libc::geteuid(),
                pids.as_mut_ptr().cast(),
                size as libc::c_int,
            )
        };
        anyhow::ensure!(
            filled > 0,
            "listing processes: {}",
            std::io::Error::last_os_error()
        );
        let filled = filled as usize;
        if filled < size {
            pids.truncate(filled / size_of::<libc::pid_t>());
            pids.retain(|pid| *pid > 0);
            return Ok(pids);
        }
        pids.resize(pids.len() * 2, 0);
    }
}

fn is_sandboxed(pid: libc::pid_t) -> bool {
    // SAFETY: without an operation it reads no other argument.
    unsafe { sandbox_check(pid, std::ptr::null(), 0) == 1 }
}

fn may_write(pid: libc::pid_t, path: &CStr) -> bool {
    const SANDBOX_FILTER_PATH: libc::c_int = 1;
    // SAFETY: both are C strings, and a filter for a path reads one.
    unsafe {
        sandbox_check(
            pid,
            c"file-write-data".as_ptr(),
            SANDBOX_FILTER_PATH | SANDBOX_CHECK_NO_REPORT,
            path.as_ptr(),
        ) == 0
    }
}

unsafe extern "C" {
    static SANDBOX_CHECK_NO_REPORT: libc::c_int;

    /// 0 when the process may do it, 1 when its sandbox forbids it.
    fn sandbox_check(
        pid: libc::pid_t,
        operation: *const libc::c_char,
        filter: libc::c_int,
        ...
    ) -> libc::c_int;
}

static THIS_COMPUTER: &str = r#"
(system-network)
(allow network-outbound (remote ip "localhost:*"))
(allow network-inbound (local ip "localhost:*"))
"#;

static INTERNET: &str = r#"
(system-network)
(allow network-outbound (literal "/private/var/run/mDNSResponder"))
(allow network-outbound (remote ip))
(allow network-inbound (local ip))
(allow mach-lookup
       (global-name
         "com.apple.NetworkDiagnostic.agent"
         "com.apple.WebKit.PluginAgent"
         "com.apple.airportd"
         "com.apple.cfnetwork.AuthBrokerAgent"
         "com.apple.cfnetwork.cfnetworkagent"
         "com.apple.corewlan-xpc"
         "com.apple.nesessionmanager.content-filter"
         "com.apple.networkserviceproxy.fetch-token"
         "com.apple.nsurlsessiond"))
"#;

// static ALLOWED_ENV_VARS: Lazy<FxHashSet<&'static OsStr>> = Lazy::new(|| {
//     [
//         "TMPDIR", "PATH", "HOME", "LANG", "LC_ALL", "TERM", "USER", "USERNAME",
//     ]
//     .iter()
//     .map(OsStr::new)
//     .collect()
// });

// pub fn should_pass_env_var(var: &OsStr) -> bool {
//     return ALLOWED_ENV_VARS.contains(var);
// }
