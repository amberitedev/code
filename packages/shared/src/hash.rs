use std::fmt;

use serde::{Deserialize, Deserializer, Serialize, Serializer, de};
use sha2::{Digest, Sha256};

/// A SHA-256, written as 64 lowercase hex characters and read back only in that spelling, so the
/// text is safe in a path. Sorting the text sorts the bytes.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Hash(pub [u8; 32]);

impl Hash {
    /// A version's hash, from the hash and size of each of its objects: the hash of the distinct
    /// hashes, sorted, as raw bytes, then their sizes in that order, little endian.
    pub fn version_root(
        objects: impl IntoIterator<Item = (Self, u32)>,
    ) -> Self {
        let mut objects: Vec<_> = objects.into_iter().collect();
        objects.sort_unstable();
        objects.dedup();
        let mut hasher = Sha256::new();
        for (object, _) in &objects {
            hasher.update(object.0);
        }
        for (_, size) in &objects {
            hasher.update(size.to_le_bytes());
        }
        Self(hasher.finalize().into())
    }

    pub fn parse(text: &str) -> Option<Self> {
        fn nibble(digit: u8) -> Option<u8> {
            match digit {
                b'0'..=b'9' => Some(digit - b'0'),
                b'a'..=b'f' => Some(digit - b'a' + 10),
                _ => None,
            }
        }

        let text = text.as_bytes();
        if text.len() != 64 {
            return None;
        }
        let mut bytes = [0; 32];
        for (byte, pair) in bytes.iter_mut().zip(text.chunks_exact(2)) {
            *byte = (nibble(pair[0])? << 4) | nibble(pair[1])?;
        }
        Some(Self(bytes))
    }
}

/// A hash as the wire carries it.
impl From<Hash> for crate::Sha256 {
    fn from(hash: Hash) -> Self {
        Self(hash.to_string())
    }
}

/// A hash off the wire, whose schema already held it to [`Hash::parse`]'s spelling.
impl TryFrom<&crate::Sha256> for Hash {
    type Error = InvalidHash;

    fn try_from(hash: &crate::Sha256) -> Result<Self, InvalidHash> {
        Self::parse(&hash.0).ok_or(InvalidHash)
    }
}

/// Text that is not 64 lowercase hex characters.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvalidHash;

impl fmt::Display for InvalidHash {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a hash is 64 lowercase hex characters")
    }
}

impl std::error::Error for InvalidHash {}

impl fmt::Display for Hash {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.iter().try_for_each(|byte| write!(f, "{byte:02x}"))
    }
}

impl fmt::Debug for Hash {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(self, f)
    }
}

impl Serialize for Hash {
    fn serialize<S: Serializer>(
        &self,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for Hash {
    fn deserialize<D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        Self::parse(&text).ok_or_else(|| de::Error::custom(InvalidHash))
    }
}

#[cfg(test)]
mod tests {
    use sha2::{Digest, Sha256};

    use super::Hash;

    #[test]
    fn a_version_root_hashes_its_distinct_objects_sorted() {
        let (a, b) = (Hash([1; 32]), Hash([2; 32]));
        let listed =
            [&a.0[..], &b.0, &5u32.to_le_bytes(), &300u32.to_le_bytes()];
        let expected = Sha256::digest(listed.concat());
        assert_eq!(
            Hash::version_root([(b, 300), (a, 5), (b, 300)]).0,
            <[u8; 32]>::from(expected)
        );
        assert_eq!(
            Hash::version_root([]).to_string(),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn only_lowercase_hex_of_the_right_length_is_a_hash() {
        let text = "0f".repeat(32);
        let hash = Hash::parse(&text).unwrap();
        assert_eq!(hash.0, [0x0f; 32]);
        assert_eq!(hash.to_string(), text);
        for bad in [
            "A".repeat(64),
            "a".repeat(63),
            "a".repeat(65),
            "../".repeat(21) + "a",
            "g".repeat(64),
        ] {
            assert!(Hash::parse(&bad).is_none(), "{bad}");
        }
        assert!(serde_json::from_str::<Hash>("\"../../etc/passwd\"").is_err());
        assert_eq!(
            serde_json::to_string(&hash).unwrap(),
            format!("\"{text}\"")
        );
    }
}
