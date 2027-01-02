use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{self, ErrorKind, Read, Seek};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use copal_files::held_elsewhere;
use copal_library::Sha512;
use zip::ZipArchive;
use zip::result::ZipError;

use super::{Bytes, Ready};
use crate::content::ContentError;
use crate::content_store::{ContentStore, StoreError, StoredFileHandle};
use crate::io::open_instance_folder;

/// An entry of a zip that is read into memory whole. A larger one goes through a temporary file.
const IN_MEMORY: usize = 1024 * 1024;

struct Archive {
    zip: ZipArchive<File>,
    /// By each entry's decoded name, which the archive itself does not look up.
    entries: HashMap<String, usize>,
}

impl Archive {
    fn open(path: &Path) -> Result<Self, ContentError> {
        let mut zip = ZipArchive::new(File::open(path)?)?;
        let entries = (0..zip.len())
            .map(|index| {
                let entry = zip.by_index_raw(index)?;
                Ok((entry.name()?.into_owned(), index))
            })
            .collect::<Result<_, ZipError>>()?;
        Ok(Self { zip, entries })
    }
}

/// What the files of a plan are read from. The library deletes none of them meanwhile.
#[derive(Clone)]
pub struct Sources {
    stored: Arc<HashMap<Sha512, StoredFileHandle>>,
    /// Opened once: a pack has thousands of entries.
    archives: Arc<Mutex<HashMap<PathBuf, Archive>>>,
    staging: PathBuf,
}

impl Sources {
    pub async fn of(
        files: Vec<&Ready>,
        store: &ContentStore,
    ) -> Result<Self, ContentError> {
        let wanted: HashSet<_> = files
            .into_iter()
            .filter_map(|file| match file.from {
                Bytes::Library(sha512) => Some(sha512),
                _ => None,
            })
            .collect();
        let mut stored = HashMap::new();
        for sha512 in wanted {
            let sha512_text = sha512.to_string();
            let found = store
                .lookup(&sha512_text)
                .await?
                .ok_or(StoreError::Damaged(sha512_text))?;
            stored.insert(sha512, found);
        }
        Ok(Self {
            stored: Arc::new(stored),
            archives: Arc::default(),
            staging: store.staging(),
        })
    }

    /// The bytes of `file`, which end in an error when they are not the ones it says. Blocks.
    pub fn open(
        &self,
        file: &Ready,
    ) -> Result<impl Read + Send + use<>, ContentError> {
        let content: Box<dyn Read + Send> = match &file.from {
            Bytes::Library(sha512) => {
                let stored = self
                    .stored
                    .get(sha512)
                    .ok_or_else(|| StoreError::Damaged(sha512.to_string()))?;
                Box::new(File::open(stored.path())?)
            }
            Bytes::File { root, path } => {
                let found = open_instance_folder(root)?.open_file(path)?;
                Box::new(found.ok_or_else(|| changed(path))?.into_std())
            }
            Bytes::Archive { file: zip, entry } => {
                self.unpack(zip, entry, file.size)?
            }
            Bytes::Text(text) => Box::new(io::Cursor::new(text.clone())),
        };
        Ok(Checked {
            content,
            sha1: sha1_smol::Sha1::new(),
            left: file.size,
            expected: file.sha1.clone(),
            path: match &file.from {
                Bytes::File { path, .. } => Some(path.clone()),
                _ => None,
            },
        })
    }

    fn unpack(
        &self,
        zip: &Path,
        entry: &str,
        size: u64,
    ) -> Result<Box<dyn Read + Send>, ContentError> {
        let mut archives = self.archives.lock().expect("not poisoned");
        if !archives.contains_key(zip) {
            archives.insert(zip.to_owned(), Archive::open(zip)?);
        }
        let archive = archives.get_mut(zip).expect("just put there");
        let index =
            *archive.entries.get(entry).ok_or(ZipError::FileNotFound)?;
        let mut unpacked =
            tempfile::spooled_tempfile_in(IN_MEMORY, &self.staging);
        // One more byte than it says shows that it grew.
        let mut content = archive.zip.by_index(index)?.take(size + 1);
        io::copy(&mut content, &mut unpacked)?;
        unpacked.rewind()?;
        Ok(Box::new(unpacked))
    }
}

fn changed(path: &str) -> io::Error {
    io::Error::new(
        ErrorKind::InvalidData,
        format!(
            "{path} changed while it was copied. Close whatever uses it and try again."
        ),
    )
}

/// A file's bytes, checked at their end: whoever writes them fails before the file is in its place.
struct Checked {
    content: Box<dyn Read + Send>,
    sha1: sha1_smol::Sha1,
    left: u64,
    expected: String,
    /// Of a [`Bytes::File`], which a game can change at any time.
    path: Option<String>,
}

impl Read for Checked {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let path = self.path.as_deref();
        let wrong = || match path {
            Some(path) => changed(path),
            None => io::Error::new(
                ErrorKind::InvalidData,
                "the file does not have the content it should have",
            ),
        };
        let read = self.content.read(buf).map_err(|error| match path {
            Some(path) => held_elsewhere(error, path),
            None => error,
        })?;
        self.left = self.left.checked_sub(read as u64).ok_or_else(wrong)?;
        self.sha1.update(&buf[..read]);
        let is_whole = || {
            self.left == 0
                && self
                    .sha1
                    .digest()
                    .to_string()
                    .eq_ignore_ascii_case(&self.expected)
        };
        if read == 0 && !buf.is_empty() && !is_whole() {
            return Err(wrong());
        }
        Ok(read)
    }
}
