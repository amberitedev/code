//! Preparing a server to start: its folder, `eula.txt`, its address in `server.properties`, Java,
//! and the command line: the engine's command for the server, after Core's own JVM flags.

use std::{
    collections::BTreeSet,
    io::{self, Read},
    net::IpAddr,
    path::{Path, PathBuf},
};

use color_eyre::eyre::{Result, eyre};
use copal_files::{Folder, patient};
use engine::{Engine, games::JavaProgress, server::ServerCommand};
pub use instances::server_files::property_key;

use super::{java::Launch, platform::Platform, server_rows::ServerRow};
use crate::daemon::paths::Paths;

/// Why a server cannot start yet.
#[derive(Debug, thiserror::Error)]
pub enum NotReady {
    #[error("nothing is installed on this server yet")]
    NotInstalled,
}

/// Everything needed to start `server`. Writes `eula.txt` and the address first.
/// `local_only` is `Config::local_only`.
pub async fn prepare(
    paths: &Paths,
    engine: &Engine,
    server: &ServerRow,
    platform: Option<&Platform>,
    local_only: Option<IpAddr>,
) -> Result<Launch> {
    platform.ok_or(NotReady::NotInstalled)?;

    let dir = paths.server(&server.id);
    std::fs::create_dir_all(&dir)?;
    write_server_file(
        &dir.join("eula.txt"),
        b"eula=true
",
    )?;
    set_address(&dir, server.port, local_only)?;

    let command = engine::server::server_command(engine, &server.id)
        .await
        .map_err(|error| eyre!("{error:#}"))?;
    let java = java_for(engine, server, &command).await?;
    Ok(launch(server, java, command, warnings(&dir, server.port)))
}

/// What the server runs: `java`, Core's flags, then the engine's arguments, in the engine's
/// folder.
fn launch(
    server: &ServerRow,
    java: PathBuf,
    command: ServerCommand,
    warnings: Vec<String>,
) -> Launch {
    Launch {
        id: server.id.clone(),
        java,
        args: args(server, command.args),
        dir: command.cwd,
        memory_limit_mb: memory_limit(server.memory_mb),
        never_listen: BTreeSet::new(),
        warnings,
    }
}

/// What will not work once the server in `dir` runs, for its console.
fn warnings(dir: &Path, port: i64) -> Vec<String> {
    let mut warnings = Vec::new();
    for (name, folder) in worlds_elsewhere(dir) {
        warnings.push(format!(
            "The folder {name} is really {}. A server can only use files in its own folder, so it cannot open that world. Move the world into the server's folder.",
            folder.display()
        ));
    }
    #[cfg(windows)]
    if u16::try_from(port).is_ok_and(|port| !super::here::is_free(port)) {
        warnings.push(format!(
            "Another program uses 127.0.0.1:{port}, so nobody on this computer can join until it ends. Others can."
        ));
    }
    #[cfg(not(windows))]
    let _ = port;
    warnings
}

/// The worlds of the server in `dir` that are a link to somewhere else, such as a bigger disk, and
/// where they are.
fn worlds_elsewhere(dir: &Path) -> Vec<(String, PathBuf)> {
    let level = super::properties::read(dir)
        .ok()
        .and_then(|mut properties| properties.remove("level-name"))
        .filter(|level| !level.trim().is_empty())
        .unwrap_or_else(|| "world".to_owned());
    let Ok(own) = dunce::canonicalize(dir) else {
        return Vec::new();
    };
    ["", "_nether", "_the_end"]
        .into_iter()
        .filter_map(|dimension| {
            let name = format!("{level}{dimension}");
            let folder = dunce::canonicalize(dir.join(&name)).ok()?;
            (!folder.starts_with(&own)).then_some((name, folder))
        })
        .collect()
}

/// The arguments after `java`: the heap, the server's JVM flags (or the tuned ones), then
/// `server_args`, which the loader starts from.
pub fn args(server: &ServerRow, server_args: Vec<String>) -> Vec<String> {
    let mut args = super::memory::jvm(server.memory_mb);
    if let Some(flags) = &server.jvm_flags {
        super::memory::use_flags(&mut args, flags.clone());
    }
    args.extend(server_args);
    args
}

/// The Java `server` runs: its custom path, the engine's Java of the major its owner chose, or
/// the one its Minecraft version needs, which the engine chose for `command`.
async fn java_for(
    engine: &Engine,
    server: &ServerRow,
    command: &ServerCommand,
) -> Result<PathBuf> {
    if let Some(path) = &server.java_path {
        return Ok(PathBuf::from(path));
    }
    let Some(major) = server.java_version else {
        return Ok(command.java.clone());
    };
    let major = u32::try_from(major)?;
    let java = engine
        .games
        .java(major, JavaProgress::Hidden)
        .await
        .map_err(|error| eyre!("{error:#}"))?;
    Ok(PathBuf::from(java.path))
}

/// The Java major `server` runs `game_version` on: the one the owner chose, or the one the
/// Minecraft version needs.
pub async fn java_major(
    engine: &Engine,
    server: &ServerRow,
    game_version: &str,
) -> Result<u32> {
    if let Some(major) = server.java_version {
        return Ok(u32::try_from(major)?);
    }
    engine
        .games
        .java_major(game_version)
        .await
        .map_err(|error| eyre!("{error:#}"))
}

/// The command line as people read it: `java` and the arguments, quoted where needed.
pub fn invocation(args: &[String]) -> String {
    std::iter::once("java")
        .chain(args.iter().map(String::as_str))
        .map(|arg| {
            if arg.contains(char::is_whitespace) {
                format!("\"{arg}\"")
            } else {
                arg.to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// The most memory it gets on Windows: the heap, plus room for what Java keeps outside it.
pub fn memory_limit(heap_mb: i64) -> u64 {
    let heap = heap_mb.max(0) as u64;
    heap + (heap / 2).max(1024)
}

/// Set `server-port` in `server.properties`, and `server-ip` for a local-only Core so Minecraft
/// listens on loopback too. Every other line stays, otherwise the owner's `server-ip` included. On
/// Windows 127.0.0.1 is where Core listens for the server, so there Minecraft gets another address of
/// this computer (see `here`).
fn set_address(
    dir: &Path,
    port: i64,
    local_only: Option<IpAddr>,
) -> io::Result<()> {
    let path = dir.join("server.properties");
    let text = match read_server_file(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(error),
    };
    #[cfg(windows)]
    let local_only = {
        let owners = super::properties::values(&text)
            .remove("server-ip")
            .and_then(|ip| ip.trim().parse().ok());
        local_only.or(owners).filter(|ip| {
            local_only.is_some()
                || *ip == IpAddr::V4(std::net::Ipv4Addr::LOCALHOST)
        })
    }
    .map(|_| IpAddr::V4(super::here::MINECRAFT));
    let ours = |key: &str| {
        key == "server-port" || (key == "server-ip" && local_only.is_some())
    };
    let mut lines: Vec<String> = text
        .lines()
        .filter(|line| !property_key(line).is_some_and(ours))
        .map(str::to_owned)
        .collect();
    lines.push(format!("server-port={port}"));
    if let Some(ip) = local_only {
        lines.push(format!("server-ip={ip}"));
    }
    write_server_file(&path, format!("{}\n", lines.join("\n")).as_bytes())
}

/// Files in a server folder are written by mods too: never follow a link they planted, and
/// read at most 1 MB. Only for files directly in a folder Core made, such as the server folder
/// itself: a link in a folder above the file is not checked. One that is not UTF-8 is Latin-1, as
/// Minecraft before 1.20 writes `server.properties`. Its accents come as escapes, which every
/// version reads right once the file is written again.
pub fn read_server_file(path: &Path) -> io::Result<String> {
    let mut bytes = Vec::new();
    no_follow(std::fs::File::options().read(true))
        .open(path)
        .and_then(regular)?
        .take(1024 * 1024)
        .read_to_end(&mut bytes)?;
    Ok(server_file_text(bytes))
}

/// The text of a server file, whatever wrote it. Minecraft before 1.20 wrote Latin-1.
pub fn server_file_text(bytes: Vec<u8>) -> String {
    String::from_utf8(bytes).unwrap_or_else(|error| {
        let char = |&byte: &u8| match byte {
            0..=0x7f => char::from(byte).to_string(),
            _ => format!("\\u{byte:04x}"),
        };
        error.as_bytes().iter().map(char).collect()
    })
}

/// Create or replace a file in a server folder, whole: it is made beside the old one, then takes its
/// name, so neither a power cut nor a Minecraft that reads it meanwhile gets half of it. What a mod
/// planted there, such as a link, is replaced and never followed. Minecraft can write the new one
/// too. An error on Windows while another program keeps the old one open.
pub fn write_server_file(path: &Path, contents: &[u8]) -> io::Result<()> {
    let name = path.file_name().and_then(|name| name.to_str());
    let (Some(folder), Some(name)) = (path.parent(), name) else {
        return Err(io::ErrorKind::InvalidFilename.into());
    };
    let folder = Folder::open(folder)?;
    patient(name, || folder.write(name, &mut &contents[..]))?;
    Ok(())
}

fn no_follow(options: &mut std::fs::OpenOptions) -> &mut std::fs::OpenOptions {
    // O_NONBLOCK: opening a FIFO a mod planted returns at once instead of waiting forever,
    // and `regular` then refuses it. It changes nothing for a plain file.
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::custom_flags(
        options,
        nix::libc::O_NOFOLLOW | nix::libc::O_NONBLOCK,
    );
    #[cfg(windows)]
    std::os::windows::fs::OpenOptionsExt::custom_flags(
        options,
        windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT,
    );
    options
}

/// Refuse anything but a plain file, such as a link opened as itself.
fn regular(file: std::fs::File) -> io::Result<std::fs::File> {
    let meta = file.metadata()?;
    #[cfg(windows)]
    let link = std::os::windows::fs::MetadataExt::file_attributes(&meta)
        & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
        != 0;
    #[cfg(unix)]
    let link = false;
    if meta.is_file() && !link {
        Ok(file)
    } else {
        Err(io::Error::other("not a plain file"))
    }
}

#[cfg(test)]
mod tests {
    use std::net::Ipv4Addr;

    use super::*;

    #[test]
    fn the_port_replaces_only_its_own_line() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("server.properties"),
            "#Minecraft server properties\nmotd=Hi\nserver-port = 25565\nserver-portal=x\n",
        )
        .unwrap();
        set_address(dir.path(), 25570, None).unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.path().join("server.properties"))
                .unwrap(),
            "#Minecraft server properties\nmotd=Hi\nserver-portal=x\nserver-port=25570\n"
        );
    }

    #[test]
    fn a_local_only_core_owns_server_ip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("server.properties");
        std::fs::write(&path, "server-ip=10.0.0.5\nmotd=Hi\n").unwrap();
        set_address(dir.path(), 25570, None).unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "server-ip=10.0.0.5\nmotd=Hi\nserver-port=25570\n"
        );
        set_address(dir.path(), 25570, Some(Ipv4Addr::LOCALHOST.into()))
            .unwrap();
        let ip = if cfg!(windows) {
            "127.0.0.2"
        } else {
            "127.0.0.1"
        };
        let local = format!("motd=Hi\nserver-port=25570\nserver-ip={ip}\n");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), local);
        // As an owner can write it on a Core for everybody.
        let owners = "motd=Hi\nserver-ip=127.0.0.1\nserver-port=25570\n";
        std::fs::write(&path, owners).unwrap();
        set_address(dir.path(), 25570, None).unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            if cfg!(windows) { &local } else { owners }
        );
    }

    #[test]
    fn a_latin_1_server_properties_is_read_and_changed() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("server.properties");
        std::fs::write(&path, b"motd=\xe9 and more\nserver-port=1\n").unwrap();
        set_address(dir.path(), 25565, None).unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "motd=\\u00e9 and more\nserver-port=25565\n"
        );
        write_server_file(&path, b"short").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"short");
    }

    #[cfg(unix)]
    #[test]
    fn what_core_writes_minecraft_can_change() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ops.json");
        // As Core's umask leaves it.
        std::fs::write(&path, "[]").unwrap();
        let set = |mode| {
            std::fs::set_permissions(
                &path,
                std::fs::Permissions::from_mode(mode),
            )
        };
        set(0o640).unwrap();
        write_server_file(&path, b"[]\n").unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o660);
    }

    #[cfg(unix)]
    #[test]
    fn what_a_mod_planted_is_replaced_and_never_followed() {
        let dir = tempfile::tempdir().unwrap();
        let [secret, link, name, pipe] =
            ["db", "eula.txt", "ops.json", "whitelist.json"]
                .map(|file| dir.path().join(file));
        std::fs::write(&secret, "secret").unwrap();
        std::os::unix::fs::symlink(&secret, &link).unwrap();
        std::fs::hard_link(&secret, &name).unwrap();
        let mode = nix::sys::stat::Mode::from_bits_truncate(0o600);
        nix::unistd::mkfifo(&pipe, mode).unwrap();

        for planted in [link, name, pipe] {
            write_server_file(&planted, b"[]").unwrap();
            assert_eq!(read_server_file(&planted).unwrap(), "[]");
        }
        assert_eq!(std::fs::read_to_string(&secret).unwrap(), "secret");
    }

    #[cfg(unix)]
    #[test]
    fn a_planted_fifo_is_not_read() {
        let dir = tempfile::tempdir().unwrap();
        nix::unistd::mkfifo(
            &dir.path().join("server.properties"),
            nix::sys::stat::Mode::from_bits_truncate(0o600),
        )
        .unwrap();
        assert!(set_address(dir.path(), 25565, None).is_err());
    }

    #[test]
    fn a_server_runs_the_engines_command_after_cores_flags() {
        let server = ServerRow {
            id: "a".into(),
            name: "A".into(),
            created_at: 0,
            port: 25565,
            memory_mb: 2048,
            jvm_flags: None,
            java_path: None,
            java_version: None,
        };
        let core_flags = |flags: &[&str]| {
            let mut args = vec!["-Xms512M".to_owned(), "-Xmx2048M".to_owned()];
            args.extend(flags.iter().map(|flag| (*flag).to_owned()));
            args
        };
        let vanilla = ["-jar", "/meta/versions/1.21.1/server.jar", "--nogui"];
        let fabric = [
            "-cp",
            "/meta/versions/1.21.1/server.jar:/meta/libraries/a.jar",
            "net.fabricmc.loader.impl.launch.knot.KnotServer",
            "--nogui",
        ];
        for (server_args, flags) in [
            (&vanilla[..], None),
            (&fabric[..], Some(vec!["-XX:+UseZGC".to_owned()])),
        ] {
            let command = ServerCommand {
                java: "/meta/java_versions/zulu21/bin/java".into(),
                args: server_args.iter().map(|arg| (*arg).to_owned()).collect(),
                cwd: "/data/servers/a".into(),
            };
            let server = ServerRow {
                jvm_flags: flags.clone(),
                ..server.clone()
            };
            let launch = launch(
                &server,
                command.java.clone(),
                command.clone(),
                Vec::new(),
            );
            let mut expected = match flags {
                Some(_) => core_flags(&["-XX:+UseZGC"]),
                None => core_flags(&super::super::memory::TUNED_FLAGS),
            };
            expected.extend(command.args);
            assert_eq!(launch.java, command.java);
            assert_eq!(launch.args, expected);
            assert_eq!(launch.dir, command.cwd);
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_world_on_another_disk_is_named() {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let [server, disk] = ["server", "disk"].map(|name| root.join(name));
        for folder in [&server.join("moved"), &server.join("games"), &disk] {
            std::fs::create_dir_all(folder).unwrap();
        }
        std::fs::write(server.join("server.properties"), "level-name=games\n")
            .unwrap();
        let link = |to: &Path, name: &str| {
            std::os::unix::fs::symlink(to, server.join(name)).unwrap();
        };
        link(&server.join("moved"), "games_nether");
        link(&disk, "games_the_end");
        assert_eq!(
            worlds_elsewhere(&server),
            [("games_the_end".to_owned(), disk)]
        );
    }

    #[test]
    fn the_memory_cap_leaves_room_outside_the_heap() {
        assert_eq!(memory_limit(2048), 3072);
        assert_eq!(memory_limit(8192), 12288);
    }
}
