//! Runs the install steps of a small made-up loader without Java.
#![allow(
    clippy::disallowed_methods,
    reason = "no crash cuts off a test's files"
)]

use std::fs;
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use copal_install::download::{
    BoxError, DownloadError, Downloads, Existing, Hash, Source,
};
use copal_install::folders::Folders;
use copal_install::processor::{Ended, RunsSteps, StepProgram, Steps};
use copal_install::version::ResolvedVersion;
use copal_install::{InstallError, Side};
use serde_json::json;
use tempfile::{TempDir, TempPath};
use tokio::sync::{Notify, oneshot};

const MAPPINGS: &str = "https://mojang.test/client.txt";
const MADE: &str = "org/made/1/made-1.jar";
const MAPPED: &str = "org/mappings/1/mappings-1.txt";

/// Has Mojang's mappings and nothing else, and counts how often they were downloaded.
#[derive(Default)]
struct Mojang(AtomicUsize);

impl Downloads for Mojang {
    async fn fetch(
        &self,
        source: &Source,
        folder: &Path,
        _: &(dyn Fn(u64) + Send + Sync),
    ) -> Result<TempPath, DownloadError> {
        assert_eq!(source.url, MAPPINGS);
        self.0.fetch_add(1, Ordering::Relaxed);
        assert!(matches!(source.hash, Hash::Sha1(_)));
        let mut file = tempfile::NamedTempFile::new_in(folder).unwrap();
        file.write_all(b"mappings").unwrap();
        Ok(file.into_temp_path())
    }
}

/// Stands in for Java, and remembers what it was asked to run.
struct Java<F> {
    asked: Mutex<Vec<StepProgram>>,
    does: F,
}

impl<F: Fn(&StepProgram) -> Ended + Send + Sync + 'static> RunsSteps
    for Java<F>
{
    async fn run(&self, step: StepProgram) -> Result<Ended, BoxError> {
        let ended = (self.does)(&step);
        self.asked.lock().unwrap().push(step);
        Ok(ended)
    }
}

fn java<F>(does: F) -> Arc<Java<F>> {
    Arc::new(Java {
        asked: Mutex::default(),
        does,
    })
}

fn ended(success: bool) -> Ended {
    Ended {
        success,
        errors: "it broke".to_owned(),
    }
}

/// What the step makes is its last argument.
fn output(step: &StepProgram) -> PathBuf {
    step.args.last().unwrap().into()
}

struct Loader {
    home: TempDir,
    folders: Folders,
    version: ResolvedVersion,
    mojang: Mojang,
}

impl Loader {
    /// A game with its loader, downloaded. Its one step that is a program reads a library and the
    /// mappings, and makes another library.
    fn downloaded() -> Self {
        let home = tempfile::tempdir().unwrap();
        let folders = Folders::new(home.path().join("meta"));
        let both = |value: &str| json!({"client": value, "server": value});
        let file =
            |url: &str| json!({"url": url, "sha1": "b".repeat(40), "size": 8});
        let version = serde_json::from_value(json!({
            "assetIndex": {"id": "1", "sha1": "c".repeat(40), "size": 1, "totalSize": 1, "url": "https://mojang.test/1.json"},
            "assets": "1",
            "downloads": {"client": file("https://mojang.test/client.jar"), "client_mappings": file(MAPPINGS)},
            "id": "1.0-9",
            "libraries": [
                {"name": "org:tool:1"},
                {"name": "org:input:1"},
                {"name": "org:made:1", "downloadable": false},
            ],
            "mainClass": "Main",
            "minimumLauncherVersion": 1,
            "releaseTime": "2023-06-12T00:00:00Z",
            "time": "2023-06-12T00:00:00Z",
            "type": "release",
            "data": {
                "INPUT": both("[org:input:1]"),
                "MADE": both("[org:made:1]"),
                "MAPPINGS": both("[org:mappings:1@txt]"),
                "NEVER_USED": both("[org:unused:1]"),
            },
            "processors": [
                {
                    "jar": "org:tool:1",
                    "classpath": [],
                    "args": ["--task", "DOWNLOAD_MOJMAPS", "--side", "{SIDE}", "--output", "{MAPPINGS}"],
                },
                {
                    "jar": "org:tool:1",
                    "classpath": ["org:input:1"],
                    "args": ["{MINECRAFT_JAR}", "{INPUT}", "{MAPPINGS}", "{ROOT}/libraries/", "{LIBRARY_DIR}/", "{MADE}"],
                },
            ],
        }))
        .unwrap();
        let loader = Self {
            home,
            folders,
            version,
            mojang: Mojang::default(),
        };
        let jar = loader.folders.client_jar("1.0-9");
        fs::create_dir_all(jar.parent().unwrap()).unwrap();
        fs::write(jar, "minecraft").unwrap();
        loader.add("org/input/1/input-1.jar", b"input");
        loader.add("org/tool/1/tool-1.jar", &tool());
        loader
    }

    fn add(&self, library: &str, bytes: &[u8]) {
        let path = self.folders.libraries().join(library);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }

    fn library(&self, path: &str) -> Option<String> {
        fs::read_to_string(self.folders.libraries().join(path)).ok()
    }

    fn work(&self) -> PathBuf {
        self.home.path().join("work")
    }

    fn is_cleaned_up(&self) -> bool {
        fs::read_dir(self.work()).unwrap().next().is_none()
    }

    async fn install<R: RunsSteps>(
        &self,
        runner: Arc<R>,
        existing: Existing,
    ) -> Result<(), InstallError> {
        Steps {
            folders: &self.folders,
            version: &self.version,
            game_version: "1.0",
            side: Side::Client,
            java_arch: "x86_64",
            work: &self.work(),
            existing,
            downloads: &self.mojang,
            runner,
        }
        .run(&|_, _| ())
        .await
    }
}

fn tool() -> Vec<u8> {
    let mut jar = zip::ZipWriter::new(Cursor::new(Vec::new()));
    jar.start_file(
        "META-INF/MANIFEST.MF",
        zip::write::SimpleFileOptions::default(),
    )
    .unwrap();
    jar.write_all(b"Main-Class: org.Tool\n").unwrap();
    jar.finish().unwrap().into_inner()
}

#[tokio::test]
async fn a_step_writes_in_its_own_folder_and_only_its_outputs_are_kept() {
    let loader = Loader::downloaded();
    let java = java(|step: &StepProgram| {
        fs::write(output(step), "made").unwrap();
        // Such as a library that it was only meant to read.
        let unpacked = step.folder.join("libraries/org/input/1");
        fs::create_dir_all(&unpacked).unwrap();
        fs::write(unpacked.join("input-1.jar"), "changed").unwrap();
        ended(true)
    });
    loader
        .install(Arc::clone(&java), Existing::Keep)
        .await
        .unwrap();

    let asked = java.asked.lock().unwrap();
    let [step] = asked.as_slice() else {
        panic!("only one step is a program: {asked:?}");
    };
    let libraries = dunce::canonicalize(loader.folders.libraries()).unwrap();
    let jar = dunce::canonicalize(loader.folders.client_jar("1.0-9")).unwrap();
    assert_eq!(step.reads, [libraries.clone(), jar.clone()]);
    let meta = dunce::canonicalize(loader.folders.root()).unwrap();
    assert!(!step.folder.starts_with(meta));
    assert_eq!(step.args[0], "-cp");
    assert_eq!(step.args[2], "org.Tool");
    let paths: Vec<_> = step.args[3..].iter().map(PathBuf::from).collect();
    assert_eq!(paths[0], jar);
    assert_eq!(paths[1], libraries.join("org/input/1/input-1.jar"));
    for path in &paths[2..] {
        assert!(path.starts_with(&step.folder), "{path:?}");
    }

    assert_eq!(loader.library(MADE).as_deref(), Some("made"));
    assert_eq!(loader.library(MAPPED).as_deref(), Some("mappings"));
    let input = loader.library("org/input/1/input-1.jar");
    assert_eq!(input.as_deref(), Some("input"));
    assert!(loader.is_cleaned_up());
}

#[tokio::test]
async fn what_another_instance_uses_changes_only_in_a_repair() {
    let loader = Loader::downloaded();
    loader.add(MADE, b"old");
    for (existing, expected) in
        [(Existing::Keep, "old"), (Existing::Replace, "new")]
    {
        let java = java(|step: &StepProgram| {
            fs::write(output(step), "new").unwrap();
            ended(true)
        });
        loader.install(java, existing).await.unwrap();
        assert_eq!(loader.library(MADE).as_deref(), Some(expected));
    }
}

#[tokio::test]
async fn a_step_does_not_run_while_its_files_are_there_and_right() {
    // The SHA-1 of "made", and of "mappings".
    let made = "e572f95f9d1fad1088e43936931f12bbbbdbbb06";
    let mappings = "f5b465b16b24ffb0fcef00b86b8635439206dbb5";
    let mut loader = Loader::downloaded();
    let quoted = format!("'{made}'");
    let mut value = serde_json::to_value(&loader.version).unwrap();
    value["downloads"]["client_mappings"]["sha1"] = json!(mappings);
    value["data"]["MADE_SHA"] = json!({"client": quoted, "server": quoted});
    let steps = value["processors"].as_array_mut().unwrap();
    // As in Forge, this is the hash of another file than Mojang's.
    steps[0]["outputs"] = json!({"{MAPPINGS}": "{MADE_SHA}"});
    steps[1]["outputs"] = json!({"{MADE}": "{MADE_SHA}"});
    steps.push(json!({
        "jar": "org:tool:1",
        "classpath": [],
        "args": ["{MADE}", "[org:last:1]"],
    }));
    loader.version = serde_json::from_value(value).unwrap();

    let install = async |existing| {
        let java = java(|step: &StepProgram| {
            fs::write(output(step), "made").unwrap();
            ended(true)
        });
        loader.install(Arc::clone(&java), existing).await.unwrap();
        let asked = java.asked.lock().unwrap();
        // It does not say what it makes, so it always runs.
        let last = asked.last().unwrap();
        let from_libraries =
            !Path::new(&last.args[3]).starts_with(&last.folder);
        let downloads = loader.mojang.0.swap(0, Ordering::Relaxed);
        (asked.len(), from_libraries, downloads)
    };
    assert_eq!(install(Existing::Keep).await, (2, false, 1));
    assert_eq!(install(Existing::Keep).await, (1, true, 0));
    assert_eq!(install(Existing::Replace).await, (1, true, 0));

    loader.add(MADE, b"broken");
    assert_eq!(install(Existing::Replace).await, (2, false, 0));
    assert_eq!(loader.library(MADE).as_deref(), Some("made"));
}

#[tokio::test]
async fn nothing_of_a_step_that_fails_is_kept() {
    let loader = Loader::downloaded();
    let java = java(|step: &StepProgram| {
        fs::write(output(step), "half").unwrap();
        ended(false)
    });
    let error = loader.install(java, Existing::Keep).await.unwrap_err();
    assert_eq!(
        error.to_string(),
        "the install step org:tool:1 failed: it broke"
    );
    assert_eq!(loader.library(MADE), None);
    assert_eq!(loader.library(MAPPED), None);
    assert!(loader.is_cleaned_up());
}

#[cfg(unix)]
#[tokio::test]
async fn a_link_that_a_step_leaves_is_not_followed() {
    let loader = Loader::downloaded();
    let secret = loader.home.path().join("secret");
    fs::write(&secret, "secret").unwrap();
    let java = java(move |step: &StepProgram| {
        std::os::unix::fs::symlink(&secret, output(step)).unwrap();
        ended(true)
    });
    let error = loader.install(java, Existing::Keep).await.unwrap_err();
    assert!(matches!(error, InstallError::Download(_)), "{error:?}");
    assert_eq!(loader.library(MADE), None);
    assert_eq!(loader.library(MAPPED), None);
}

/// Says when a step starts, and lets it end when it is told to.
struct Slow {
    started: Notify,
    end: Notify,
    /// Dropped with the last one that uses this, which is after the folder is deleted.
    _gone: oneshot::Sender<()>,
}

impl RunsSteps for Slow {
    async fn run(&self, step: StepProgram) -> Result<Ended, BoxError> {
        self.started.notify_one();
        self.end.notified().await;
        fs::write(output(&step), "made").unwrap();
        Ok(ended(true))
    }
}

#[tokio::test]
async fn a_cancelled_install_lets_its_step_end_and_keeps_nothing() {
    let loader = Loader::downloaded();
    let (sender, gone) = oneshot::channel();
    let slow = Arc::new(Slow {
        started: Notify::new(),
        end: Notify::new(),
        _gone: sender,
    });
    tokio::select! {
        _ = loader.install(Arc::clone(&slow), Existing::Keep) => {
            panic!("the step has not ended");
        }
        () = slow.started.notified() => {}
    }
    assert!(!loader.is_cleaned_up());

    slow.end.notify_one();
    drop(slow);
    gone.await.unwrap_err();
    assert_eq!(loader.library(MADE), None);
    assert!(loader.is_cleaned_up());
}
