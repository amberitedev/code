//! What a file is known by: the SHA-512 of its bytes.

use crate::LibraryError;
use sha2::Digest;
use std::fmt;
use std::io::{self, Read};
use std::str::FromStr;

#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Sha512([u8; 64]);

impl Sha512 {
    pub fn of(bytes: &[u8]) -> Self {
        Self(sha2::Sha512::digest(bytes).into())
    }
}

impl FromStr for Sha512 {
    type Err = LibraryError;

    fn from_str(text: &str) -> Result<Self, LibraryError> {
        let mut bytes = [0; 64];
        hex::decode_to_slice(text, &mut bytes)
            .map_err(|_| LibraryError::NotSha512(text.to_owned()))?;
        Ok(Self(bytes))
    }
}

impl fmt::Display for Sha512 {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&hex::encode(self.0))
    }
}

impl fmt::Debug for Sha512 {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(self, f)
    }
}

/// Hashes what is read through it. When it is not `expected`, the end of it is an error, so
/// whoever writes it out stops before the file is in its place.
pub(crate) struct Checked<R> {
    content: R,
    hasher: sha2::Sha512,
    expected: Option<Sha512>,
    wrong: Option<Sha512>,
}

impl<R: Read> Checked<R> {
    pub(crate) fn new(content: R, expected: Option<Sha512>) -> Self {
        Self {
            content,
            hasher: sha2::Sha512::new(),
            expected,
            wrong: None,
        }
    }

    /// What it turned out to be, when that is not what was expected.
    pub(crate) fn wrong(&self) -> Option<Sha512> {
        self.wrong
    }

    pub(crate) fn sha512(&self) -> Sha512 {
        Sha512(self.hasher.clone().finalize().into())
    }
}

impl<R: Read> Read for Checked<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let read = self.content.read(buf)?;
        self.hasher.update(&buf[..read]);
        if read == 0 && !buf.is_empty() {
            let found = self.sha512();
            if self.expected.is_some_and(|expected| expected != found) {
                self.wrong = Some(found);
                return Err(io::ErrorKind::InvalidData.into());
            }
        }
        Ok(read)
    }
}
