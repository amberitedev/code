#![allow(clippy::disallowed_methods, reason = "a build runs again")]
use std::ffi::OsString;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::{Command, exit};
use std::{env, fs, io};

const JAR_NAME: &str = "SandboxAgent.jar";

/// Everything that affects the contents of the jar.
const INPUTS: &[&str] = &[
    "agent/build.gradle",
    "agent/gradle",
    "agent/settings.gradle",
    "agent/src",
    "../run/agent/src/main/java/copal/run/agent/Pipe.java",
    "../run/agent/src/main/java/copal/run/agent/Proof.java",
];

fn main() {
    for input in INPUTS {
        println!("cargo::rerun-if-changed={input}");
    }

    let out_dir =
        dunce::canonicalize(PathBuf::from(env::var_os("OUT_DIR").unwrap()))
            .unwrap();
    let jar = out_dir.join(JAR_NAME);

    let cached_jar = cached_jar_path();
    if let Some(cached_jar) = &cached_jar
        && fs::copy(cached_jar, &jar).is_ok()
    {
        return;
    }

    build_agent(&out_dir);
    fs::copy(out_dir.join("agent/libs").join(JAR_NAME), &jar)
        .expect("Failed to copy agent jar");

    if let Some(cached_jar) = &cached_jar
        && let Err(err) = store_cached_jar(&jar, cached_jar)
    {
        println!("cargo::warning=Failed to cache agent jar: {err}");
    }
}

/// Where every checkout on this computer finds the jar for these inputs. Gradle takes 10 to 30 s to
/// start, even with nothing to do.
fn cached_jar_path() -> Option<PathBuf> {
    let gradle = env::var_os("GRADLE_USER_HOME")
        .map(PathBuf::from)
        .or_else(|| Some(env::home_dir()?.join(".gradle")))?;

    let mut hasher = DefaultHasher::new();
    for input in INPUTS {
        hash_path(Path::new(input), &mut hasher)
            .expect("Failed to hash agent inputs");
    }

    Some(
        gradle
            .join("copal-sandbox")
            .join(format!("{:016x}.jar", hasher.finish())),
    )
}

fn hash_path(path: &Path, hasher: &mut impl Hasher) -> io::Result<()> {
    path.file_name().hash(hasher);

    let is_dir = path.is_dir();
    is_dir.hash(hasher);
    if !is_dir {
        fs::read(path)?.hash(hasher);
        return Ok(());
    }

    let mut entries = fs::read_dir(path)?
        .map(|entry| Ok(entry?.path()))
        .collect::<io::Result<Vec<_>>>()?;
    entries.sort();
    entries.len().hash(hasher);
    for entry in entries {
        hash_path(&entry, hasher)?;
    }
    Ok(())
}

fn store_cached_jar(jar: &Path, cached_jar: &Path) -> io::Result<()> {
    fs::create_dir_all(cached_jar.parent().unwrap())?;

    // Other builds can read and write it at the same time, so this has to be
    // renamed into place
    let temp_jar =
        cached_jar.with_extension(format!("{}.tmp", std::process::id()));
    fs::copy(jar, &temp_jar)?;
    fs::rename(&temp_jar, cached_jar)
}

fn build_agent(out_dir: &Path) {
    let gradle_path = dunce::canonicalize(
        #[cfg(target_os = "windows")]
        "agent\\gradlew.bat",
        #[cfg(not(target_os = "windows"))]
        "agent/gradlew",
    )
    .unwrap();

    let mut build_dir_str = OsString::from("-Dorg.gradle.project.buildDir=");
    build_dir_str.push(out_dir.join("agent"));
    let exit_status = Command::new(gradle_path)
        .arg(build_dir_str)
        .arg("shadowJar")
        .arg("--no-daemon")
        .arg("--console=rich")
        .current_dir(dunce::canonicalize("agent").unwrap())
        .status()
        .expect("Failed to wait on Gradle build");

    if !exit_status.success() {
        println!("cargo::error=Gradle build failed with {exit_status}");
        exit(exit_status.code().unwrap_or(1));
    }
}
