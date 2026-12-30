//! The steps Forge and NeoForge install themselves with.

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use indexmap::IndexMap;
use zip::ZipArchive;

use crate::folders::Folders;
use crate::library::{class_path_of, path_of};
use crate::meta::profile::{Processor, SidedDataEntry};
use crate::version::ResolvedVersion;
use crate::{InstallError, Side};

/// The steps that finish installing `version`, once its files are downloaded.
pub struct Steps<'a> {
    pub folders: &'a Folders,
    pub version: &'a ResolvedVersion,
    pub game_version: &'a str,
    pub side: Side,
    /// The folder the game or the server runs in.
    pub instance: &'a Path,
    pub java: &'a Path,
    pub java_arch: &'a str,
}

impl Steps<'_> {
    /// Runs them one after the other. `progress` gets how many are done and how many there are; a
    /// version without steps never calls it. The step that runs when the future is dropped goes on:
    /// stopped halfway, it could leave half a library that other instances start with.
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
        let data = self.with_places(data.clone());
        progress(0, steps.len());
        for (index, step) in steps.iter().enumerate() {
            if runs_on(step, self.side) {
                self.run_step(step, &data).await?;
            }
            progress(index + 1, steps.len());
        }
        Ok(())
    }

    /// Adds the values the installer itself would know.
    fn with_places(
        &self,
        mut data: IndexMap<String, SidedDataEntry>,
    ) -> IndexMap<String, SidedDataEntry> {
        let (side, jar) = match self.side {
            Side::Client => {
                ("client", self.folders.client_jar(&self.version.id))
            }
            Side::Server => {
                ("server", self.folders.server_jar(self.game_version))
            }
        };
        for (key, value) in [
            ("SIDE", side.into()),
            ("MINECRAFT_JAR", jar.to_string_lossy()),
            ("MINECRAFT_VERSION", self.game_version.into()),
            ("ROOT", self.instance.to_string_lossy()),
            ("LIBRARY_DIR", self.folders.libraries().to_string_lossy()),
        ] {
            let entry = SidedDataEntry {
                client: value.to_string(),
                server: value.to_string(),
            };
            data.insert(key.to_owned(), entry);
        }
        data
    }

    async fn run_step(
        &self,
        step: &Processor,
        data: &IndexMap<String, SidedDataEntry>,
    ) -> Result<(), InstallError> {
        let libraries = self.folders.libraries();
        let mut class_path = step.classpath.clone();
        class_path.push(step.jar.clone());
        let jar = path_of(&libraries, &step.jar, false)?;
        let main = main_class(jar.into())
            .await?
            .ok_or_else(|| InstallError::NoMainClass(step.jar.clone()))?;
        let ended = tokio::process::Command::new(self.java)
            .arg("-cp")
            .arg(class_path_of(&libraries, &class_path, self.java_arch)?)
            .arg(main)
            .args(arguments(&libraries, &step.args, data, self.side)?)
            .output()
            .await
            .map_err(|source| InstallError::Java {
                java: self.java.to_owned(),
                source,
            })?;
        if !ended.status.success() {
            return Err(InstallError::StepFailed {
                jar: step.jar.clone(),
                output: String::from_utf8_lossy(&ended.stderr).into_owned(),
            });
        }
        Ok(())
    }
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

fn arguments(
    libraries_path: &Path,
    arguments: &[impl AsRef<str>],
    data: &IndexMap<String, SidedDataEntry>,
    side: Side,
) -> Result<Vec<String>, InstallError> {
    // We use iterator combinators to make sure that 1 input argument maps
    // to exactly 1 output argument. Otherwise you might get issues that take
    // days to debug *sigh*
    //
    // Arguments can be enclosed in square brackets [] if they are not taken
    // literally, but are actually resolved to the path of a library we
    // previously downloaded.
    // For example, `[net.neoforged:neoform:1.21.10-20251010.172816:mappings@tsrg.lzma]`.
    //
    // Otherwise, arguments may contain `{KEY}` variable placeholders, which
    // must be replaced with the corresponding value from `data`.
    // Importantly, variables might not *just* be `{KEY}`, but may also be
    // e.g. `{KEY}/some more values`. For example, `{ROOT}/libraries/`.
    // Therefore, it is important that we don't just check if the variable is
    // enclosed in `{}`s, but actually do a find-and-replace with all variables.
    //
    // Currently, we do it in a naive way where we iterate over every `data`
    // entry and just `.replace()`, which is not efficient, but we shouldn't
    // have a lot of entries in `data`, and this code is not run often anyway.

    arguments
        .iter()
        .map(|arg| {
            let arg = arg.as_ref();
            if let Some(arg) = arg.strip_prefix('[')
                && let Some(lib_key) = arg.strip_suffix(']')
            {
                // this should resolve to the path of a library
                path_of(libraries_path, lib_key, true)
            } else {
                let mut arg = arg.to_string();

                // replace variables like `{PATH}` to their real values
                for (key, entry) in data {
                    let value = match side {
                        Side::Client => &entry.client,
                        Side::Server => &entry.server,
                    };
                    let replacement = if let Some(arg) = value.strip_prefix('[')
                        && let Some(lib_key) = arg.strip_suffix(']')
                    {
                        // if the value of `PATH` in `data` is also a library key,
                        // it'll be enclosed in `[]`s, and we resolve it to a real lib path
                        path_of(libraries_path, lib_key, true)?
                    } else {
                        // otherwise we just take the value in `data` literally
                        value.clone()
                    };

                    arg = arg.replace(&format!("{{{key}}}"), &replacement);
                }

                Ok(arg)
            }
        })
        .collect::<Result<Vec<_>, InstallError>>()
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
