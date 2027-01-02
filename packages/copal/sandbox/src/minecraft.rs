use std::{
    collections::BTreeMap,
    ffi::OsString,
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

use anyhow::{Context, Result, ensure};
use rand::Rng;
use sha1::{Digest, Sha1};

use crate::{
    LocalPrograms, PathPermission, PathRule, SandboxChild, SandboxCommand,
    SandboxRules, SandboxStdio, api::SandboxApiChild, path_access::PathRules,
    util::SandboxArg,
};

#[derive(Debug)]
#[non_exhaustive]
pub struct MinecraftCommand {
    /// Child reference to the sandbox API service, created using
    /// [`SandboxApiService::start`]
    ///
    /// [`SandboxApiService::start`]: crate::api::SandboxApiService::start
    pub sandbox_api_child: Option<SandboxApiChild>,
    /// Path to the Java Runtime Environment on the host.
    pub jre_path: PathBuf,
    /// Optional Java agent JAR on the host.
    pub java_agent: Option<PathBuf>,
    /// Complete Java classpath on the host, in classpath order.
    pub classpath: Vec<PathBuf>,
    /// Path to the extracted native libraries on the host.
    pub natives_path: PathBuf,
    /// Path to the Minecraft assets directory on the host.
    pub assets_path: PathBuf,
    /// Optional version-specific logging configuration.
    pub logging_config: Option<MinecraftLoggingConfig>,
    /// Path to the Minecraft instance directory on the host.
    pub instance_path: PathBuf,
    /// Which sandbox this is, such as the ID of the instance. See
    /// [`SandboxCommand::label`].
    pub label: SandboxArg,
    /// Machine-facing name of the launcher's sandboxes. See
    /// [`SandboxCommand::app_container_name`].
    pub app_container_name: SandboxArg,
    /// Directory for this game's own home, data, configuration, cache, and state,
    /// kept between launches. No other game may use it.
    pub private_dir: PathBuf,
    /// Directory for files that the launcher uses to run the game, such as JARs created
    /// by [`create_launcher_jar`]. Required if [`MinecraftCommand::sandbox_api_child`] is
    /// set, and for a game without a sandbox, whose secrets go in there.
    ///
    /// The game can't be given write access to this directory, so it must not overlap
    /// with [`instance_path`], [`private_dir`], or the skins in [`assets_path`].
    ///
    /// [`instance_path`]: Self::instance_path
    /// [`private_dir`]: Self::private_dir
    /// [`assets_path`]: Self::assets_path
    pub launcher_files_dir: Option<PathBuf>,
    /// Extra host paths that can be read by the sandboxed application.
    /// Ignored if blocked by [`MinecraftCommand::rules`]
    pub read_only_paths: Vec<PathBuf>,
    /// Extra host paths that hold nothing private, such as the game's libraries. See
    /// [`SandboxCommand::shared_read_only_paths`].
    pub shared_read_only_paths: Vec<PathBuf>,
    /// Extra host paths that can be read and written by the sandboxed application.
    /// Ignored if blocked by [`MinecraftCommand::rules`].
    /// If there is a read-only path rule then this will become a read only path
    pub read_write_paths: Vec<PathBuf>,
    /// What the game may do besides that. Its environment and paths can still be added to.
    pub rules: SandboxRules,
    /// Programs on this computer that the game may connect to, besides the sandbox API.
    pub local_programs: LocalPrograms,
    /// JVM arguments which do not contain sandbox-managed paths.
    ///
    /// Classpath, Java agent, native-library, and logging arguments are generated
    /// by [`setup_minecraft_command`].
    pub jvm_args: Vec<SandboxArg>,
    /// JVM arguments that no other program may see. See [`SandboxCommand::secret_options`].
    pub secret_jvm_args: Vec<SandboxArg>,
    /// Java main class to invoke.
    pub main_class: SandboxArg,
    /// Arguments passed to [`MinecraftCommand::main_class`].
    pub main_class_args: Vec<SandboxArg>,
    /// Additional environment variables set for the sandboxed process.
    pub extra_environment: BTreeMap<SandboxArg, SandboxArg>,
    /// Whether the game ends when this program does, without saving its world. If not, and always on
    /// macOS, keep [`SandboxChild::saved`].
    pub die_with_parent: bool,
    /// Default io behaviour for stdin.
    pub stdin: SandboxStdio,
    /// Default io behaviour for stdout.
    pub stdout: SandboxStdio,
    /// Default io behaviour for stderr.
    pub stderr: SandboxStdio,
}

impl Default for MinecraftCommand {
    fn default() -> Self {
        Self {
            sandbox_api_child: None,
            jre_path: PathBuf::new(),
            java_agent: None,
            classpath: Vec::new(),
            natives_path: PathBuf::new(),
            assets_path: PathBuf::new(),
            logging_config: None,
            instance_path: PathBuf::new(),
            label: SandboxArg::default(),
            app_container_name: SandboxArg::default(),
            private_dir: PathBuf::new(),
            launcher_files_dir: None,
            read_only_paths: Vec::new(),
            shared_read_only_paths: Vec::new(),
            read_write_paths: Vec::new(),
            rules: SandboxRules::game(),
            local_programs: LocalPrograms::default(),
            jvm_args: Vec::new(),
            secret_jvm_args: Vec::new(),
            main_class: SandboxArg::default(),
            main_class_args: Vec::new(),
            extra_environment: BTreeMap::new(),
            die_with_parent: true,
            stdin: SandboxStdio::Null,
            stdout: SandboxStdio::Inherit,
            stderr: SandboxStdio::Inherit,
        }
    }
}

#[derive(Debug)]
pub struct MinecraftLoggingConfig {
    /// Path to the logging configuration file on the host.
    pub path: PathBuf,
    /// JVM argument containing a `${path}` placeholder for the configuration
    /// file's path inside the sandbox.
    pub argument: String,
}

const CLASSPATH_JVM_ARGUMENT: &str = "-cp";
const JAVA_LIBRARY_PATH_JVM_ARGUMENT: &str = "-Djava.library.path";
const JNA_TMPDIR_JVM_ARGUMENT: &str = "-Djna.tmpdir";
const LWJGL_LIBRARY_EXTRACT_PATH_JVM_ARGUMENT: &str =
    "-Dorg.lwjgl.system.SharedLibraryExtractPath";
const NETTY_NATIVE_WORKDIR_JVM_ARGUMENT: &str = "-Dio.netty.native.workdir";
const USER_HOME_JVM_ARGUMENT: &str = "-Duser.home";
const LOGGING_CONFIG_JVM_ARGUMENT: &str = "-Dlog4j.configurationFile";
pub(crate) const JAVA_AGENT_JVM_ARGUMENT: &str = "-javaagent";

/// JVM options generated by [`setup_minecraft_command`].
///
/// Entries are option names without their `=` or `:` separated values.
pub const JVM_ARGUMENTS: &[&str] = &[
    CLASSPATH_JVM_ARGUMENT,
    JAVA_LIBRARY_PATH_JVM_ARGUMENT,
    JNA_TMPDIR_JVM_ARGUMENT,
    LWJGL_LIBRARY_EXTRACT_PATH_JVM_ARGUMENT,
    NETTY_NATIVE_WORKDIR_JVM_ARGUMENT,
    USER_HOME_JVM_ARGUMENT,
    LOGGING_CONFIG_JVM_ARGUMENT,
    JAVA_AGENT_JVM_ARGUMENT,
];

/// Environment variables which are set to a folder in
/// [`MinecraftCommand::private_dir`].
const PERSISTENT_ENVIRONMENT: &[(&str, &str)] = &[
    #[cfg(unix)]
    ("HOME", "home"),
    #[cfg(target_os = "linux")]
    ("XDG_DATA_HOME", "data"),
    #[cfg(target_os = "linux")]
    ("XDG_CONFIG_HOME", "config"),
    #[cfg(target_os = "linux")]
    ("XDG_CACHE_HOME", "cache"),
    #[cfg(target_os = "linux")]
    ("XDG_STATE_HOME", "state"),
];

/// Games can keep running after the launcher is closed, so this has to be longer than someone is likely
/// to play for.
const MAX_LAUNCHER_JAR_AGE: Duration = Duration::from_secs(7 * 24 * 60 * 60);

/// Everything that the Java in `home` needs to read. Some installations have links to elsewhere: Arch for
/// whole folders, such as `conf`, and Debian for single files in them.
///
/// Not what a link leads to when it is in one of the folders that the sandbox may write: an earlier run can
/// have put it there.
pub fn java_folders(home: &Path, writable: &[PathBuf]) -> Vec<PathBuf> {
    let real = |path: &Path| dunce::canonicalize(path).unwrap_or(path.into());
    let inside = |path: &Path| {
        writable.iter().any(|folder| {
            path.starts_with(folder) || path.starts_with(real(folder))
        })
    };
    let mut found = vec![home.to_owned()];
    if inside(&real(home)) {
        return found;
    }
    if inside(home) {
        return Vec::new();
    }
    let mut folders = vec![home.to_owned()];
    while let Some(folder) = folders.pop() {
        if inside(&real(&folder)) {
            continue;
        }
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                folders.push(entry.path());
            } else if kind.is_symlink()
                && let Ok(real) = dunce::canonicalize(entry.path())
                && !found.iter().any(|known| real.starts_with(known))
            {
                if real.is_dir() {
                    folders.push(real.clone());
                }
                found.push(real);
            }
        }
    }
    found
}

pub async fn setup_minecraft_command(
    minecraft: MinecraftCommand,
) -> Result<SandboxCommand> {
    ensure!(
        !minecraft.private_dir.as_os_str().is_empty(),
        "a sandbox needs a private directory"
    );
    let Ok(instance_path) = minecraft.instance_path.canonicalize() else {
        return Err(anyhow::anyhow!(
            "Instance path could not be canonicalized"
        ));
    };

    let java_path = {
        #[cfg(unix)]
        {
            minecraft.jre_path.join("bin").join("java")
        }
        #[cfg(windows)]
        {
            // `javaw.exe` shows an error in a window, and waits until somebody closes it. Only Discord
            // knows Minecraft by that name. The drivers of NVIDIA and AMD look at the command line.
            minecraft.jre_path.join("bin").join("java.exe")
        }
    };

    let persistent_environment = PERSISTENT_ENVIRONMENT
        .iter()
        .map(|(variable, folder)| {
            (*variable, minecraft.private_dir.join(folder))
        })
        .collect::<Vec<_>>();

    let skins_path = minecraft.assets_path.join("skins");
    let mut classpath = minecraft.classpath;
    let mut shared_read_only_paths =
        vec![minecraft.natives_path.clone(), minecraft.assets_path];

    shared_read_only_paths.extend(classpath.clone());

    let mut args = minecraft.jvm_args;
    args.extend([
        jvm_path_argument(
            JAVA_LIBRARY_PATH_JVM_ARGUMENT,
            "=",
            &minecraft.natives_path,
        )
        .into(),
        #[cfg(target_os = "linux")]
        OsString::from(format!("{JNA_TMPDIR_JVM_ARGUMENT}=/tmp")).into(),
        #[cfg(target_os = "linux")]
        OsString::from(format!(
            "{LWJGL_LIBRARY_EXTRACT_PATH_JVM_ARGUMENT}=/tmp"
        ))
        .into(),
        #[cfg(target_os = "linux")]
        OsString::from(format!("{NETTY_NATIVE_WORKDIR_JVM_ARGUMENT}=/tmp"))
            .into(),
    ]);

    #[cfg(unix)]
    args.push(
        jvm_path_argument(
            USER_HOME_JVM_ARGUMENT,
            "=",
            &minecraft.private_dir.join("home"),
        )
        .into(),
    );

    if let Some(java_agent) = minecraft.java_agent.clone() {
        args.push(
            jvm_path_argument(JAVA_AGENT_JVM_ARGUMENT, ":", &java_agent).into(),
        );
        shared_read_only_paths.push(java_agent);
    }

    if let Some(logging_config) = minecraft.logging_config {
        ensure!(
            logging_config.argument.contains("${path}"),
            "logging configuration argument must contain a `${{path}}` placeholder"
        );
        shared_read_only_paths.push(logging_config.path.clone());
        args.push(
            replace_path_placeholder(
                &logging_config.argument,
                &logging_config.path,
            )
            .into(),
        );
    }

    let mut local_programs = minecraft.local_programs;
    let mut secret_options = minecraft.secret_jvm_args;
    // Without a sandbox it has what reads the secrets too
    let mut sandbox_agent = None;
    if let Some(launcher_files_dir) = minecraft.launcher_files_dir.clone() {
        let path = tokio::task::spawn_blocking(move || {
            create_sandbox_agent(&launcher_files_dir)
        })
        .await??;
        classpath.push(path.clone());
        shared_read_only_paths.push(path.clone());
        sandbox_agent = Some(path);
    }
    // Setup sandbox java agent
    if let Some(child) = &minecraft.sandbox_api_child {
        let sandbox_agent_path = sandbox_agent
            .context("launcher_files_dir must be set to use the sandbox API")?;
        args.push(
            jvm_path_argument(
                JAVA_AGENT_JVM_ARGUMENT,
                ":",
                &sandbox_agent_path,
            )
            .into(),
        );

        child.set_requests(minecraft.rules.requests.clone());
        let address = local_programs.allow(child.get_address());
        args.extend(
            child.get_jvm_arguments(address).into_iter().map(Into::into),
        );
        let secrets = child.get_secret_jvm_arguments(address);
        secret_options.extend(secrets.into_iter().map(Into::into));
    }

    args.push(CLASSPATH_JVM_ARGUMENT.into());
    args.push(std::env::join_paths(&classpath)?.into());
    let java_main_args = 1 + minecraft.main_class_args.len();
    args.push(minecraft.main_class);
    args.extend(minecraft.main_class_args);

    let mut ensure_dirs_exist = vec![skins_path.clone()];
    ensure_dirs_exist
        .extend(persistent_environment.iter().map(|(_, dir)| dir.clone()));

    let mut extra_environment = minecraft.extra_environment;
    extra_environment.extend([
        ("INSIDE_MODRINTH_SANDBOX".into(), "1".into()),
        ("JAVA_HOME".into(), minecraft.jre_path.clone().into()),
    ]);
    extra_environment.extend(
        persistent_environment
            .into_iter()
            .map(|(variable, dir)| (variable.into(), dir.into())),
    );

    let mut read_write_paths = vec![
        // .minecraft dir
        instance_path.clone(),
        // .minecraft assets/skins; assets/ is shared among instances,
        // and so is the skin cache, but the game writes into the skin cache
        skins_path,
        minecraft.private_dir.clone(),
    ];

    // The sandbox can't write there, see below.
    let helper_dir = minecraft
        .launcher_files_dir
        .as_ref()
        .map(|dir| dir.join("sandbox-helper"))
        .unwrap_or_default();
    let secrets_dir = minecraft
        .launcher_files_dir
        .as_deref()
        .map(secrets_dir)
        .unwrap_or_default();
    let mut rules = minecraft.rules;
    if let Some(launcher_files_dir) = minecraft.launcher_files_dir {
        rules.never.push(PathRule::HardBlock(secrets_dir.clone()));
        let rule = PathRule::HardBlockWrite(launcher_files_dir);
        // Check built-in read_write_paths (not minecraft.read_write_paths).
        // Downgrading these to read-only would break the game, so we
        // error instead
        let launcher_files = PathRules::new([rule.clone()]);
        for path in &read_write_paths {
            ensure!(
                !matches!(
                    launcher_files.calculate_bind_permission(path),
                    Ok(PathPermission::ReadOnly)
                ),
                "launcher_files_dir must not overlap with {path:?}, since the game can write to it"
            );
        }
        rules.never.push(rule);
    }
    let resolved_rules = PathRules::new(rules.path_rules());
    shared_read_only_paths.extend(minecraft.shared_read_only_paths);
    let mut read_only_paths = Vec::new();
    for path in minecraft.read_only_paths {
        match resolved_rules.calculate_bind_permission(&path) {
            Ok(_) => read_only_paths.push(path),
            Err(err) => tracing::warn!("ignoring read-only path: {err:#}"),
        }
    }
    for path in minecraft.read_write_paths {
        match resolved_rules.calculate_bind_permission(&path) {
            Ok(PathPermission::ReadOnly) => {
                tracing::warn!("only granting read access to {path:?}");
                read_only_paths.push(path);
            }
            Ok(PathPermission::ReadWrite) => read_write_paths.push(path),
            Err(err) => tracing::warn!("ignoring read-write path: {err:#}"),
        }
    }

    shared_read_only_paths
        .extend(java_folders(&minecraft.jre_path, &read_write_paths));

    let mut on_start: Vec<Box<dyn FnOnce(&mut SandboxChild) + Send + Sync>> =
        Vec::new();
    let mut on_finish: Vec<Box<dyn FnOnce() + Send + Sync>> = Vec::new();
    if let Some(sandbox_api_child) = minecraft.sandbox_api_child {
        // Register handle
        on_start.push(Box::new({
            let sandbox_api_child = sandbox_api_child.clone();
            move |child| {
                sandbox_api_child
                    .set_sandbox_handle(child.get_sandbox_handle());
                if let Some(saved) = &mut child.saved {
                    saved.api = sandbox_api_child.save();
                }
            }
        }));

        // Keep sandbox api child alive until process dies
        on_finish.push(Box::new(move || {
            std::mem::drop(sandbox_api_child);
        }));
    }

    shared_read_only_paths.sort_unstable();
    shared_read_only_paths.dedup();
    read_only_paths.sort_unstable();
    read_only_paths.dedup();
    read_write_paths.sort_unstable();
    read_write_paths.dedup();

    Ok(SandboxCommand {
        executable: java_path,
        args,
        ensure_dirs_exist,
        read_only_paths,
        shared_read_only_paths,
        read_write_paths,
        private_dir: minecraft.private_dir,
        helper_dir,
        // Its services trust programs on this computer more than a mod
        closed_programs: vec![std::env::current_exe()?],
        rules,
        working_directory: Some(instance_path),
        extra_environment,
        local_programs,
        is_jvm: true,
        java_main_args,
        secret_options,
        secrets_dir,
        die_with_parent: minecraft.die_with_parent,
        memory_limit: None,
        stdin: minecraft.stdin,
        stdout: minecraft.stdout,
        stderr: minecraft.stderr,
        label: minecraft.label,
        may_elevate: true,
        must_reach: Vec::new(),
        keep_access: Vec::new(),
        repair: None,
        app_container_name: minecraft.app_container_name,
        app_container_description: "Sandbox for Minecraft".into(),
        on_start,
        on_finish,
    })
}

/// See [`SandboxCommand::secrets_dir`].
fn secrets_dir(launcher_files_dir: &Path) -> PathBuf {
    launcher_files_dir.join("secrets")
}

/// Deletes the secrets of games that never got to read them, because this program or the computer ended
/// while they started. For when it starts again, before it starts a game.
pub fn forget_secrets(launcher_files_dir: &Path) -> std::io::Result<()> {
    match fs::remove_dir_all(secrets_dir(launcher_files_dir)) {
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(()),
        removed => removed,
    }
}

/// Writes the Java agent that lets Java and Minecraft work inside a sandbox.
pub(crate) fn create_sandbox_agent(dir: &Path) -> Result<PathBuf> {
    const BYTES: &[u8] =
        include_bytes!(concat!(env!("OUT_DIR"), "/SandboxAgent.jar"));
    create_launcher_jar(dir, "ModrinthSandboxAgent", BYTES)
}

/// Writes a JAR that's used to launch the game, unless it already exists, and returns
/// its path. A game that can write to the directory must be the only one that uses it.
///
/// This also attempts to remove other versions of the JAR that haven't been used
/// recently.
#[expect(
    clippy::disallowed_methods,
    reason = "it gets its name only once it is whole"
)]
pub fn create_launcher_jar(
    dir: &Path,
    name: &str,
    bytes: &[u8],
) -> Result<PathBuf> {
    let hash_bytes = Sha1::digest(bytes);
    let prefix = format!("{name}-");
    let path = dir.join(format!("{prefix}{}.jar", hex::encode(hash_bytes)));

    fs::create_dir_all(dir)
        .with_context(|| format!("creating {}", dir.display()))?;

    if let Err(err) = remove_old_launcher_jars(dir, &prefix, &path) {
        tracing::warn!("failed to remove old jars from {dir:?}: {err}");
    }

    // Check that file exists and checksum matches
    if !check_sha1_hash(&path, &hash_bytes)? {
        let mut temp = path.clone();
        temp.add_extension(format!("{}", rand::rng().next_u32()));
        temp.add_extension("new");

        let mut temp_file = fs::File::create(&temp)?;

        temp_file.write_all(bytes)?;
        temp_file.flush()?;
        temp_file.sync_all()?;

        drop(temp_file);

        if let Err(err) = fs::rename(&temp, &path) {
            _ = fs::remove_file(&temp);
            // It may have been created by another launch at the same time
            if !check_sha1_hash(&path, &hash_bytes)? {
                return Err(err.into());
            }
        }
    }

    if let Err(err) = update_access_time(&path) {
        tracing::warn!("failed to update access time of {path:?}: {err}");
    }
    Ok(path)
}

fn update_access_time(path: &Path) -> std::io::Result<()> {
    fs::File::options()
        .write(true)
        .open(path)?
        .set_times(fs::FileTimes::new().set_accessed(SystemTime::now()))
}

fn remove_old_launcher_jars(
    dir: &Path,
    prefix: &str,
    current: &Path,
) -> std::io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if path == current
            || !entry
                .file_name()
                .as_encoded_bytes()
                .starts_with(prefix.as_bytes())
        {
            continue;
        }

        let result = fs::symlink_metadata(&path).and_then(|metadata| {
            let last_used =
                [metadata.accessed(), metadata.modified(), metadata.created()]
                    .into_iter()
                    .map(|time| time.unwrap_or(SystemTime::UNIX_EPOCH))
                    .fold(SystemTime::UNIX_EPOCH, SystemTime::max);
            let is_old = last_used
                .elapsed()
                .is_ok_and(|age| age > MAX_LAUNCHER_JAR_AGE);
            if metadata.is_file() && is_old {
                fs::remove_file(&path)?;
            }
            Ok(())
        });
        if let Err(err) = result {
            tracing::warn!("failed to remove old jar {path:?}: {err}");
        }
    }
    Ok(())
}

fn check_sha1_hash(path: &Path, expected_hash: &[u8]) -> anyhow::Result<bool> {
    let contents = match fs::read(path) {
        Err(err) if err.kind() == ErrorKind::NotFound => {
            return Ok(false);
        }
        result => {
            result.with_context(|| format!("reading {}", path.display()))?
        }
    };

    Ok(expected_hash == &*Sha1::digest(&contents))
}

fn jvm_path_argument(argument: &str, separator: &str, path: &Path) -> OsString {
    let mut result = OsString::from(argument);
    result.push(separator);
    result.push(path);
    result
}

fn replace_path_placeholder(argument: &str, path: &Path) -> OsString {
    let (prefix, suffix) = argument
        .split_once("${path}")
        .expect("logging argument placeholder was validated");
    let mut result = OsString::from(prefix);
    result.push(path);
    result.push(suffix);
    result
}

#[cfg(all(test, unix))]
mod tests {
    use std::os::unix::fs::symlink;

    use super::*;

    #[test]
    fn a_java_has_what_it_links_to() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let (java, etc) = (root.join("java"), root.join("etc"));
        std::fs::create_dir_all(java.join("lib/security")).unwrap();
        std::fs::create_dir_all(etc.join("conf")).unwrap();
        let [settings, certificates] =
            ["java.security", "cacerts"].map(|file| etc.join(file));
        for file in [&settings, &certificates, &java.join("LICENSE")] {
            std::fs::write(file, "").unwrap();
        }
        symlink(etc.join("conf"), java.join("conf")).unwrap();
        symlink(&settings, etc.join("conf/java.security")).unwrap();
        symlink(&certificates, java.join("lib/security/cacerts")).unwrap();
        symlink(java.join("LICENSE"), java.join("lib/LICENSE")).unwrap();
        symlink(root.join("gone"), java.join("lib/gone")).unwrap();

        let mut found = java_folders(&java, &[root.join("instance")]);
        found.sort();
        assert_eq!(
            found,
            [certificates, etc.join("conf"), settings, java.clone()]
        );

        // What a mod can change, also by another name.
        let link = dir.path().join("link");
        symlink(&root, &link).unwrap();
        for writable in [&root, &link] {
            let writable = [writable.clone()];
            assert_eq!(java_folders(&java, &writable), [&*java]);
        }
        // A folder of Java that a mod may write, while the rest of it is not theirs.
        let found = java_folders(&java, &[java.join("lib")]);
        assert_eq!(found.len(), 3, "{found:?}");
        assert!(!found.contains(&etc.join("cacerts")));
        let instance = root.join("instance");
        std::fs::create_dir(&instance).unwrap();
        symlink(&java, instance.join("java")).unwrap();
        let found = java_folders(&instance.join("java"), &[instance]);
        assert!(found.is_empty());
    }
}
