//! The Core's releases: which one a channel resolves to, and the signed manifest that says what is
//! in it.
//!
//! A release is a GitHub release tagged `core-v<version>` holding one binary per target, the
//! manifest [`MANIFEST`] listing every binary's SHA-256, and its minisign signature
//! [`SIGNATURE`]. The release workflow (`.github/workflows/core-release.yml`) signs the manifest
//! with the key whose public half is [`PUBLIC_KEY`]. Every other release in the repository, such
//! as the Modrinth App's, is ignored.

use semver::Version;
use serde::{Deserialize, Serialize};

rsfx::import!({ UpdateChannel } from "@amberite/contracts/settings");

/// The public half of the release signing key, in minisign's format. Its secret half is the
/// `COPAL_MINISIGN_KEY` repository secret. The release workflow reads the key from the line
/// below to check the secret against it.
pub const PUBLIC_KEY: &str =
    "RWQqPj5ql/C7RJ/2nm3MHZkzq7zGJNkPz82ttxT3HnQokqfiRH2Uqzjb";

/// Tags of the Core's releases start with this.
const TAG_PREFIX: &str = "core-v";
pub const MANIFEST: &str = "core-manifest.json";
pub const SIGNATURE: &str = "core-manifest.json.minisig";

/// This build's target as release files name it, `None` on a platform the Core is not released
/// for.
pub const TARGET: Option<&str> = if cfg!(all(windows, target_arch = "x86_64")) {
    Some("windows-x64")
} else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
    Some("macos-arm64")
} else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
    Some("linux-x64")
} else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
    Some("linux-arm64")
} else {
    None
};

/// The channel `version` is released on: stable without a pre-release, beta for `-beta.N`, alpha
/// for `-alpha.N`, and none for any other pre-release.
/// A release channel. The contract's `UpdateChannel` names it in settings; this one is also a
/// database column and a CLI argument.
#[derive(
    Clone,
    Copy,
    Debug,
    PartialEq,
    Eq,
    serde::Serialize,
    serde::Deserialize,
    sqlx::Type,
    clap::ValueEnum,
    PartialOrd,
    Ord,
)]
#[serde(rename_all = "lowercase")]
#[sqlx(rename_all = "lowercase")]
pub enum Channel {
    Stable,
    Beta,
    Alpha,
}

impl From<Channel> for UpdateChannel {
    fn from(channel: Channel) -> Self {
        match channel {
            Channel::Stable => Self::Stable,
            Channel::Beta => Self::Beta,
            Channel::Alpha => Self::Alpha,
        }
    }
}

impl From<UpdateChannel> for Channel {
    fn from(channel: UpdateChannel) -> Self {
        match channel {
            UpdateChannel::Stable => Self::Stable,
            UpdateChannel::Beta => Self::Beta,
            UpdateChannel::Alpha => Self::Alpha,
        }
    }
}

pub fn channel_of(version: &Version) -> Option<Channel> {
    let pre = version.pre.as_str();
    if pre.is_empty() {
        Some(Channel::Stable)
    } else if pre == "beta" || pre.starts_with("beta.") {
        Some(Channel::Beta)
    } else if pre == "alpha" || pre.starts_with("alpha.") {
        Some(Channel::Alpha)
    } else {
        None
    }
}

/// One release in the GitHub releases list, with only what the updater reads.
#[derive(Debug, Clone, Deserialize)]
pub struct Release {
    pub tag_name: String,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub assets: Vec<Asset>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Asset {
    pub name: String,
    pub browser_download_url: String,
}

impl Release {
    /// The Core version this release is, `None` for any other release.
    fn core_version(&self) -> Option<Version> {
        if self.draft {
            return None;
        }
        Version::parse(self.tag_name.strip_prefix(TAG_PREFIX)?).ok()
    }

    /// Where to download the asset called `name`.
    pub fn asset(&self, name: &str) -> Option<&str> {
        self.assets
            .iter()
            .find(|asset| asset.name == name)
            .map(|asset| asset.browser_download_url.as_str())
    }
}

/// The newest Core release `channel` gets, newer or not than the running version.
pub fn resolve(
    releases: &[Release],
    channel: Channel,
) -> Option<(Version, &Release)> {
    releases
        .iter()
        .filter_map(|release| Some((release.core_version()?, release)))
        .filter(|(version, _)| {
            channel_of(version).is_some_and(|of| of <= channel)
        })
        .max_by(|(a, _), (b, _)| a.cmp(b))
}

/// The next page of a GitHub list, from its `Link` header.
pub fn next_page(link: &str) -> Option<String> {
    link.split(',').find_map(|part| {
        let (url, rel) = part.split_once(';')?;
        (rel.trim() == r#"rel="next""#).then(|| {
            url.trim()
                .trim_start_matches('<')
                .trim_end_matches('>')
                .into()
        })
    })
}

/// What a release holds, as the release workflow signed it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Manifest {
    pub version: Version,
    pub channel: Channel,
    pub files: Vec<File>,
}

/// One binary of a release.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct File {
    /// See [`TARGET`].
    pub target: String,
    /// The release asset's name.
    pub name: String,
    /// Lowercase hex.
    pub sha256: String,
    pub size: u64,
}

/// Why a release cannot be installed.
#[derive(Debug, thiserror::Error)]
pub enum ManifestError {
    #[error(
        "the release manifest's signature is not valid, so the release is not trusted"
    )]
    BadSignature,
    #[error("the release manifest is unreadable: {0}")]
    Invalid(String),
    #[error(
        "the release manifest is for {found}, but the release is tagged {expected}"
    )]
    WrongVersion { expected: Version, found: Version },
    #[error("the release manifest puts {version} on the wrong channel")]
    WrongChannel { version: Version },
    #[error("this release has no Core for {0}")]
    NoTarget(String),
    #[error("Core is not released for this platform")]
    UnsupportedPlatform,
}

impl Manifest {
    /// Read a manifest whose minisign `signature` checks out against `public_key`. The
    /// signature covers every byte, so nothing in an unsigned or altered manifest is trusted.
    pub fn verify(
        bytes: &[u8],
        signature: &str,
        public_key: &str,
    ) -> Result<Self, ManifestError> {
        let key = minisign_verify::PublicKey::from_base64(public_key)
            .map_err(|error| ManifestError::Invalid(error.to_string()))?;
        let signature = minisign_verify::Signature::decode(signature)
            .map_err(|_| ManifestError::BadSignature)?;
        key.verify(bytes, &signature, false)
            .map_err(|_| ManifestError::BadSignature)?;
        serde_json::from_slice(bytes)
            .map_err(|error| ManifestError::Invalid(error.to_string()))
    }

    /// The binary for `target`, once the manifest is checked against the release `tagged`, so a
    /// validly signed manifest cannot be passed off as another release.
    pub fn file(
        &self,
        tagged: &Version,
        target: Option<&str>,
    ) -> Result<&File, ManifestError> {
        if &self.version != tagged {
            return Err(ManifestError::WrongVersion {
                expected: tagged.clone(),
                found: self.version.clone(),
            });
        }
        if channel_of(&self.version) != Some(self.channel) {
            return Err(ManifestError::WrongChannel {
                version: self.version.clone(),
            });
        }
        let target = target.ok_or(ManifestError::UnsupportedPlatform)?;
        self.files
            .iter()
            .find(|file| file.target == target)
            .ok_or_else(|| ManifestError::NoTarget(target.into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Signed with `minisign -S` by a test key, the way the release workflow signs.
    const SIGNED: &str = r#"{"version":"0.2.0","channel":"stable","files":[{"target":"windows-x64","name":"core-cli-windows-x64.exe","sha256":"0000000000000000000000000000000000000000000000000000000000000001","size":1},{"target":"macos-arm64","name":"core-cli-macos-arm64","sha256":"0000000000000000000000000000000000000000000000000000000000000002","size":2},{"target":"linux-x64","name":"core-cli-linux-x64","sha256":"0000000000000000000000000000000000000000000000000000000000000003","size":3},{"target":"linux-arm64","name":"core-cli-linux-arm64","sha256":"0000000000000000000000000000000000000000000000000000000000000004","size":4}]}"#;
    const SIGNED_SIGNATURE: &str = "untrusted comment: signature from minisign secret key
RUQRfIEjgur5c+RUBP0OK5pi8OxHpP0GCfYLeK/QdEw2OwyC24c2HDB8Z3hF9B/PI99yIf5AJJd+43RPyDLymP8E3PO7ImQ/iA8=
trusted comment: amberite-core 0.2.0 test manifest
6W32AF6WHQQnxdPYMhExdNCRtX8OXtYfZW48yhYRydCwSYvUGzJXWvFWWBS44WHMYfnjOjA2d++D5Pi1H4DSDg==
";
    const TEST_KEY: &str =
        "RWQRfIEjgur5c5kWLAS9w9pq5VklZKmcNwiXRpRKPvX1bvO9mMTHinnW";

    fn version(text: &str) -> Version {
        Version::parse(text).unwrap()
    }

    fn release(tag: &str) -> Release {
        Release {
            tag_name: tag.into(),
            draft: false,
            assets: Vec::new(),
        }
    }

    #[test]
    fn a_signed_manifest_is_read() {
        let manifest =
            Manifest::verify(SIGNED.as_bytes(), SIGNED_SIGNATURE, TEST_KEY)
                .unwrap();
        assert_eq!(manifest.version, version("0.2.0"));
        assert_eq!(manifest.channel, Channel::Stable);
        assert_eq!(manifest.files.len(), 4);
    }

    #[test]
    fn an_altered_manifest_or_another_key_is_refused() {
        let altered = SIGNED.replace("0.2.0", "0.9.0");
        assert!(matches!(
            Manifest::verify(altered.as_bytes(), SIGNED_SIGNATURE, TEST_KEY),
            Err(ManifestError::BadSignature)
        ));
        assert!(matches!(
            Manifest::verify(SIGNED.as_bytes(), SIGNED_SIGNATURE, PUBLIC_KEY),
            Err(ManifestError::BadSignature)
        ));
        assert!(matches!(
            Manifest::verify(SIGNED.as_bytes(), "not a signature", TEST_KEY),
            Err(ManifestError::BadSignature)
        ));
    }

    #[test]
    fn the_file_is_the_one_for_this_target_of_the_tagged_release() {
        let manifest =
            Manifest::verify(SIGNED.as_bytes(), SIGNED_SIGNATURE, TEST_KEY)
                .unwrap();
        let tagged = version("0.2.0");
        for target in ["windows-x64", "macos-arm64", "linux-x64", "linux-arm64"]
        {
            let file = manifest.file(&tagged, Some(target)).unwrap();
            assert_eq!(file.target, target);
        }
        assert!(matches!(
            manifest.file(&tagged, Some("freebsd-x64")),
            Err(ManifestError::NoTarget(_))
        ));
        assert!(matches!(
            manifest.file(&tagged, None),
            Err(ManifestError::UnsupportedPlatform)
        ));
        // A validly signed manifest of an older release, served under a newer tag.
        assert!(matches!(
            manifest.file(&version("0.3.0"), Some("linux-x64")),
            Err(ManifestError::WrongVersion { .. })
        ));
        let mislabeled = Manifest {
            channel: Channel::Alpha,
            ..manifest
        };
        assert!(matches!(
            mislabeled.file(&tagged, Some("linux-x64")),
            Err(ManifestError::WrongChannel { .. })
        ));
    }

    #[test]
    fn channels_resolve_to_core_releases_only() {
        let releases = [
            release("v0.21.10"),
            release("v9.0.0"),
            release("core-v0.2.0"),
            release("core-v0.3.0-beta.1"),
            release("core-v0.4.0-alpha.2"),
            release("core-v0.5.0-rc.1"),
            release("core-vbroken"),
            Release {
                draft: true,
                ..release("core-v1.0.0")
            },
        ];
        let picked = |channel| {
            resolve(&releases, channel).map(|(version, _)| version.to_string())
        };
        assert_eq!(picked(Channel::Stable).as_deref(), Some("0.2.0"));
        assert_eq!(picked(Channel::Beta).as_deref(), Some("0.3.0-beta.1"));
        assert_eq!(picked(Channel::Alpha).as_deref(), Some("0.4.0-alpha.2"));
        assert!(resolve(&[release("v0.21.10")], Channel::Alpha).is_none());
    }

    #[test]
    fn the_next_page_comes_from_the_link_header() {
        let link = r#"<https://api.github.com/repositories/1/releases?per_page=100&page=2>; rel="next", <https://api.github.com/repositories/1/releases?per_page=100&page=5>; rel="last""#;
        assert_eq!(
            next_page(link).as_deref(),
            Some(
                "https://api.github.com/repositories/1/releases?per_page=100&page=2"
            )
        );
        let last = r#"<https://api.github.com/repositories/1/releases?page=4>; rel="prev""#;
        assert_eq!(next_page(last), None);
    }

    #[test]
    fn a_newer_stable_release_beats_an_older_beta() {
        let releases = [release("core-v0.3.0-beta.1"), release("core-v0.3.0")];
        let (version, _) = resolve(&releases, Channel::Beta).unwrap();
        assert_eq!(version, self::version("0.3.0"));
    }
}
