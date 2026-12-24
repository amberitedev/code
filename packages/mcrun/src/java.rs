//! Finds the Java on this computer and installs one where it is missing.

use std::{
    collections::HashSet,
    env,
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::Duration,
};

use serde::Deserialize;
use sha2::{Digest, Sha256};
use ureq::{
    Agent,
    tls::{RootCerts, TlsConfig},
};

use crate::{Error, Result};

const PROGRAM: &str = if cfg!(windows) { "java.exe" } else { "java" };

/// Next to the folder of a Java that is still being unpacked or removed, or was when the computer
/// went off.
fn incomplete(home: &Path) -> PathBuf {
    let mut marker = home.as_os_str().to_owned();
    marker.push(".incomplete");
    marker.into()
}

/// Down to `Contents/Home` in a Java for macOS.
const JAVA_DEPTH: u32 = 2;
/// The same, in the folder its archive holds, for the versions that have one more in between.
const INSTALLED_DEPTH: u32 = JAVA_DEPTH + 2;

/// A Java that works.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Java {
    /// The program itself, for [`Start::new`](crate::Start::new).
    pub path: PathBuf,
    /// What Minecraft asks for, such as 8 or 21.
    pub major: u32,
    /// Such as `1.8.0_514` or `21.0.13`.
    pub version: String,
    /// Such as `amd64` or `aarch64`.
    pub arch: String,
}

impl Java {
    /// Runs the Java at `path`, the program or the folder it is installed in, to see what it is.
    pub fn check(path: &Path) -> Result<Self> {
        Self::check_within(path, JAVA_DEPTH)
    }

    fn check_within(path: &Path, depth: u32) -> Result<Self> {
        let not_java = |reason: String| Error::NotJava {
            path: path.to_owned(),
            reason,
        };
        let program = if path.is_dir() {
            program_in(path, depth)
                .ok_or_else(|| not_java("it has no bin/java".to_owned()))?
        } else {
            path.to_owned()
        };
        let mut command = Command::new(&program);
        command
            .args(["-XshowSettings:properties", "-version"])
            .stdin(Stdio::null());
        // Meant for the programs somebody runs, and enough to make this one fail.
        for options in
            ["_JAVA_OPTIONS", "JAVA_TOOL_OPTIONS", "JDK_JAVA_OPTIONS"]
        {
            command.env_remove(options);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(
                windows_sys::Win32::System::Threading::CREATE_NO_WINDOW,
            );
        }
        let output = command
            .output()
            .map_err(|error| not_java(error.to_string()))?;
        let answer = String::from_utf8_lossy(&output.stderr);
        let property = |name: &str| {
            answer
                .lines()
                .filter_map(|line| line.trim().split_once(" = "))
                .find_map(|(key, value)| {
                    (key == name).then(|| value.to_owned())
                })
        };
        // `1.8` up to Java 8, then `9`.
        let major = property("java.specification.version")
            .and_then(|version| version.trim_start_matches("1.").parse().ok());
        match (major, property("java.version"), property("os.arch")) {
            (Some(major), Some(version), Some(arch))
                if output.status.success() =>
            {
                Ok(Self {
                    path: program,
                    major,
                    version,
                    arch,
                })
            }
            _ => Err(not_java(format!(
                "it ended with {}: {}",
                output.status,
                answer.trim().chars().take(500).collect::<String>()
            ))),
        }
    }

    /// Every working Java on this computer, each once. `installed` is the folder given to
    /// [`Java::install`]; those come first.
    pub fn find(installed: &Path) -> Vec<Self> {
        let mut programs: Vec<PathBuf> = folders_in(installed)
            .filter(|folder| !incomplete(folder).exists())
            .filter_map(|folder| program_in(&folder, INSTALLED_DEPTH))
            .collect();
        let homes = env::var_os("JAVA_HOME").map(PathBuf::from).into_iter();
        let homes = homes
            .chain(
                usual_folders()
                    .into_iter()
                    .flat_map(|folder| folders_in(&folder)),
            )
            .chain(registered_homes());
        programs.extend(homes.filter_map(|home| program_in(&home, JAVA_DEPTH)));
        // Last, as these may be links to one of the others.
        let path = env::var_os("PATH").unwrap_or_default();
        programs
            .extend(env::split_paths(&path).map(|folder| folder.join(PROGRAM)));
        // This one only asks the user to install Java when there is none.
        programs.retain(|program| {
            !cfg!(target_os = "macos") || program != "/usr/bin/java"
        });

        let mut seen = HashSet::new();
        programs.retain(|program| {
            fs::canonicalize(program).is_ok_and(|real| seen.insert(real))
        });
        let mut found = Vec::new();
        // A few at a time, as each starts a Java.
        for programs in programs.chunks(8) {
            thread::scope(|scope| {
                #[expect(
                    clippy::needless_collect,
                    reason = "it starts them all before waiting for the first"
                )]
                let checks: Vec<_> = programs
                    .iter()
                    .map(|program| scope.spawn(|| Self::check(program)))
                    .collect();
                found.extend(
                    checks
                        .into_iter()
                        .filter_map(|check| check.join().ok()?.ok()),
                );
            });
        }
        found
    }

    /// Installs the newest update of Java `major` in a folder of its own inside `folder`, or
    /// returns the one already there. Asks [Azul](https://www.azul.com) either way, so look with
    /// [`Java::find`] first. Earlier updates stay. `progress` gets the bytes downloaded so far and in total.
    pub fn install(
        major: u32,
        folder: &Path,
        mut progress: impl FnMut(u64, u64),
    ) -> Result<Self> {
        let web = web();
        let package = Package::newest(&web, major)?;
        let version: Vec<_> =
            package.java_version.iter().map(u32::to_string).collect();
        let home = folder.join(format!("java-{}", version.join(".")));
        let incomplete = incomplete(&home);

        fs::create_dir_all(folder)?;
        // A second install at the same time waits here, then returns what the first installed.
        let lock = File::create(folder.join(format!("java-{major}.lock")))?;
        lock.lock()?;
        // One that fails now may still run a server, so it is not replaced.
        if !incomplete.exists() && program_in(&home, INSTALLED_DEPTH).is_some()
        {
            return Self::check_within(&home, INSTALLED_DEPTH);
        }
        let archive = package.download(&web, &mut progress)?;
        File::create(&incomplete)?;
        if home.exists() {
            fs::remove_dir_all(&home)?;
        }
        let installed = fs::create_dir(&home)
            .and_then(|()| unpack(&archive, &home))
            .map_err(Error::from)
            .and_then(|()| Self::check_within(&home, INSTALLED_DEPTH))
            .and_then(|java| {
                fs::remove_file(&incomplete)?;
                Ok(java)
            });
        // Whatever stays behind keeps its mark.
        if installed.is_err() && fs::remove_dir_all(&home).is_ok() {
            let _ = fs::remove_file(&incomplete);
        }
        installed
    }
}

fn folders_in(folder: &Path) -> impl Iterator<Item = PathBuf> + use<> {
    let entries = fs::read_dir(folder).into_iter().flatten().flatten();
    entries
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
}

fn program_in(home: &Path, depth: u32) -> Option<PathBuf> {
    let program = home.join("bin").join(PROGRAM);
    if program.is_file() {
        return Some(program);
    }
    let deeper = depth.checked_sub(1)?;
    folders_in(home).find_map(|folder| program_in(&folder, deeper))
}

/// Folders that hold one folder per Java.
fn usual_folders() -> Vec<PathBuf> {
    let mut folders = Vec::new();
    if cfg!(windows) {
        let vendors = [
            "Java",
            "Eclipse Adoptium",
            "Zulu",
            "Microsoft",
            "Amazon Corretto",
            "BellSoft",
            "Semeru",
        ];
        for programs in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(programs) = env::var_os(programs).map(PathBuf::from) {
                folders.extend(vendors.map(|vendor| programs.join(vendor)));
            }
        }
    } else if cfg!(target_os = "macos") {
        folders.push("/Library/Java/JavaVirtualMachines".into());
    } else {
        folders.extend(
            [
                "/usr/lib/jvm",
                "/usr/lib64/jvm",
                "/usr/java",
                "/opt/jdks",
                "/opt",
            ]
            .map(PathBuf::from),
        );
    }
    if let Some(user) = env::home_dir() {
        // IntelliJ, macOS and SDKMAN.
        for folder in [
            ".jdks",
            "Library/Java/JavaVirtualMachines",
            ".sdkman/candidates/java",
        ] {
            folders.push(user.join(folder));
        }
    }
    folders
}

#[cfg(not(windows))]
fn registered_homes() -> Vec<PathBuf> {
    Vec::new()
}

/// Where installers say they put Java, for the ones that asked where to go.
#[cfg(windows)]
fn registered_homes() -> Vec<PathBuf> {
    use winreg::{
        RegKey,
        enums::{
            HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY,
        },
    };

    fn collect(key: &RegKey, depth: u32, homes: &mut Vec<PathBuf>) {
        for name in ["JavaHome", "InstallationPath", "Path"] {
            homes.extend(
                key.get_value::<String, _>(name).ok().map(PathBuf::from),
            );
        }
        if depth > 0 {
            for name in key.enum_keys().flatten() {
                if let Ok(key) = key.open_subkey(name) {
                    collect(&key, depth - 1, homes);
                }
            }
        }
    }

    let mut homes = Vec::new();
    for view in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
        for vendor in [
            r"SOFTWARE\JavaSoft",
            r"SOFTWARE\Eclipse Adoptium",
            r"SOFTWARE\Eclipse Foundation",
            r"SOFTWARE\Microsoft\JDK",
            r"SOFTWARE\Azul Systems",
        ] {
            let machine = RegKey::predef(HKEY_LOCAL_MACHINE);
            if let Ok(key) =
                machine.open_subkey_with_flags(vendor, KEY_READ | view)
            {
                // As in `Eclipse Adoptium\JDK\21.0.8.9\hotspot\MSI`.
                collect(&key, 4, &mut homes);
            }
        }
    }
    homes
}

fn web() -> Agent {
    // The computer's own certificates, as virus scanners and offices add theirs.
    let tls = TlsConfig::builder().root_certs(RootCerts::PlatformVerifier);
    Agent::config_builder()
        .https_only(true)
        .user_agent(concat!("mcrun/", env!("CARGO_PKG_VERSION")))
        .timeout_connect(Some(Duration::from_secs(30)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .timeout_recv_body(Some(Duration::from_mins(30)))
        .tls_config(tls.build())
        .build()
        .into()
}

#[derive(Deserialize)]
struct Package {
    download_url: String,
    java_version: Vec<u32>,
    sha256_hash: String,
    size: u64,
}

impl Package {
    fn newest(web: &Agent, major: u32) -> Result<Self> {
        let (os, archive) = match env::consts::OS {
            "windows" => ("windows", "zip"),
            "linux" => ("linux-glibc", "tar.gz"),
            os => (os, "tar.gz"),
        };
        let arch = match env::consts::ARCH {
            // The Minecraft versions for older Java have no ARM libraries for Windows.
            "aarch64" if cfg!(windows) && major < 17 => "x86_64",
            arch => arch,
        };
        // Everything but a compiler is enough, but Azul does not have that for every computer.
        for kind in ["jre", "jdk"] {
            let mut answer = web
                .get("https://api.azul.com/metadata/v1/zulu/packages")
                .query_pairs([
                    ("java_version", major.to_string().as_str()),
                    ("os", os),
                    ("arch", arch),
                    ("archive_type", archive),
                    ("java_package_type", kind),
                    ("javafx_bundled", "false"),
                    ("crac_supported", "false"),
                    ("release_status", "ga"),
                    ("availability_types", "CA"),
                    ("latest", "true"),
                    ("page_size", "1"),
                    ("include_fields", "sha256_hash,size"),
                ])
                .call()?;
            let packages: Vec<Self> = answer.body_mut().read_json()?;
            if let Some(package) = packages.into_iter().next() {
                return Ok(package);
            }
        }
        Err(Error::NoJava(major))
    }

    fn download(
        &self,
        web: &Agent,
        progress: &mut dyn FnMut(u64, u64),
    ) -> Result<Vec<u8>> {
        let answer = web.get(&self.download_url).call()?;
        let total = answer.body().content_length().unwrap_or(self.size);
        let mut body = answer.into_body().into_reader();
        let mut archive = Vec::new();
        let mut part = vec![0; 256 * 1024];
        loop {
            // Not `Error::Io`, which would look like a problem with the disk.
            let length = body
                .read(&mut part)
                .map_err(|error| Error::Download(error.to_string()))?;
            if length == 0 {
                break;
            }
            archive.extend_from_slice(&part[..length]);
            progress(archive.len() as u64, total);
        }
        let hash: String = Sha256::digest(&archive)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        if hash == self.sha256_hash {
            Ok(archive)
        } else {
            Err(Error::Download("the file arrived damaged".to_owned()))
        }
    }
}

/// Neither of these two writes outside `folder`, whatever the archive says.
#[cfg(windows)]
fn unpack(archive: &[u8], folder: &Path) -> std::io::Result<()> {
    zip::ZipArchive::new(std::io::Cursor::new(archive))?.extract(folder)?;
    Ok(())
}

#[cfg(unix)]
fn unpack(archive: &[u8], folder: &Path) -> std::io::Result<()> {
    tar::Archive::new(flate2::read::GzDecoder::new(archive)).unpack(folder)
}

#[cfg(test)]
mod tests {
    use std::{io::Write, net::TcpListener};

    use super::*;

    #[test]
    fn a_dropped_connection_is_a_failed_download() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let package = Package {
            download_url: format!("http://{}", server.local_addr().unwrap()),
            java_version: Vec::new(),
            sha256_hash: String::new(),
            size: 100,
        };
        thread::spawn(move || {
            let (mut connection, _) = server.accept().unwrap();
            let _ = connection.read(&mut [0; 4096]);
            let answer = b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nhalf";
            connection.write_all(answer).unwrap();
        });
        let web = Agent::config_builder().proxy(None).build().into();
        let error = package.download(&web, &mut |_, _| ()).unwrap_err();
        assert!(matches!(error, Error::Download(_)), "{error:?}");
    }
}
