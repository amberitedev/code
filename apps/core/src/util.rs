//! Small helpers every part of Core uses.

use std::{
    fs::{File, OpenOptions},
    io::{self, Write},
    path::Path,
};

use copal_files::patient;
use engine::util::io::sync_dir;
use serde::Serialize;

/// Write a JSON file whole and wait until it is on disk: readers, and a Core started after a power
/// cut, see the old file or the new one, never half of one.
pub fn write_json(path: &Path, value: &impl Serialize) -> io::Result<()> {
    write_whole(path, &serde_json::to_vec_pretty(value)?)
}

/// Write a file whole and wait until it is on disk, as [`write_json`] does.
pub fn write_whole(path: &Path, contents: &[u8]) -> io::Result<()> {
    write_beside(path, contents, &mut File::options(), |_| Ok(()))
}

/// Write a file that only its owner may read, whole or not at all. `prepare` gets the new file before
/// it has its name, to give it another owner or mode. Windows keeps the folder's own permissions.
pub fn write_private(
    path: &Path,
    contents: &[u8],
    prepare: impl FnOnce(&File) -> io::Result<()>,
) -> io::Result<()> {
    let mut options = File::options();
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    write_beside(path, contents, &mut options, prepare)
}

fn write_beside(
    path: &Path,
    contents: &[u8],
    options: &mut OpenOptions,
    prepare: impl FnOnce(&File) -> io::Result<()>,
) -> io::Result<()> {
    let mut staged = path.as_os_str().to_owned();
    staged.push(".new");
    if_present(std::fs::remove_file(&staged))?;
    let mut file = options.write(true).create_new(true).open(&staged)?;
    file.write_all(contents)?;
    prepare(&file)?;
    file.sync_all()?;
    drop(file);
    patient(&path.to_string_lossy(), || std::fs::rename(&staged, path))?;
    sync_dir(path.parent().expect("a file is in a folder"))
}

/// A remove whose target was already gone counts as done: wrap `std::fs::remove_file`,
/// `remove_dir_all` and the like in it.
pub fn if_present(removed: io::Result<()>) -> io::Result<()> {
    match removed {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        removed => removed,
    }
}

/// A new id for a server or a backup: 8 lowercase Crockford base32 characters, short enough to
/// type.
pub fn new_id() -> String {
    const ALPHABET: &[u8; 32] = b"0123456789abcdefghjkmnpqrstvwxyz";
    let mut bits = uuid::Uuid::new_v4().as_u128();
    (0..8)
        .map(|_| {
            let c = ALPHABET[(bits & 31) as usize] as char;
            bits >>= 5;
            c
        })
        .collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn new_ids_are_8_unambiguous_characters() {
        let id = super::new_id();
        assert_eq!(id.len(), 8);
        assert!(
            id.bytes()
                .all(|b| b"0123456789abcdefghjkmnpqrstvwxyz".contains(&b))
        );
        assert_ne!(id, super::new_id());
    }
}
