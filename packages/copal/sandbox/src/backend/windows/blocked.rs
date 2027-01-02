//! Keeps the list of what our helper refused, where the launcher can read it.

use std::{
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

use anyhow::{Context, Result, ensure};

use crate::blocked::BlockedProgram;

/// The file is written once for each, so this is also how often a sandbox can make us write.
const MAX_KEPT: usize = 50;

pub(super) struct BlockedPrograms {
    file: Option<PathBuf>,
    kept: Mutex<Vec<BlockedProgram>>,
}

impl BlockedPrograms {
    pub(super) fn new(file: Option<PathBuf>) -> Self {
        Self {
            file,
            kept: Mutex::default(),
        }
    }

    /// Keeps it if it is new. A program that listens everywhere has millions of addresses, so only its
    /// port counts.
    pub(super) fn add(&self, blocked: impl FnOnce() -> BlockedProgram) {
        let Some(file) = &self.file else {
            return;
        };
        let mut kept = self.kept.lock().unwrap();
        if kept.len() >= MAX_KEPT {
            return;
        }
        let blocked = blocked();
        let is_known = kept.iter().any(|it| {
            it.address.port() == blocked.address.port()
                && it.name == blocked.name
                && it.by == blocked.by
        });
        if is_known {
            return;
        }
        kept.push(blocked);
        // The next one writes it too, and the helper has nowhere to say this.
        _ = write(file, &kept);
    }
}

/// Starts an empty list. The sandbox could fill the list itself if it could write there.
pub(super) fn clear(
    file: &Path,
    can_write: impl Fn(PathBuf) -> bool,
) -> Result<()> {
    let folder = file.parent().context("it is in no folder")?;
    ensure!(
        !can_write(file.to_owned()) && !can_write(folder.to_owned()),
        "a sandbox may not write to {file:?}"
    );
    std::fs::create_dir_all(folder)?;
    write(file, &[])
}

fn write(file: &Path, blocked: &[BlockedProgram]) -> Result<()> {
    let folder = file.parent().context("it is in no folder")?;
    let mut unfinished = tempfile::NamedTempFile::new_in(folder)?;
    unfinished.write_all(&serde_json::to_vec(blocked)?)?;
    unfinished.as_file().sync_all()?;
    unfinished.persist(file)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::blocked::BlockedBy;

    #[test]
    fn a_sandbox_can_not_fill_the_disk() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("runs").join("blocked.json");
        assert_eq!(BlockedProgram::load(&file).unwrap(), None);
        clear(&file, |_| false).unwrap();
        assert_eq!(BlockedProgram::load(&file).unwrap(), Some(Vec::new()));

        let list = BlockedPrograms::new(Some(file.clone()));
        let add = |address: String| {
            list.add(|| BlockedProgram {
                address: address.parse().unwrap(),
                name: Some("postgres.exe".to_owned()),
                by: BlockedBy::ThisComputer,
            });
        };
        for last in 1..=254 {
            add(format!("127.0.0.{last}:5432"));
        }
        let kept = BlockedProgram::load(&file).unwrap().unwrap();
        assert_eq!(kept.len(), 1, "one program");
        assert_eq!(kept[0].address, "127.0.0.1:5432".parse().unwrap());

        for port in 1..=1000 {
            add(format!("127.0.0.1:{port}"));
        }
        let kept = BlockedProgram::load(&file).unwrap().unwrap();
        assert_eq!(kept.len(), MAX_KEPT);
    }

    #[test]
    fn a_list_is_never_where_the_sandbox_can_write() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("blocked.json");
        for open in [dir.path().to_owned(), file.clone()] {
            clear(&file, |path| path == open).unwrap_err();
        }
        assert!(!file.exists());
    }
}
