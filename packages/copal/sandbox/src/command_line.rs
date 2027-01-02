//! Keeps the secrets of a Java program off its command line. Other programs can read that, on macOS even
//! from a sandbox, and Java writes it down when it crashes. `CommandLine.java` reads them instead.

use std::{
    ffi::{OsStr, OsString},
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
};

use anyhow::{Context, Result};

use crate::SandboxCommand;

/// The name for the file in a folder that belongs to one sandbox.
pub(crate) const FILE: &str = "command-line";

const FILE_OPTION: &str = "-Dmodrinth.sandboxagent.commandline=";
const CLASS: &str = "com.modrinth.sandboxagent.CommandLine";
/// The drivers of NVIDIA and AMD look for these on the command line, and then use their settings for
/// Minecraft. The second starts the versions before 1.6, and Forge up to 1.12.2.
const MINECRAFT: [&str; 2] = [
    "net.minecraft.client.main.Main",
    "net.minecraft.launchwrapper.Launch",
];

/// Deleted when dropped.
pub(crate) struct SecretsFile(PathBuf);

impl SecretsFile {
    /// For who deletes it later.
    pub(crate) fn keep(mut self) -> PathBuf {
        std::mem::take(&mut self.0)
    }
}

impl Drop for SecretsFile {
    fn drop(&mut self) {
        if let Err(err) = remove(&self.0) {
            tracing::warn!("unable to delete the secrets of a program: {err}");
        }
    }
}

impl SandboxCommand {
    /// Writes the secret options, the main class and what that gets to `file`, and has Java read them
    /// there. `create` decides who may open it. `None` when there is nothing to write.
    pub(crate) fn hide_secrets(
        &mut self,
        file: &Path,
        create: impl FnOnce(&Path) -> Result<File>,
    ) -> Result<Option<SecretsFile>> {
        if self.secret_options.is_empty() && self.java_main_args == 0 {
            return Ok(None);
        }
        let main = self.args.split_off(self.args.len() - self.java_main_args);
        let options = std::mem::take(&mut self.secret_options)
            .into_iter()
            .map(|option| {
                let option = option.as_os_str().as_encoded_bytes();
                let option = option.strip_prefix(b"-D");
                option
                    .map(<[u8]>::to_vec)
                    .context("only `-D` can be secret")
            })
            .collect::<Result<Vec<_>>>()?;

        // A sandbox could have left a link here. Making it anew does not follow that.
        remove(file)?;
        // Before the writer, which Windows has to close before this can delete the file.
        let secrets = SecretsFile(file.to_path_buf());
        let mut writer = create(file)?;
        let main_args =
            main.iter().map(|arg| arg.as_os_str().as_encoded_bytes());
        let all: Vec<_> = options
            .iter()
            .map(Vec::as_slice)
            .chain([&b""[..]])
            .chain(main_args)
            .collect();
        writer.write_all(&all.join(&0))?;

        let mut option = OsString::from(FILE_OPTION);
        option.push(file);
        if main.is_empty() {
            self.args.insert(0, option.into());
        } else {
            // Not first, as there can be another program before Java.
            self.args.extend([option.into(), OsStr::new(CLASS).into()]);
            // Our class does nothing with it.
            let minecraft = MINECRAFT
                .iter()
                .find(|name| main.iter().any(|arg| arg.as_os_str() == **name));
            self.args
                .extend(minecraft.map(|name| OsStr::new(name).into()));
        }
        Ok(Some(secrets))
    }
}

fn remove(file: &Path) -> io::Result<()> {
    match fs::remove_file(file) {
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        removed => removed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_secret_stays_on_the_command_line() {
        let [_, minecraft] = MINECRAFT;
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE);
        let elsewhere = dir.path().join("elsewhere");
        fs::write(&elsewhere, "mine").unwrap();
        fs::hard_link(&elsewhere, &file).unwrap();
        let mut command = SandboxCommand {
            args: [
                "wrapper", "java", "-Xmx1G", minecraft, "--token", "real", "",
            ]
            .map(Into::into)
            .into(),
            java_main_args: 4,
            secret_options: vec!["-Da.key=1=2".into()],
            ..Default::default()
        };
        let create = crate::backend::create_private;
        let secrets = command.hide_secrets(&file, create).unwrap();

        let option = format!("{FILE_OPTION}{}", file.display());
        let args: Vec<_> = command
            .args
            .iter()
            .map(|arg| arg.as_os_str().to_str().unwrap())
            .collect();
        let shown = ["wrapper", "java", "-Xmx1G", &option, CLASS, minecraft];
        assert_eq!(args, shown);
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            format!("a.key=1=2\0\0{minecraft}\0--token\0real\0")
        );
        assert_eq!(fs::read_to_string(&elsewhere).unwrap(), "mine");

        assert!(command.secret_options.is_empty());
        drop(secrets);
        assert!(!file.exists());
    }
}
