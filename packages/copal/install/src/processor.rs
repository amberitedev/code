//! The steps Forge and NeoForge install themselves with.

use std::collections::{BTreeMap, HashSet};
use std::future::Future;
use std::io::{self, BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use copal_files::Folder;
use indexmap::IndexMap;
use tempfile::TempDir;
use zip::ZipArchive;

use crate::download::{
    BoxError, DownloadError, Downloads, Existing, Hash, Source, blocking,
    download, write,
};
use crate::folders::Folders;
use crate::library::{canonical, class_path_of, path_of};
use crate::meta::minecraft::{Download, DownloadType};
use crate::meta::profile::{Processor, SidedDataEntry};
use crate::meta::util::get_path_from_artifact;
use crate::version::ResolvedVersion;
use crate::{InstallError, Side};

/// How the program runs Java for a step. A step is code from the internet, so it belongs in a
/// sandbox.
pub trait RunsSteps: Send + Sync + 'static {
    /// Runs `step` and waits for its end.
    fn run(
        &self,
        step: StepProgram,
    ) -> impl Future<Output = Result<Ended, BoxError>> + Send;
}

/// What a step needs. It uses no internet.
#[derive(Clone, Debug)]
pub struct StepProgram {
    /// What Java gets.
    pub args: Vec<String>,
    /// What it reads besides Java. Every instance shares these, so it must not write to them.
    pub reads: Vec<PathBuf>,
    /// Where it runs, and the only folder it writes to. What else the program puts in there is
    /// deleted with it.
    pub folder: PathBuf,
}

/// How a step ended.
#[derive(Clone, Debug)]
pub struct Ended {
    pub success: bool,
    /// What it wrote to its error output.
    pub errors: String,
}

/// The steps that finish installing `version`, once its files are downloaded.
pub struct Steps<'a, D, R> {
    pub folders: &'a Folders,
    pub version: &'a ResolvedVersion,
    pub game_version: &'a str,
    pub side: Side,
    pub java_arch: &'a str,
    /// Holds a new folder for the steps while they run. What is left in it after a crash can go.
    pub work: &'a Path,
    /// What happens to a library that the steps made before, such as for another instance.
    pub existing: Existing,
    pub downloads: &'a D,
    pub runner: Arc<R>,
}

impl<D: Downloads, R: RunsSteps> Steps<'_, D, R> {
    /// Runs them one after the other, without those whose files are there already, and then puts
    /// the files they are there to make with the libraries. `progress` gets how many are done and how many there are; a version without steps
    /// never calls it. The step that runs when the future is dropped goes on to its end, and
    /// nothing it made is kept.
    pub async fn run(
        &self,
        progress: &(dyn Fn(usize, usize) + Send + Sync),
    ) -> Result<(), InstallError> {
        let (Some(steps), Some(data)) =
            (&self.version.processors, &self.version.data)
        else {
            return Ok(());
        };
        if steps.is_empty() {
            return Ok(());
        }
        let folder = Arc::new(self.new_folder().await?);
        let mut files = self.files(folder.path())?;
        let data = self.data(data, &files);
        progress(0, steps.len());
        for (index, step) in steps.iter().enumerate() {
            if runs_on(step, self.side) {
                self.run_step(step, &data, &mut files, &folder).await?;
            }
            progress(index + 1, steps.len());
        }
        self.keep(files).await
    }

    async fn new_folder(&self) -> Result<TempDir, DownloadError> {
        let work = self.work.to_owned();
        blocking(self.work, move || {
            std::fs::create_dir_all(&work)?;
            tempfile::tempdir_in(work)
        })
        .await
    }

    fn files(&self, folder: &Path) -> Result<Files, InstallError> {
        let jar = match self.side {
            Side::Client => self.folders.client_jar(&self.version.id),
            Side::Server => self.folders.server_jar(self.game_version),
        };
        Ok(Files {
            libraries: canonical(&self.folders.libraries())?.into(),
            jar: canonical(&jar)?,
            ready: self
                .version
                .libraries
                .iter()
                .filter(|library| library.downloadable && !library.is_native())
                .map(|library| get_path_from_artifact(&library.name))
                .collect::<Result<_, _>>()?,
            folder: canonical(folder)?.into(),
            made: BTreeMap::new(),
        })
    }

    /// The values of this side, with those the installer itself would know. What a step unpacks
    /// in the folders of the game and the libraries is not kept: all of it is downloaded too.
    fn data(
        &self,
        data: &IndexMap<String, SidedDataEntry>,
        files: &Files,
    ) -> IndexMap<String, String> {
        let text = |path: &Path| path.to_string_lossy().into_owned();
        let side = match self.side {
            Side::Client => "client",
            Side::Server => "server",
        };
        data.iter()
            .map(|(key, entry)| {
                let value = match self.side {
                    Side::Client => &entry.client,
                    Side::Server => &entry.server,
                };
                (key.clone(), value.clone())
            })
            .chain(
                [
                    ("SIDE", side.to_owned()),
                    ("MINECRAFT_JAR", files.jar.clone()),
                    ("MINECRAFT_VERSION", self.game_version.to_owned()),
                    ("ROOT", text(&files.folder)),
                    ("LIBRARY_DIR", text(&files.folder.join("libraries"))),
                ]
                .map(|(key, value)| (key.to_owned(), value)),
            )
            .collect()
    }

    async fn run_step(
        &self,
        step: &Processor,
        data: &IndexMap<String, String>,
        files: &mut Files,
        folder: &Arc<TempDir>,
    ) -> Result<(), InstallError> {
        let task = value_of(&step.args, "--task");
        // Only Forge for 1.14.3 has it. It makes a library that the game never looks for.
        if task == Some("DEOBF_REALMS") {
            return Ok(());
        }
        // No step gets the internet, and this one only downloads Mojang's mappings.
        let mappings = match task {
            Some("DOWNLOAD_MOJMAPS") => Some(self.mappings()?),
            _ => None,
        };
        let outputs = match mappings {
            // The hash in the step is of a copy that the tool cleaned up.
            Some(mappings) => value_of(&step.args, "--output")
                .and_then(|output| library_in(output, data))
                .map(|library| vec![(library, mappings.sha1.to_string())])
                .unwrap_or_default(),
            None => outputs(step, data),
        };
        if files.are_right(outputs).await? {
            return Ok(());
        }
        if let Some(mappings) = mappings {
            let args = arguments(&step.args, data, files)?;
            return self.download_mappings(mappings, step, &args).await;
        }
        let mut class_path = step.classpath.clone();
        class_path.push(step.jar.clone());
        let jar = path_of(&files.libraries, &step.jar)?;
        let main = main_class(jar.into())
            .await?
            .ok_or_else(|| InstallError::NoMainClass(step.jar.clone()))?;
        let mut args = vec![
            "-cp".to_owned(),
            class_path_of(&files.libraries, &class_path, self.java_arch)?,
            main,
        ];
        args.extend(arguments(&step.args, data, files)?);
        let program = StepProgram {
            args,
            reads: vec![files.libraries.clone(), files.jar.clone().into()],
            folder: files.folder.clone(),
        };
        let (runner, folder) = (Arc::clone(&self.runner), Arc::clone(folder));
        let ended = tokio::spawn(async move {
            let ended = runner.run(program).await;
            drop(folder);
            ended
        })
        .await?
        .map_err(|source| InstallError::StepNotRun {
            jar: step.jar.clone(),
            source,
        })?;
        if !ended.success {
            return Err(InstallError::StepFailed {
                jar: step.jar.clone(),
                output: ended.errors,
            });
        }
        Ok(())
    }

    fn mappings(&self) -> Result<&Download, InstallError> {
        self.version.file(match self.side {
            Side::Client => DownloadType::ClientMappings,
            Side::Server => DownloadType::ServerMappings,
        })
    }

    async fn download_mappings(
        &self,
        mappings: &Download,
        step: &Processor,
        args: &[String],
    ) -> Result<(), InstallError> {
        let output = value_of(args, "--output").ok_or_else(|| {
            InstallError::StepFailed {
                jar: step.jar.clone(),
                output: "it does not say where the mappings go".to_owned(),
            }
        })?;
        let source = Source {
            url: mappings.url.to_string(),
            hash: Hash::Sha1(mappings.sha1),
            max_bytes: None,
        };
        let output = Path::new(output);
        download(self.downloads, &source, output, Existing::Replace, &|_| ())
            .await?;
        Ok(())
    }

    /// Copies what the steps made to the libraries. All of it is opened first, and a link that a
    /// step left in place of a file is an error.
    async fn keep(&self, files: Files) -> Result<(), InstallError> {
        let Files { folder, made, .. } = files;
        let opened = blocking(&folder.clone(), move || {
            let folder = Folder::open(&folder)?;
            made.into_iter()
                .map(|(path, name)| Ok((path, folder.open_file(&name)?)))
                .collect::<io::Result<Vec<_>>>()
        })
        .await?;
        for (path, file) in opened {
            let Some(file) = file else {
                tracing::warn!("No install step made {path}");
                continue;
            };
            let path = self.folders.libraries().join(path);
            write(file, &path, self.existing).await?;
        }
        Ok(())
    }
}

/// The files that steps work with.
struct Files {
    libraries: PathBuf,
    jar: String,
    /// The libraries that steps only read, by their path: those that were downloaded, and those
    /// that are there from before.
    ready: HashSet<String>,
    /// The one folder that steps write to.
    folder: PathBuf,
    /// The name in `folder` of each library that steps make, by its path in the libraries.
    made: BTreeMap<String, String>,
}

impl Files {
    fn library(&mut self, name: &str) -> Result<String, InstallError> {
        let path = get_path_from_artifact(name)?;
        if self.ready.contains(&path) {
            return path_of(&self.libraries, name);
        }
        let file = path.replace('/', "-");
        let in_folder = self.folder.join(&file);
        self.made.insert(path, file);
        Ok(in_folder.to_string_lossy().into_owned())
    }

    /// `value`, or the path of the library that it names.
    fn resolve(&mut self, value: &str) -> Result<String, InstallError> {
        match library_named(value) {
            Some(name) => self.library(name),
            None => Ok(value.to_owned()),
        }
    }

    /// Whether `outputs`, names of libraries with their SHA-1, are all in the libraries already.
    /// Later steps then read them from there. None at all means that the step does not say.
    async fn are_right(
        &mut self,
        outputs: Vec<(&str, String)>,
    ) -> Result<bool, InstallError> {
        if outputs.is_empty() {
            return Ok(false);
        }
        let outputs: Vec<_> = outputs
            .into_iter()
            .map(|(name, sha1)| Ok((get_path_from_artifact(name)?, sha1)))
            .collect::<Result<_, InstallError>>()?;
        let libraries = self.libraries.clone();
        let right = blocking(&self.libraries, move || {
            let libraries = Folder::open(&libraries)?;
            for (path, sha1) in &outputs {
                if libraries.sha1(path)?.as_ref() != Some(sha1) {
                    return Ok(None);
                }
            }
            Ok(Some(outputs))
        })
        .await?;
        let Some(outputs) = right else {
            return Ok(false);
        };
        for (path, _) in outputs {
            self.made.remove(&path);
            self.ready.insert(path);
        }
        Ok(true)
    }
}

/// The library that `value` names, such as
/// `net.neoforged:neoform:1.21.10-20251010.172816:mappings@tsrg.lzma` in `[]`.
fn library_named(value: &str) -> Option<&str> {
    value.strip_prefix('[')?.strip_suffix(']')
}

/// What `text` stands for, when it is a `{KEY}` from `data` and nothing else.
fn value_in<'a>(text: &'a str, data: &'a IndexMap<String, String>) -> &'a str {
    text.strip_prefix('{')
        .and_then(|text| text.strip_suffix('}'))
        .and_then(|key| data.get(key))
        .map_or(text, String::as_str)
}

fn library_in<'a>(
    text: &'a str,
    data: &'a IndexMap<String, String>,
) -> Option<&'a str> {
    library_named(value_in(text, data))
}

/// The libraries that `step` says it makes, with their SHA-1. Empty when it does not say.
fn outputs<'a>(
    step: &'a Processor,
    data: &'a IndexMap<String, String>,
) -> Vec<(&'a str, String)> {
    step.outputs
        .iter()
        .flatten()
        .map(|(file, sha1)| {
            let sha1 = value_in(sha1, data).trim_matches('\'');
            Some((library_in(file, data)?, sha1.to_owned()))
        })
        .collect::<Option<_>>()
        .unwrap_or_default()
}

/// What follows `name` in `args`.
fn value_of<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    let at = args.iter().position(|arg| arg == name)?;
    args.get(at + 1).map(String::as_str)
}

/// Whether `step` runs on `side`. A step that names no side runs on both.
fn runs_on(step: &Processor, side: Side) -> bool {
    let name = match side {
        Side::Client => "client",
        Side::Server => "server",
    };
    step.sides
        .as_ref()
        .is_none_or(|sides| sides.iter().any(|side| side == name))
}

/// Each argument as the step gets it. One can hold a `{KEY}` from `data` with more around it, such as
/// `{ROOT}/libraries/`.
fn arguments(
    arguments: &[String],
    data: &IndexMap<String, String>,
    files: &mut Files,
) -> Result<Vec<String>, InstallError> {
    arguments
        .iter()
        .map(|argument| {
            let mut argument = files.resolve(argument)?;
            for (key, value) in data {
                let key = format!("{{{key}}}");
                if argument.contains(&key) {
                    argument = argument.replace(&key, &files.resolve(value)?);
                }
            }
            Ok(argument)
        })
        .collect()
}

/// The class that runs the step in the jar at `path`, if its manifest names one.
async fn main_class(path: PathBuf) -> Result<Option<String>, InstallError> {
    tokio::task::spawn_blocking(move || {
        read_main_class(&path)
            .map_err(|source| InstallError::Processor { path, source })
    })
    .await?
}

fn read_main_class(
    path: &Path,
) -> Result<Option<String>, zip::result::ZipError> {
    let mut archive = ZipArchive::new(std::fs::File::open(path)?)?;
    let manifest = archive.by_name("META-INF/MANIFEST.MF")?;
    for line in BufReader::new(manifest).lines() {
        let mut line = line?;
        line.retain(|c| !c.is_whitespace());
        if line.starts_with("Main-Class:")
            && let Some(class) = line.split(':').nth(1)
        {
            return Ok(Some(class.to_string()));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_step_runs_on_the_side_it_names() {
        let step = |sides: Option<&[&str]>| Processor {
            jar: "a:b:1".to_owned(),
            classpath: Vec::new(),
            args: Vec::new(),
            outputs: None,
            sides: sides.map(|sides| {
                sides.iter().map(|side| side.to_string()).collect()
            }),
        };
        for (sides, client, server) in [
            (Some(&["client"][..]), true, false),
            (Some(&["server"][..]), false, true),
            (None, true, true),
        ] {
            assert_eq!(runs_on(&step(sides), Side::Client), client);
            assert_eq!(runs_on(&step(sides), Side::Server), server);
        }
    }
}
