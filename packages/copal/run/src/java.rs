//! Finds the Java on this computer and installs one where it is missing.

use std::{
    collections::HashSet,
    env,
    error::Error as _,
    fs::{self, File},
    future::ready,
    io,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};

use futures::{StreamExt, stream};
use reqwest::Client;
use rsfx::clock;
use rustls::{ClientConfig, crypto::ring};
use rustls_platform_verifier::BuilderVerifierExt;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::process::Command;

use crate::files::{blocking, lock};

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

/// How long the website may take to answer, and then between two parts of a Java.
const ANSWER_LIMIT: Duration = Duration::from_mins(1);
const PART_LIMIT: Duration = Duration::from_secs(30);
/// How long a Java may take to say what it is. On Windows a broken one can show an error and wait
/// for somebody to click it away.
const CHECK_LIMIT: Duration = Duration::from_mins(1);

#[derive(Debug, thiserror::Error)]
pub enum JavaError {
    #[error("{} is not a working Java: {reason}", path.display())]
    NotJava { path: PathBuf, reason: String },
    #[error("there is no Java {0} to download for this computer")]
    NoJava(u32),
    /// The connection or the website failed, so another try may work.
    #[error("could not download Java: {0}")]
    Download(String),
    #[error(transparent)]
    Io(#[from] io::Error),
}

impl From<reqwest::Error> for JavaError {
    /// With its causes, as by itself it only says that it could not send a request.
    fn from(error: reqwest::Error) -> Self {
        let mut text = error.to_string();
        let mut cause = error.source();
        while let Some(error) = cause {
            text = format!("{text}: {error}");
            cause = error.source();
        }
        Self::Download(text)
    }
}

type Result<T, E = JavaError> = std::result::Result<T, E>;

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
    /// Runs the Java at `path` to see what it is: the program, its `bin`, or the folder it is
    /// installed in. Never runs a program that is not `java`, `java.exe` or `javaw.exe`, or a link to one.
    pub async fn check(path: &Path) -> Result<Self> {
        Self::check_within(path, JAVA_DEPTH).await
    }

    async fn check_within(path: &Path, depth: u32) -> Result<Self> {
        let not_java = |reason: String| JavaError::NotJava {
            path: path.to_owned(),
            reason,
        };
        let given = path.to_owned();
        let (program, real) = blocking(move || {
            let program = if given.metadata()?.is_dir() {
                let inside = Some(given.join(PROGRAM));
                inside
                    .filter(|program| program.is_file())
                    .or_else(|| program_in(&given, depth))
                    .ok_or_else(|| io::Error::other("it has no bin/java"))?
            } else {
                given
            };
            let real = fs::canonicalize(&program);
            let real = real.unwrap_or_else(|_| program.clone());
            io::Result::Ok((program, real))
        })
        .await
        .map_err(|error| not_java(error.to_string()))?;
        // Somebody may have picked the installer of a Java. A link to one can have any name.
        let is_java = [&program, &real].into_iter().any(|path| {
            path.file_name().is_some_and(|name| {
                ["java", "java.exe", "javaw.exe"]
                    .iter()
                    .any(|java| name.eq_ignore_ascii_case(java))
            })
        });
        if !is_java {
            return Err(not_java("it is another program".to_owned()));
        }
        let mut command = Command::new(&program);
        command
            .args(["-XshowSettings:properties", "-version"])
            .stdin(Stdio::null())
            .kill_on_drop(true);
        // Meant for the programs somebody runs, and enough to make this one fail.
        for options in
            ["_JAVA_OPTIONS", "JAVA_TOOL_OPTIONS", "JDK_JAVA_OPTIONS"]
        {
            command.env_remove(options);
        }
        #[cfg(windows)]
        command.creation_flags(
            windows_sys::Win32::System::Threading::CREATE_NO_WINDOW,
        );
        let output = clock::timeout(CHECK_LIMIT, command.output())
            .await
            .map_err(|_| not_java("it did not answer".to_owned()))?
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
    pub async fn find(installed: &Path) -> Vec<Self> {
        let installed = installed.to_owned();
        let programs = blocking(move || programs(&installed)).await;
        stream::iter(programs)
            .map(|program| async move { Self::check(&program).await.ok() })
            // A few at a time, as each starts a Java.
            .buffered(8)
            .filter_map(ready)
            .collect()
            .await
    }

    /// Installs the newest update of Java `major` in a folder of its own inside `folder`, or
    /// returns the one already there. One that no longer works stays, as it may still run a server,
    /// and gets a new one beside it. Asks [Azul](https://www.azul.com) either way, so look with
    /// [`Java::find`] first. Earlier updates stay. `progress` gets the bytes downloaded so far and in total.
    pub async fn install(
        major: u32,
        folder: &Path,
        mut progress: impl FnMut(u64, u64),
    ) -> Result<Self> {
        let web = web()?;
        let package = Package::newest(&web, major).await?;
        let version: Vec<_> =
            package.java_version.iter().map(u32::to_string).collect();
        let name = format!("java-{}", version.join("."));
        let mut home = folder.join(&name);

        tokio::fs::create_dir_all(folder).await?;
        // A second install at the same time waits here, then returns what the first installed.
        let lock = lock(&folder.join(format!("java-{major}.lock"))).await?;
        for next in 2.. {
            let there = home.clone();
            let free = blocking(move || {
                !there.exists() || incomplete(&there).exists()
            });
            if free.await {
                break;
            }
            if let Ok(java) = Self::check_within(&home, INSTALLED_DEPTH).await {
                // Launchers start games with this one, and the check runs the other.
                let windowless = java.path.with_file_name("javaw.exe");
                if !cfg!(windows) || blocking(move || windowless.exists()).await
                {
                    return Ok(java);
                }
            }
            home = folder.join(format!("{name}-{next}"));
        }
        let archive = package.download(&web, &mut progress).await?;
        let new = home.clone();
        // With the lock, as this goes on when nobody waits for it any more.
        let (lock, unpacked) = blocking(move || {
            let unpacked = replace(&new, &archive);
            (lock, unpacked)
        })
        .await;
        let installed = match unpacked {
            Ok(()) => Self::check_within(&home, INSTALLED_DEPTH).await,
            Err(error) => Err(error.into()),
        };
        let works = installed.is_ok();
        let cleaned = blocking(move || {
            let _lock = lock;
            // Whatever stays behind keeps its mark.
            if works || fs::remove_dir_all(&home).is_ok() {
                fs::remove_file(incomplete(&home))?;
            }
            io::Result::Ok(())
        })
        .await;
        let java = installed?;
        cleaned?;
        Ok(java)
    }
}

/// Unpacks a Java in `home`, marked as incomplete, in the place of what is there.
#[expect(
    clippy::disallowed_methods,
    reason = "an empty file, which is there or not"
)]
fn replace(home: &Path, archive: &[u8]) -> io::Result<()> {
    File::create(incomplete(home))?;
    if home.exists() {
        fs::remove_dir_all(home)?;
    }
    fs::create_dir(home)?;
    unpack(archive, home)
}

/// Every Java that may work, each once.
fn programs(installed: &Path) -> Vec<PathBuf> {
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
    programs.extend(env::split_paths(&path).map(|folder| folder.join(PROGRAM)));
    // This one only asks the user to install Java when there is none.
    programs.retain(|program| {
        !cfg!(target_os = "macos") || program != "/usr/bin/java"
    });

    let mut seen = HashSet::new();
    programs.retain(|program| {
        fs::canonicalize(program).is_ok_and(|real| seen.insert(real))
    });
    programs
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

fn web() -> Result<Client> {
    let web = Client::builder()
        .https_only(true)
        .user_agent(concat!("copal-run/", env!("CARGO_PKG_VERSION")))
        .tls_backend_preconfigured(tls()?);
    Ok(web.build()?)
}

/// The computer's own certificates, as virus scanners and offices add theirs.
fn tls() -> io::Result<ClientConfig> {
    let provider = Arc::new(ring::default_provider());
    let tls = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .and_then(BuilderVerifierExt::with_platform_verifier)
        .map_err(io::Error::other)?;
    Ok(tls.with_no_client_auth())
}

async fn within<T>(
    limit: Duration,
    answer: impl Future<Output = Result<T>>,
) -> Result<T> {
    clock::timeout(limit, answer).await.unwrap_or_else(|_| {
        Err(JavaError::Download("it took too long".to_owned()))
    })
}

#[derive(Deserialize)]
struct Package {
    download_url: String,
    java_version: Vec<u32>,
    sha256_hash: String,
    size: u64,
}

impl Package {
    async fn newest(web: &Client, major: u32) -> Result<Self> {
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
            let request = web
                .get("https://api.azul.com/metadata/v1/zulu/packages")
                .query(&[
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
                ]);
            let packages: Vec<Self> = within(ANSWER_LIMIT, async {
                Ok(request.send().await?.error_for_status()?.json().await?)
            })
            .await?;
            if let Some(package) = packages.into_iter().next() {
                return Ok(package);
            }
        }
        Err(JavaError::NoJava(major))
    }

    async fn download(
        &self,
        web: &Client,
        progress: &mut impl FnMut(u64, u64),
    ) -> Result<Vec<u8>> {
        let request = web.get(&self.download_url);
        let mut answer = within(ANSWER_LIMIT, async {
            Ok(request.send().await?.error_for_status()?)
        })
        .await?;
        let total = answer.content_length().unwrap_or(self.size);
        let mut hash = Sha256::new();
        let mut archive = Vec::new();
        while let Some(part) =
            within(PART_LIMIT, async { Ok(answer.chunk().await?) }).await?
        {
            hash.update(&part);
            archive.extend_from_slice(&part);
            progress(archive.len() as u64, total);
        }
        let hash: String = hash
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        if hash == self.sha256_hash {
            Ok(archive)
        } else {
            Err(JavaError::Download("the file arrived damaged".to_owned()))
        }
    }
}

/// Neither of these two writes outside `folder`, whatever the archive says.
#[cfg(windows)]
fn unpack(archive: &[u8], folder: &Path) -> io::Result<()> {
    zip::ZipArchive::new(io::Cursor::new(archive))?.extract(folder)?;
    Ok(())
}

#[cfg(unix)]
fn unpack(archive: &[u8], folder: &Path) -> io::Result<()> {
    tar::Archive::new(flate2::read::GzDecoder::new(archive)).unpack(folder)
}

#[cfg(test)]
mod tests {
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    use super::*;

    /// Downloads from a website that sends half of a file, and then hangs or is gone.
    async fn download_half(
        hangs: bool,
        mut progress: impl FnMut(u64, u64),
    ) -> JavaError {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let package = Package {
            download_url: format!("http://{}", server.local_addr().unwrap()),
            java_version: Vec::new(),
            sha256_hash: String::new(),
            size: 8,
        };
        let website = async {
            let (mut connection, _) = server.accept().await.unwrap();
            let _ = connection.read(&mut [0; 4096]).await;
            let answer = b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\n\r\nhalf";
            connection.write_all(answer).await.unwrap();
            hangs.then_some(connection)
        };
        let web = Client::builder().no_proxy();
        let web = web.tls_backend_preconfigured(tls().unwrap());
        let web = web.build().unwrap();
        let downloading = package.download(&web, &mut progress);
        tokio::join!(downloading, website).0.unwrap_err()
    }

    #[tokio::test]
    async fn a_dropped_connection_is_a_failed_download() {
        let error = download_half(false, |_, _| ()).await;
        assert!(matches!(error, JavaError::Download(_)), "{error:?}");
    }

    #[tokio::test]
    async fn a_download_that_hangs_is_given_up_on() {
        // From here on time runs as fast as everybody waits.
        let error = download_half(true, |_, _| tokio::time::pause()).await;
        assert!(error.to_string().contains("it took too long"), "{error}");
    }
}
