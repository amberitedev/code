use std::{
    collections::BTreeMap,
    ffi::{CStr, CString, OsStr, OsString},
    io::{Read, Write},
    os::{
        fd::{AsRawFd, OwnedFd},
        unix::{ffi::OsStrExt, fs::MetadataExt},
    },
    path::{Path, PathBuf},
    sync::Arc,
};

use anyhow::{Context, Result, anyhow, bail};
use async_trait::async_trait;
use derive_more::Debug;
use libseccomp::{
    ScmpAction, ScmpArgCompare, ScmpCompareOp, ScmpFilterContext, ScmpSyscall,
};
use uuid::Uuid;

use crate::{
    ExposedPath, ForbiddenBy, SandboxError, SandboxRules, SavedSandbox,
    backend::{
        Helpers, SandboxChild, SandboxChildOp, SandboxCommand, SandboxEnv,
        SandboxExitStatus, SandboxHandle, SandboxHandleOp, Surroundings,
        linux::{
            WritableMemoryFile, dbus_proxy::DbusProxy,
            file_sharing::FileSharing, find_command,
        },
        pathset::{PathSet, ReadWritePathSet},
        relay,
        unix::{self, UnixChild},
    },
    path_access::{PathPermission, PathRules},
    util::SandboxArg,
};

pub async fn init(surroundings: Surroundings) -> Result<Box<dyn SandboxEnv>> {
    let (bwrap, xdg_dbus_proxy) = match surroundings {
        Surroundings::Desktop => {
            let proxy = find_command("xdg-dbus-proxy")
                .await
                .context("searching for `xdg-dbus-proxy` executable")?;
            (None, Some(proxy))
        }
        Surroundings::NoDesktop { bubblewrap } => (bubblewrap, None),
    };
    let bwrap = match bwrap {
        Some(path) => (path.is_absolute() && path.exists()).then_some(path),
        None => find_command("bwrap").await.ok(),
    };
    let bwrap = bwrap.ok_or(SandboxError::NoBubblewrap)?;
    let dev_null = unix::open_dev_null().context("opening /dev/null")?;
    Ok(Box::new(BubblewrapEnv {
        bwrap,
        xdg_dbus_proxy,
        dev_null,
    }))
}

#[derive(Debug, Clone)]
#[debug("BubblewrapEnv")]
pub struct BubblewrapEnv {
    bwrap: PathBuf,
    /// `None` without a desktop.
    xdg_dbus_proxy: Option<PathBuf>,
    dev_null: libc::c_int,
}

#[async_trait]
impl SandboxEnv for BubblewrapEnv {
    fn forbidden_by(&self, output: &str) -> Option<ForbiddenBy> {
        super::forbidden_by(output)
    }

    async fn spawn(
        &self,
        command: SandboxCommand,
    ) -> Result<crate::SandboxChild> {
        super::ensure_valid_command(&command).await?;
        let env = self.clone();
        let runtime = tokio::runtime::Handle::current();
        crate::backend::run_on_spawn_thread(move || {
            let _runtime = runtime.enter();
            spawn(&env, command)
        })
        .await?
    }
}

const SYSTEM_DEVICES: &[&str] = &[
    // System info
    "/dev/disk/by-uuid",
    "/dev/dm",
    "/dev/loop",
    "/dev/mapper",
    "/dev/ram",
    // NT Sync Primitives (Wine)
    "/dev/ntsync",
];

const DESKTOP_DEVICES: &[&str] = &[
    // Graphics
    "/dev/dri",
    "/dev/udmabuf",
    // Graphics (mali)
    "/dev/mali",
    "/dev/mali0",
    "/dev/umplock",
    // Graphics (adreno)
    "/dev/kgsl-3d0",
    "/dev/ion",
    // Raw ALSA
    "/dev/snd",
    // AMD Compute
    "/dev/kfd",
];

const SYSTEM_FILES_RO: &[&str] = &[
    "/bin",
    "/sbin",
    "/usr",
    "/lib",
    "/lib32",
    "/lib64",
    "/etc/alternatives",
    "/etc/resolv.conf",
    "/run/systemd/resolve",
    "/usr/share/ca-certificates",
    "/etc/ca-certificates",
    "/etc/ssl",
    "/etc/pki",
    "/etc/pkcs11",
    "/etc/hosts",
    "/etc/ld.so.cache",
    "/etc/ld.so.conf.d",
    "/etc/localtime",
    "/etc/os-release",
    "/etc/machine-id",
    "/etc/timezone",
    "/etc/fonts",
    "/sys/block",
    "/sys/bus",
    "/sys/class",
    "/sys/dev",
    "/sys/devices",
    "/sys/firmware/devicetree/base/model",
    "/proc/apm",
    "/proc/acpi",
    "/etc/glvnd",
    "/etc/vulkan",
    "/etc/alsa",
    "/etc/egl",
    "/etc/static/egl",
    "/nix/store",
    // NVIDIA kernel module state (needed for driver init in user ns)
    "/sys/module/nvidia",
    "/sys/module/nvidia_drm",
    "/sys/module/nvidia_modeset",
    "/sys/module/nvidia_uvm",
];

const FAKE_FLATPAK_APP_NAME: &str = "com.modrinth.sandbox.ModrinthSandbox";

#[derive(Default)]
struct BubblewrapCommandBuilder {
    arguments: Vec<SandboxArg>,
    read: PathSet,
    write: PathSet,
    symlinks: BTreeMap<PathBuf, PathBuf>,
}

enum BindBehaviour {
    Device,
    FollowRead,
    FollowWrite,
    NoFollowRead,
    NoFollowWrite,
}

impl BubblewrapCommandBuilder {
    pub fn push(&mut self, arg: impl Into<SandboxArg>) {
        self.arguments.push(arg.into());
    }

    pub fn create_dir(
        &mut self,
        path: impl Into<SandboxArg>,
        permissions: u32,
    ) {
        self.push("--perms");
        self.push(format!("{permissions:o}"));
        self.push("--dir");
        self.push(path);
    }

    /// Bind every intermediate symlink returning the final path
    fn bind_links(&mut self, path: &Path) -> std::io::Result<PathBuf> {
        const MAX_HOPS: u8 = 40;

        fn push_components(
            path: &Path,
            components: &mut Vec<OsString>,
        ) -> std::io::Result<()> {
            for component in path.components().rev() {
                match component {
                    std::path::Component::Prefix(_) => {
                        return Err(std::io::ErrorKind::InvalidFilename.into());
                    }
                    std::path::Component::RootDir
                    | std::path::Component::CurDir => {}
                    std::path::Component::ParentDir => {
                        components.push(OsStr::new("..").to_os_string());
                    }
                    std::path::Component::Normal(os_str) => {
                        components.push(os_str.to_os_string());
                    }
                }
            }
            Ok(())
        }

        let mut components = Vec::new();
        push_components(path, &mut components)?;

        let mut resolved = PathBuf::from("/");
        let mut hops = 0;

        while let Some(component) = components.pop() {
            if component == ".." {
                resolved.pop();
                continue;
            }
            resolved.push(component);

            if let Ok(link) = std::fs::read_link(&resolved) {
                hops += 1;
                if hops > MAX_HOPS {
                    return Err(std::io::ErrorKind::TooManyLinks.into());
                }
                if !self.read.contains(resolved.clone())
                    && !self.write.contains(resolved.clone())
                {
                    self.symlinks.insert(resolved.clone(), link.clone());
                }
                if link.is_absolute() {
                    resolved = PathBuf::from("/");
                } else {
                    resolved.pop();
                }
                push_components(&link, &mut components)?;
            }
        }

        Ok(resolved)
    }

    pub fn bind_if_exists(
        &mut self,
        bind_behaviour: BindBehaviour,
        path: &Path,
    ) {
        let Ok(path) = std::path::absolute(path) else {
            return;
        };
        match bind_behaviour {
            BindBehaviour::FollowRead => {
                if let Ok(target) = self.bind_links(&path) {
                    if target.parent().is_none() {
                        return;
                    }
                    self.read.insert(target);
                }
            }
            BindBehaviour::FollowWrite => {
                if let Ok(target) = self.bind_links(&path) {
                    if target.parent().is_none() {
                        return;
                    }
                    self.write.insert(target);
                }
            }
            BindBehaviour::Device => {
                self.push("--dev-bind-try");
                self.push(path.clone());
                self.push(path);
            }
            BindBehaviour::NoFollowRead => {
                let Some(parent) = path.parent() else {
                    return;
                };
                let Some(filename) = path.file_name() else {
                    return;
                };
                let Ok(real_parent) = self.bind_links(parent) else {
                    return;
                };
                let path = real_parent.join(filename);
                if let Ok(src) = std::fs::read_link(&path) {
                    self.symlinks.insert(path, src);
                } else {
                    self.read.insert(path);
                }
            }
            BindBehaviour::NoFollowWrite => {
                let Some(parent) = path.parent() else {
                    return;
                };
                let Some(filename) = path.file_name() else {
                    return;
                };
                let Ok(real_parent) = self.bind_links(parent) else {
                    return;
                };
                let path = real_parent.join(filename);
                if let Ok(src) = std::fs::read_link(&path) {
                    self.symlinks.insert(path, src);
                } else {
                    self.write.insert(path);
                }
            }
        }
    }

    /// Nothing comes inside of a folder that the sandbox can write to. Before 0.12.0, Bubblewrap follows
    /// a link that a program left there, and makes files outside (CVE-2026-87766). We do not look at its
    /// version: Ubuntu has no fix at all, and this way none is needed.
    pub fn finish(mut self) -> (Vec<SandboxArg>, ReadWritePathSet) {
        let mut read_write_path_set = ReadWritePathSet::default();

        for (symlink_dest, symlink_src) in std::mem::take(&mut self.symlinks) {
            if self.read.contains(symlink_dest.clone())
                || self.write.contains(symlink_dest.clone())
            {
                continue;
            }

            self.push("--symlink");
            self.push(symlink_src);
            self.push(symlink_dest);
        }

        for read_path in std::mem::take(&mut self.read).iter() {
            read_write_path_set.insert_readable(read_path.clone());

            self.push("--ro-bind-try");
            self.push(read_path.clone());
            self.push(read_path.clone());
        }

        for write_path in std::mem::take(&mut self.write).iter() {
            read_write_path_set.insert_writable(write_path.clone());

            self.push("--bind-try");
            self.push(write_path.clone());
            self.push(write_path.clone());
        }

        (self.arguments, read_write_path_set)
    }
}

#[expect(clippy::disallowed_methods, reason = "only read while the game runs")]
fn spawn(
    env: &BubblewrapEnv,
    mut command: SandboxCommand,
) -> Result<crate::SandboxChild> {
    let SandboxRules {
        paths: _,
        never: _,
        folders: _,
        registry_keys: _,
        environment: _,
        internet,
        // The same as `internet`, or the command isn't valid
        this_computer: _,
        never_listen: _,
        desktop,
        portals,
        requests: _,
    } = command.rules.clone();
    let mut builder = BubblewrapCommandBuilder::default();

    let desktop = desktop.then(|| Desktop::find(env)).transpose()?;

    let mut environment = command.take_environment();

    // Namespaces
    builder.push("--unshare-all");
    if internet {
        builder.push("--share-net");
    }

    // Without it a first process of Bubblewrap waits for everything the program started, and what still
    // runs then would keep the sandbox after the program has ended
    builder.push("--as-pid-1");

    // Detach from the controlling terminal so TIOCSTI can't inject input into it (CVE-2017-5226)
    builder.push("--new-session");

    // Special filesystems
    builder.push("--proc");
    builder.push("/proc");

    builder.push("--dev");
    builder.push("/dev");

    builder.push("--tmpfs");
    builder.push("/tmp");
    // set sticky bit on the tmp dir
    // required for some mods which do weird stuff like Waylandcraft;
    // it spawns xwayland-satellite, which spawns X11, which expects
    // the temp dir to have the sticky bit set for safety.
    builder.push("--chmod");
    builder.push("1777");
    builder.push("/tmp");

    builder.create_dir("/tmp/.X11-unix", 0o1777);

    // Other arguments
    if command.die_with_parent {
        builder.push("--die-with-parent");
    }
    if let Some(path) = command.working_directory.clone() {
        builder.push("--chdir");
        builder.push(path);
    }

    // Binds
    for device in SYSTEM_DEVICES {
        builder.bind_if_exists(BindBehaviour::Device, Path::new(*device));
    }
    if desktop.is_some() {
        for device in DESKTOP_DEVICES {
            builder.bind_if_exists(BindBehaviour::Device, Path::new(*device));
        }
        // Games watch the folder, also when it is empty
        builder.create_dir("/dev/input", 0o755);
        for device in controllers(Path::new("/dev/input"), is_controller) {
            builder.bind_if_exists(BindBehaviour::Device, &device);
        }
        for entry in std::fs::read_dir("/dev").into_iter().flatten().flatten() {
            if entry.file_name().as_encoded_bytes().starts_with(b"nvidia") {
                builder.bind_if_exists(BindBehaviour::Device, &entry.path());
            }
        }
    }

    for file_ro in SYSTEM_FILES_RO {
        builder.bind_if_exists(BindBehaviour::FollowRead, Path::new(*file_ro));
    }

    // Bind everything in $PATH
    if let Some(path) = std::env::var_os("PATH") {
        let home = std::env::home_dir()
            .map(|home| home.canonicalize().unwrap_or(home));
        for path in std::env::split_paths(&path) {
            if !path.is_absolute() {
                continue;
            }
            if home.as_ref().is_some_and(|home| {
                path.canonicalize().is_ok_and(|path| home.starts_with(path))
            }) {
                tracing::warn!(
                    "not exposing {path:?} from PATH, since it contains the home directory"
                );
                continue;
            }
            builder.bind_if_exists(BindBehaviour::FollowRead, &path);
        }
    }

    let mut file_sharing = None;
    if let Some(desktop) = &desktop {
        // Bind files in xdg runtime dir
        builder.create_dir(desktop.runtime_dir.clone(), 0o700);
        bind_desktop(&mut builder, desktop, &mut environment);

        let mountpoint = desktop
            .runtime_dir
            .join(format!("modrinth-file-sharing-{}", Uuid::now_v7()));
        match super::file_sharing::mount(mountpoint.clone()) {
            Ok(sharing) => {
                // We could bind it to $XDG_RUNTIME_DIR/modrinth-file-sharing, but it's
                // simpler just to bind it to the real location on disk
                builder
                    .bind_if_exists(BindBehaviour::NoFollowWrite, &mountpoint);
                file_sharing = Some(sharing);
            }
            Err(err) => {
                tracing::warn!(
                    "Unable to start file sharing, some features may be unavailable: {}",
                    err
                );
            }
        }
    }

    // Inside, `/tmp` is another one, so no rule gives a sandbox that of this computer
    let relay_parent = desktop
        .as_ref()
        .map_or_else(std::env::temp_dir, |it| it.runtime_dir.clone());
    let relay = relay::start(&mut command, &relay_parent)?;
    if let Some(relay) = &relay {
        // Linux lets it write to a pipe in there all the same
        builder
            .bind_if_exists(BindBehaviour::NoFollowRead, relay.folder.path());
    }

    // Bind executable
    builder.bind_if_exists(BindBehaviour::FollowRead, &command.executable);

    for path in &command.ensure_dirs_exist {
        std::fs::create_dir_all(path)
            .with_context(|| anyhow!("creating directory {path:?}"))?;
    }

    // Bind custom paths
    // Read-only directories can contain a read-write, but not vice-versa. So we bind read then write
    let (path_set, path_rules) = command.take_paths()?;
    for path in path_set.iter_read_only() {
        builder.bind_if_exists(BindBehaviour::NoFollowRead, path);
    }
    for path in path_set.iter_read_write() {
        builder.bind_if_exists(BindBehaviour::NoFollowWrite, path);
    }

    let (mut arguments, path_set) = builder.finish();

    let mut leftovers = Vec::new();
    let mut pass_fds = Vec::new();

    // Tells which process Bubblewrap started
    let (mut info_read, info_write) = std::io::pipe()?;
    let info_write = OwnedFd::from(info_write);
    arguments.push("--info-fd".into());
    arguments.push(format!("{}", info_write.as_raw_fd()).into());
    pass_fds.push(info_write);

    let mut bwrapinfo = None;
    let mut dbus_proxy = None;
    if let Some(desktop) = &desktop {
        let FlatpakInstance { dir, info } =
            FlatpakInstance::new(&desktop.runtime_dir)?;
        // Set up $XDG_RUNTIME_DIR/.flatpak/{instance_id}/bwrapinfo.json
        bwrapinfo = Some(std::fs::File::create(dir.join("bwrapinfo.json"))?);
        leftovers.push(dir);

        // Set up /.flatpak-info
        let info_fd1 =
            WritableMemoryFile::open(c"modrinth-sandbox-bwrap-flatpak-info1")?
                .write(&info)?;
        let info_fd2 =
            WritableMemoryFile::open(c"modrinth-sandbox-bwrap-flatpak-info2")?
                .write(&info)?;
        arguments.push("--file".into());
        arguments.push(format!("{}", info_fd1.as_raw_fd()).into());
        arguments.push("/.flatpak-info".into());
        arguments.push("--ro-bind-data".into());
        arguments.push(format!("{}", info_fd2.as_raw_fd()).into());
        arguments.push("/.flatpak-info".into());
        pass_fds.extend([info_fd1, info_fd2]);

        // Set up xdg-dbus-proxy
        match start_dbus_proxy(env, desktop, &info, &portals) {
            Ok(proxy) => {
                arguments.push("--bind".into());
                arguments.push(proxy.socket_path().to_path_buf().into());
                let mapped_bus_dir = desktop.runtime_dir.join("bus");
                arguments.push(mapped_bus_dir.clone().into());

                let mut dbus_session_bus_address = OsString::new();
                dbus_session_bus_address.push("unix:path=");
                dbus_session_bus_address.push(mapped_bus_dir);

                environment.insert(
                    "DBUS_SESSION_BUS_ADDRESS".into(),
                    dbus_session_bus_address.into(),
                );

                leftovers.push(proxy.socket_path().to_path_buf());
                // The proxy runs for as long as anyone has this, so the sandbox keeps it when we are gone
                pass_fds.push(proxy.keep_alive()?);
                dbus_proxy = Some(proxy);
            }
            Err(err) => {
                tracing::warn!(
                    "Unable to start dbus proxy, some functionality may be broken: {err}"
                );
            }
        }
    }

    // Set up seccomp filtering
    let seccomp_fd = create_seccomp_filter()?;
    arguments.push("--seccomp".into());
    arguments.push(format!("{}", seccomp_fd.as_raw_fd()).into());

    arguments.push("--".into());
    arguments.push(command.executable.into());
    for arg in command.args {
        arguments.push(arg);
    }

    pass_fds.push(seccomp_fd);
    let (pipes, child) = unix::spawn(
        env.bwrap.clone().into(),
        arguments,
        environment,
        command.stdin,
        command.stdout,
        command.stderr,
        command.working_directory,
        pass_fds,
        env.dev_null,
        false,
        command.die_with_parent,
    )
    .context("spawning child")?;

    // Nothing here may fail, because the child runs. Without the information Bubblewrap ends by itself,
    // and says why in its output.
    let mut info = Vec::new();
    if let Err(err) =
        info_read
            .read_to_end(&mut info)
            .and_then(|_| match &mut bwrapinfo {
                Some(file) => file.write_all(&info),
                None => Ok(()),
            })
    {
        tracing::warn!("Unable to pass on what Bubblewrap started: {err}");
    }
    let inside = serde_json::from_slice(&info)
        .ok()
        .map(|BubblewrapInfo { child_pid }| child_pid);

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
        imp: SandboxChild::Bubblewrap(BubblewrapChild {
            child,
            inside,
            _dbus_proxy: dbus_proxy,
            _helpers: Helpers { _relay: relay },
        }),
        handle: SandboxHandle::Bubblewrap(BubblewrapSandboxHandle {
            file_sharing,
            path_set: Arc::new(saved.path_set.clone()),
            path_rules: Arc::new(saved.path_rules.clone()),
        }),
        leftovers,
        saved: (!command.die_with_parent).then_some(saved),
        on_finish: command.on_finish,
    };

    for on_start in command.on_start {
        (on_start)(&mut child);
    }

    Ok(child)
}

/// The sharing of files ended with the program that started it.
pub fn resume(saved: &SavedSandbox) -> SandboxHandle {
    SandboxHandle::Bubblewrap(BubblewrapSandboxHandle {
        file_sharing: None,
        path_set: Arc::new(saved.path_set.clone()),
        path_rules: Arc::new(saved.path_rules.clone()),
    })
}

/// What a game gets of `/dev/input`: all of it, so that a controller can be plugged in later. But a
/// player in the group `input`, which programs that remap keys ask for, can also read and press the keys
/// of every keyboard there. Then only the controllers of this moment.
fn controllers(
    folder: &Path,
    is_controller: impl Fn(&Path) -> bool,
) -> Vec<PathBuf> {
    let (controllers, others): (Vec<_>, Vec<_>) = std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| !path.is_dir())
        .partition(|path| is_controller(path));
    if others.iter().any(|path| can_open(path)) {
        controllers
    } else {
        vec![folder.to_path_buf()]
    }
}

fn can_open(path: &Path) -> bool {
    let Ok(path) = CString::new(path.as_os_str().as_bytes()) else {
        return true;
    };
    [libc::R_OK, libc::W_OK]
        .into_iter()
        .any(|mode| unsafe { libc::access(path.as_ptr(), mode) } == 0)
}

/// Goes by what udev found out, which is also how the system picks what a player may open.
fn is_controller(device: &Path) -> bool {
    // These only ever tell of sticks and their buttons
    let is_joystick = device
        .file_name()
        .is_some_and(|name| name.as_bytes().starts_with(b"js"));
    if is_joystick {
        return true;
    }
    let Ok(metadata) = device.metadata() else {
        return false;
    };
    let number = metadata.rdev();
    let (major, minor) = (libc::major(number), libc::minor(number));
    let found =
        std::fs::read_to_string(format!("/run/udev/data/c{major}:{minor}"))
            .unwrap_or_default();
    let is = |kind| found.lines().any(|line| line == kind);
    is("E:ID_INPUT_JOYSTICK=1") && !is("E:ID_INPUT_KEYBOARD=1")
}

/// What the `desktop` rule needs of this computer.
struct Desktop<'a> {
    dbus_proxy: &'a Path,
    directories: directories::BaseDirs,
    runtime_dir: PathBuf,
}

impl<'a> Desktop<'a> {
    fn find(env: &'a BubblewrapEnv) -> Result<Self> {
        let dbus_proxy = env
            .xdg_dbus_proxy
            .as_deref()
            .context("this `SandboxEnv` was made without a desktop")?;
        let directories = directories::BaseDirs::new()
            .context("unable to determine base directories")?;
        let runtime_dir = directories
            .runtime_dir()
            .context("XDG_RUNTIME_DIR is not set")?
            .to_path_buf();
        Ok(Self {
            dbus_proxy,
            directories,
            runtime_dir,
        })
    }
}

/// Makes the services of the desktop take the sandbox for a Flatpak.
struct FlatpakInstance {
    dir: PathBuf,
    /// What is in `/.flatpak-info`.
    info: CString,
}

impl FlatpakInstance {
    fn new(runtime_dir: &Path) -> Result<Self> {
        let instances = runtime_dir.join(".flatpak");
        _ = std::fs::create_dir_all(&instances);
        for _ in 0..=100 {
            let id = rand::random::<u32>() & 0x7FFFFFFF;
            let dir = instances.join(id.to_string());
            if std::fs::create_dir(&dir).is_ok() {
                let info = format!(
                    "
[Application]
name={FAKE_FLATPAK_APP_NAME}

[Instance]
instance-id={id}
"
                );
                return Ok(Self {
                    dir,
                    info: CString::new(info)?,
                });
            }
        }
        bail!("Unable to find unique instance-id for .flatpak-info")
    }
}

/// The sockets and settings of the display, the sound server and dropped files.
fn bind_desktop(
    builder: &mut BubblewrapCommandBuilder,
    Desktop {
        directories,
        runtime_dir,
        ..
    }: &Desktop<'_>,
    environment: &mut BTreeMap<SandboxArg, SandboxArg>,
) {
    let wayland_display_path = runtime_dir.join(
        std::env::var_os("WAYLAND_DISPLAY")
            .as_deref()
            .unwrap_or(OsStr::new("wayland-0")),
    );
    builder.bind_if_exists(BindBehaviour::FollowRead, &wayland_display_path);

    let pipewire_path = runtime_dir.join("pipewire-0");
    builder.bind_if_exists(BindBehaviour::FollowRead, &pipewire_path);

    // Set up flatpak document portal
    let document_portal_path = runtime_dir.join("doc");
    let document_portal_path_by_app = document_portal_path
        .join("by-app")
        .join(FAKE_FLATPAK_APP_NAME);
    _ = std::fs::create_dir_all(&document_portal_path_by_app);

    builder.push("--bind");
    builder.push(document_portal_path_by_app);
    builder.push("/run/flatpak/doc");

    builder.push("--symlink");
    builder.push("/run/flatpak/doc");
    builder.push(document_portal_path);

    let pulse_path = runtime_dir.join("pulse");
    builder.create_dir(pulse_path.clone(), 0o700);

    if let Some(pulse_server) = std::env::var_os("PULSE_SERVER") {
        if let Some(pulse_server_path) =
            pulse_server.as_encoded_bytes().strip_prefix(b"unix:")
        {
            let pulse_server_path = unsafe {
                OsStr::from_encoded_bytes_unchecked(pulse_server_path)
            };
            builder.bind_if_exists(
                BindBehaviour::FollowRead,
                Path::new(pulse_server_path),
            );
        }
    } else {
        let pulse_server_path = pulse_path.join("native");
        builder.bind_if_exists(BindBehaviour::FollowRead, &pulse_server_path);

        let mut pulse_server = OsString::from("unix:");
        pulse_server.push(pulse_server_path);
        environment.insert("PULSE_SERVER".into(), pulse_server.into());
    }

    // Bind a bunch of pulse audio stuff
    let pulse_config_dir = directories.config_dir().join("pulse");
    builder.bind_if_exists(BindBehaviour::FollowRead, &pulse_config_dir);
    let pulse_home_config_dir = directories.home_dir().join(".pulse");
    builder.bind_if_exists(BindBehaviour::FollowRead, &pulse_home_config_dir);
    let asound_home_config_dir = directories.home_dir().join(".asoundrc");
    builder.bind_if_exists(BindBehaviour::FollowRead, &asound_home_config_dir);

    builder.bind_if_exists(BindBehaviour::FollowWrite, Path::new("/run/pulse"));

    if let Some(pulse_clientconfig) = std::env::var_os("PULSE_CLIENTCONFIG") {
        builder.bind_if_exists(
            BindBehaviour::FollowRead,
            Path::new(&pulse_clientconfig),
        );
    }

    // Bind X11 sockets/xauthority
    let display_index = std::env::var_os("DISPLAY")
        .and_then(parse_x11_display_index)
        .unwrap_or(0);

    builder.bind_if_exists(
        BindBehaviour::FollowRead,
        Path::new(&format!("/tmp/.X11-unix/X{display_index}")),
    );
    if let Some(xauthority) = std::env::var_os("XAUTHORITY") {
        builder
            .bind_if_exists(BindBehaviour::FollowRead, Path::new(&xauthority));
    } else {
        builder.bind_if_exists(
            BindBehaviour::FollowRead,
            &directories.home_dir().join(".Xauthority"),
        );
    }
}

/// Parse `:{display}.{screen}` into the display index
fn parse_x11_display_index(display: OsString) -> Option<u32> {
    let display_bytes = display.as_encoded_bytes();
    if display_bytes.len() < 2 || display_bytes[0] != b':' {
        return None;
    }

    let mut index = 0;
    for display_byte in &display_bytes[1..] {
        if *display_byte == b'.' {
            return Some(index);
        }
        index = index.checked_mul(10)?;
        if *display_byte >= b'0' && *display_byte <= b'9' {
            index = index.checked_add((*display_byte - b'0') as u32)?;
        } else {
            return None;
        }
    }
    Some(index)
}

/// What `--info-fd` tells.
#[derive(serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
struct BubblewrapInfo {
    child_pid: libc::pid_t,
}

#[derive(Debug)]
pub(crate) struct BubblewrapChild {
    /// Bubblewrap itself, which ends together with the program and like it.
    child: UnixChild,
    /// The first process of the sandbox. `None` when Bubblewrap could not start one.
    inside: Option<libc::pid_t>,
    _dbus_proxy: Option<DbusProxy>,
    _helpers: Helpers,
}

#[async_trait]
impl SandboxChildOp for BubblewrapChild {
    fn id(&self) -> Option<u32> {
        let bubblewrap = self.child.id()?;
        Some(self.inside.map_or(bubblewrap, |inside| inside as u32))
    }

    fn try_wait(&mut self) -> Result<Option<SandboxExitStatus>> {
        self.child.try_wait()
    }

    async fn wait(&mut self) -> Result<SandboxExitStatus> {
        self.child.wait().await
    }

    async fn kill(&mut self) -> Result<()> {
        let Some(inside) = self.inside else {
            return self.child.kill().await;
        };
        // Bubblewrap ends right after this one. From then on, its id can belong to another process.
        if self.child.try_wait()?.is_none() {
            unsafe { libc::kill(inside, libc::SIGKILL) };
        }
        Ok(())
    }
}

#[derive(Clone, Debug)]
pub struct BubblewrapSandboxHandle {
    file_sharing: Option<FileSharing>,
    path_set: Arc<ReadWritePathSet>,
    path_rules: Arc<PathRules>,
}

impl SandboxHandleOp for BubblewrapSandboxHandle {
    fn expose_path(
        &self,
        path: &Path,
        permission: PathPermission,
    ) -> anyhow::Result<ExposedPath> {
        let is_accessible = |path: &Path, permission| match permission {
            PathPermission::ReadOnly => self.is_path_readable(path),
            PathPermission::ReadWrite => self.is_path_writable(path),
        };
        if is_accessible(path, permission) {
            return Ok(ExposedPath::Direct);
        }
        let permission =
            permission.min(self.path_rules.calculate_expose_permission(path)?);
        if is_accessible(path, permission) {
            return Ok(ExposedPath::Direct);
        }
        let Some(file_sharing) = &self.file_sharing else {
            bail!(
                "file cannot be shared because the sandbox has no desktop, or the file sharing filesystem did not start or ended with the program that started the sandbox"
            );
        };

        let proxied_path = file_sharing.add(path.to_path_buf(), permission)?;
        Ok(ExposedPath::Proxied(proxied_path))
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

fn start_dbus_proxy(
    env: &BubblewrapEnv,
    Desktop {
        dbus_proxy,
        runtime_dir,
        ..
    }: &Desktop<'_>,
    flatpak_info: &CStr,
    portals: &[String],
) -> Result<DbusProxy> {
    let mut builder = BubblewrapCommandBuilder::default();

    builder.push("--new-session");

    let socket_path = runtime_dir.join(format!(
        "modrinth-xdg-dbus-proxy-session-{}",
        Uuid::now_v7()
    ));

    builder.bind_if_exists(BindBehaviour::FollowRead, Path::new("/usr"));
    builder.bind_if_exists(BindBehaviour::FollowRead, Path::new("/lib64"));
    builder.bind_if_exists(BindBehaviour::FollowRead, Path::new("/nix/store"));
    builder.bind_if_exists(BindBehaviour::FollowWrite, runtime_dir);

    let (mut arguments, _) = builder.finish();

    let flatpak_info_fd1 =
        WritableMemoryFile::open(c"modrinth-sandbox-proxy-flatpak-info1")
            .context("creating flatpak-info memory file 1")?;
    let flatpak_info_fd1 = flatpak_info_fd1
        .write(flatpak_info)
        .context("writing to flatpak-info memory file 1")?;
    let flatpak_info_fd2 =
        WritableMemoryFile::open(c"modrinth-sandbox-proxy-flatpak-info2")
            .context("creating flatpak-info memory file 2")?;
    let flatpak_info_fd2 = flatpak_info_fd2
        .write(flatpak_info)
        .context("writing to flatpak-info memory file 2")?;

    arguments.push("--file".into());
    arguments.push(format!("{}", flatpak_info_fd1.as_raw_fd()).into());
    arguments.push("/.flatpak-info".into());
    arguments.push("--ro-bind-data".into());
    arguments.push(format!("{}", flatpak_info_fd2.as_raw_fd()).into());
    arguments.push("/.flatpak-info".into());

    arguments.push("--".into());
    arguments.push(dbus_proxy.to_path_buf().into());

    DbusProxy::start(
        env.bwrap.clone(),
        portals,
        arguments,
        socket_path,
        runtime_dir.clone(),
        vec![flatpak_info_fd1, flatpak_info_fd2],
        env.dev_null,
    )
}

// Syscall allowlist copied from https://github.com/moby/profiles/blob/fa50b7287199d1c781284d1a34d1395a62e57f1e/seccomp/default.json
// Licensed as Apache 2.0 (https://github.com/moby/profiles/blob/fa50b7287199d1c781284d1a34d1395a62e57f1e/LICENSE)
const ALLOWED_SYSCALLS: &[&str] = &[
    "accept",
    "accept4",
    "access",
    "adjtimex",
    "alarm",
    "bind",
    "brk",
    "cachestat",
    "capget",
    "capset",
    "chdir",
    "chmod",
    "chown",
    "chown32",
    "clock_adjtime",
    "clock_adjtime64",
    "clock_getres",
    "clock_getres_time64",
    "clock_gettime",
    "clock_gettime64",
    "clock_nanosleep",
    "clock_nanosleep_time64",
    "close",
    "close_range",
    "connect",
    "copy_file_range",
    "creat",
    "dup",
    "dup2",
    "dup3",
    "epoll_create",
    "epoll_create1",
    "epoll_ctl",
    "epoll_ctl_old",
    "epoll_pwait",
    "epoll_pwait2",
    "epoll_wait",
    "epoll_wait_old",
    "eventfd",
    "eventfd2",
    "execve",
    "execveat",
    "exit",
    "exit_group",
    "faccessat",
    "faccessat2",
    "fadvise64",
    "fadvise64_64",
    "fallocate",
    "fanotify_mark",
    "fchdir",
    "fchmod",
    "fchmodat",
    "fchmodat2",
    "fchown",
    "fchown32",
    "fchownat",
    "fcntl",
    "fcntl64",
    "fdatasync",
    "fgetxattr",
    "flistxattr",
    "flock",
    "fork",
    "fremovexattr",
    "fsetxattr",
    "fstat",
    "fstat64",
    "fstatat64",
    "fstatfs",
    "fstatfs64",
    "fsync",
    "ftruncate",
    "ftruncate64",
    "futex",
    "futex_requeue",
    "futex_time64",
    "futex_wait",
    "futex_waitv",
    "futex_wake",
    "futimesat",
    "getcpu",
    "getcwd",
    "getdents",
    "getdents64",
    "getegid",
    "getegid32",
    "geteuid",
    "geteuid32",
    "getgid",
    "getgid32",
    "getgroups",
    "getgroups32",
    "getitimer",
    "getpeername",
    "getpgid",
    "getpgrp",
    "getpid",
    "getppid",
    "getpriority",
    "getrandom",
    "getresgid",
    "getresgid32",
    "getresuid",
    "getresuid32",
    "getrlimit",
    "get_robust_list",
    "getrusage",
    "getsid",
    "getsockname",
    "getsockopt",
    "get_thread_area",
    "gettid",
    "gettimeofday",
    "getuid",
    "getuid32",
    "getxattr",
    "getxattrat",
    "inotify_add_watch",
    "inotify_init",
    "inotify_init1",
    "inotify_rm_watch",
    "io_cancel",
    "ioctl",
    "io_destroy",
    "io_getevents",
    "io_pgetevents",
    "io_pgetevents_time64",
    "ioprio_get",
    "ioprio_set",
    "io_setup",
    "io_submit",
    "ipc",
    "kill",
    "landlock_add_rule",
    "landlock_create_ruleset",
    "landlock_restrict_self",
    "lchown",
    "lchown32",
    "lgetxattr",
    "link",
    "linkat",
    "listen",
    "listmount",
    "listxattr",
    "listxattrat",
    "llistxattr",
    "_llseek",
    "lremovexattr",
    "lseek",
    "lsetxattr",
    "lstat",
    "lstat64",
    "madvise",
    "map_shadow_stack",
    "membarrier",
    "memfd_create",
    "memfd_secret",
    "mincore",
    "mkdir",
    "mkdirat",
    "mknod",
    "mknodat",
    "mlock",
    "mlock2",
    "mlockall",
    "mmap",
    "mmap2",
    "mprotect",
    "mq_getsetattr",
    "mq_notify",
    "mq_open",
    "mq_timedreceive",
    "mq_timedreceive_time64",
    "mq_timedsend",
    "mq_timedsend_time64",
    "mq_unlink",
    "mremap",
    "mseal",
    "msgctl",
    "msgget",
    "msgrcv",
    "msgsnd",
    "msync",
    "munlock",
    "munlockall",
    "munmap",
    "name_to_handle_at",
    "nanosleep",
    "newfstatat",
    "_newselect",
    "open",
    "openat",
    "openat2",
    "pause",
    "pidfd_open",
    "pidfd_send_signal",
    "pipe",
    "pipe2",
    "pkey_alloc",
    "pkey_free",
    "pkey_mprotect",
    "poll",
    "ppoll",
    "ppoll_time64",
    "prctl",
    "pread64",
    "preadv",
    "preadv2",
    "prlimit64",
    "process_mrelease",
    "pselect6",
    "pselect6_time64",
    "pwrite64",
    "pwritev",
    "pwritev2",
    "read",
    "readahead",
    "readlink",
    "readlinkat",
    "readv",
    "recv",
    "recvfrom",
    "recvmmsg",
    "recvmmsg_time64",
    "recvmsg",
    "remap_file_pages",
    "removexattr",
    "removexattrat",
    "rename",
    "renameat",
    "renameat2",
    "restart_syscall",
    "riscv_hwprobe",
    "rmdir",
    "rseq",
    "rt_sigaction",
    "rt_sigpending",
    "rt_sigprocmask",
    "rt_sigqueueinfo",
    "rt_sigreturn",
    "rt_sigsuspend",
    "rt_sigtimedwait",
    "rt_sigtimedwait_time64",
    "rt_tgsigqueueinfo",
    "sched_getaffinity",
    "sched_getattr",
    "sched_getparam",
    "sched_get_priority_max",
    "sched_get_priority_min",
    "sched_getscheduler",
    "sched_rr_get_interval",
    "sched_rr_get_interval_time64",
    "sched_setaffinity",
    "sched_setattr",
    "sched_setparam",
    "sched_setscheduler",
    "sched_yield",
    "seccomp",
    "select",
    "semctl",
    "semget",
    "semop",
    "semtimedop",
    "semtimedop_time64",
    "send",
    "sendfile",
    "sendfile64",
    "sendmmsg",
    "sendmsg",
    "sendto",
    "setfsgid",
    "setfsgid32",
    "setfsuid",
    "setfsuid32",
    "setgid",
    "setgid32",
    "setgroups",
    "setgroups32",
    "setitimer",
    "setpgid",
    "setpriority",
    "setregid",
    "setregid32",
    "setresgid",
    "setresgid32",
    "setresuid",
    "setresuid32",
    "setreuid",
    "setreuid32",
    "setrlimit",
    "set_robust_list",
    "setsid",
    "setsockopt",
    "set_thread_area",
    "set_tid_address",
    "setuid",
    "setuid32",
    "setxattr",
    "setxattrat",
    "shmat",
    "shmctl",
    "shmdt",
    "shmget",
    "shutdown",
    "sigaltstack",
    "signalfd",
    "signalfd4",
    "sigprocmask",
    "sigreturn",
    "socketcall",
    "socketpair",
    "splice",
    "stat",
    "stat64",
    "statfs",
    "statfs64",
    "statmount",
    "statx",
    "symlink",
    "symlinkat",
    "sync",
    "sync_file_range",
    "syncfs",
    "sysinfo",
    "tee",
    "tgkill",
    "time",
    "timer_create",
    "timer_delete",
    "timer_getoverrun",
    "timer_gettime",
    "timer_gettime64",
    "timer_settime",
    "timer_settime64",
    "timerfd_create",
    "timerfd_gettime",
    "timerfd_gettime64",
    "timerfd_settime",
    "timerfd_settime64",
    "times",
    "tkill",
    "truncate",
    "truncate64",
    "ugetrlimit",
    "umask",
    "uname",
    "unlink",
    "unlinkat",
    "uretprobe",
    "utime",
    "utimensat",
    "utimensat_time64",
    "utimes",
    "vfork",
    "vmsplice",
    "wait4",
    "waitid",
    "waitpid",
    "write",
    "writev",
    #[cfg(any(target_arch = "x86_64", target_arch = "x86"))]
    "arch_prctl",
];

fn create_seccomp_filter() -> Result<std::os::fd::OwnedFd> {
    // We could cache the fd and dup, but I'm worried that this might allow the child
    // to modify the memfd even when it is sealed, so we just recreate the bpf memfd from scratch

    let Ok(mut filter) = ScmpFilterContext::new(ScmpAction::Errno(libc::EPERM))
    else {
        return Err(anyhow!("unable to init seccomp filter context"));
    };

    for syscall in ALLOWED_SYSCALLS {
        let Ok(syscall) = ScmpSyscall::from_name(syscall) else {
            continue;
        };
        _ = filter.add_rule(ScmpAction::Allow, syscall);
    }
    if let Ok(syscall) = ScmpSyscall::from_name("clone") {
        let disallowed_clones = libc::CLONE_NEWNS
            | libc::CLONE_NEWUTS
            | libc::CLONE_NEWIPC
            | libc::CLONE_NEWUSER
            | libc::CLONE_NEWPID
            | libc::CLONE_NEWNET
            | libc::CLONE_NEWCGROUP;
        _ = filter.add_rule_conditional(
            ScmpAction::Allow,
            syscall,
            &[ScmpArgCompare::new(
                0,
                ScmpCompareOp::MaskedEqual(disallowed_clones as u64),
                0,
            )],
        );
    }
    if let Ok(syscall) = ScmpSyscall::from_name("clone3") {
        _ = filter.add_rule(ScmpAction::Errno(libc::ENOSYS), syscall);
    }
    if let Ok(syscall) = ScmpSyscall::from_name("socket") {
        _ = filter.add_rule_conditional(
            ScmpAction::Allow,
            syscall,
            &[ScmpArgCompare::new(
                0,
                ScmpCompareOp::NotEqual,
                libc::AF_VSOCK as u64,
            )],
        );
    }
    if let Ok(syscall) = ScmpSyscall::from_name("personality") {
        _ = filter.add_rule_conditional(
            ScmpAction::Allow,
            syscall,
            &[ScmpArgCompare::new(0, ScmpCompareOp::Equal, 0x0)],
        );
        _ = filter.add_rule_conditional(
            ScmpAction::Allow,
            syscall,
            &[ScmpArgCompare::new(0, ScmpCompareOp::Equal, 0x8)],
        );
        _ = filter.add_rule_conditional(
            ScmpAction::Allow,
            syscall,
            &[ScmpArgCompare::new(0, ScmpCompareOp::Equal, 0x20000)],
        );
        _ = filter.add_rule_conditional(
            ScmpAction::Allow,
            syscall,
            &[ScmpArgCompare::new(0, ScmpCompareOp::Equal, 0x20008)],
        );
        _ = filter.add_rule_conditional(
            ScmpAction::Allow,
            syscall,
            &[ScmpArgCompare::new(0, ScmpCompareOp::Equal, 0xffffffff)],
        );
    }
    let fd = WritableMemoryFile::open(c"modrinth-sandbox-seccomp-bpf")?;
    let fd = fd.write_filter(filter)?;
    Ok(fd)
}

#[cfg(test)]
mod tests {
    use std::{fs, os::unix::fs::PermissionsExt};

    use super::*;

    #[test]
    fn bubblewrap_makes_nothing_where_a_game_can_write() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let [game, other] = ["game", "other"].map(|name| root.join(name));
        for folder in ["game/mods", "game/saves", "other/inside"] {
            fs::create_dir_all(root.join(folder)).unwrap();
        }
        std::os::unix::fs::symlink(&other, game.join("link")).unwrap();

        let mut builder = BubblewrapCommandBuilder::default();
        // Before and after the folder they are in
        builder.bind_if_exists(
            BindBehaviour::FollowRead,
            &game.join("link/inside"),
        );
        builder
            .bind_if_exists(BindBehaviour::NoFollowWrite, &game.join("saves"));
        builder.bind_if_exists(BindBehaviour::NoFollowWrite, &game);
        builder.bind_if_exists(BindBehaviour::FollowRead, &game.join("mods"));
        builder.bind_if_exists(BindBehaviour::NoFollowRead, &game.join("link"));

        let (arguments, _) = builder.finish();
        let arguments: Vec<_> = arguments
            .into_iter()
            .map(SandboxArg::into_os_string)
            .collect();
        let made: Vec<_> = arguments
            .chunks_exact(3)
            .map(|it| (it[0].to_str().unwrap(), PathBuf::from(&it[2])))
            .collect();
        let last = made.last().unwrap();
        assert_eq!(*last, ("--bind-try", game.clone()), "{made:?}");
        let inside = made
            .iter()
            .filter(|(_, path)| path.starts_with(&game) && *path != game);
        // In memory, as the folder itself comes after them
        assert!(inside.clone().all(|(how, _)| *how == "--ro-bind-try"));
        let writable = made.iter().filter(|(how, _)| *how == "--bind-try");
        assert_eq!(writable.count(), 1, "{made:?}");
    }

    #[test]
    fn a_game_gets_no_keyboard_that_the_player_can_read() {
        let folder = tempfile::tempdir().unwrap();
        let folder = folder.path();
        let [keyboard, controller] =
            ["event0", "event1"].map(|name| folder.join(name));
        for device in [&keyboard, &controller] {
            fs::write(device, "").unwrap();
        }
        let given = || controllers(folder, |device| *device == controller);
        assert_eq!(given(), [controller.as_path()]);

        fs::set_permissions(&keyboard, fs::Permissions::from_mode(0o000))
            .unwrap();
        assert_eq!(given(), [folder]);
    }
}
