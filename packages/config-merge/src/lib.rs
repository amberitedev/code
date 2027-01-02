//! When a modpack updates, puts the settings a person changed into the pack's new config file, one
//! setting at a time. Only text in and text out: the caller reads, writes and copies the files.

mod json;
mod merge;
mod properties;
mod toml;
mod value;

pub use merge::{Merged, SetBy, Setting};

use merge::{Taken, Values, merge};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Json,
    Toml,
    Properties,
}

impl Format {
    /// `None` for a file that cannot be merged. JSON5 and JSON with comments merge only when the
    /// file happens to be plain JSON.
    pub fn of(path: &str) -> Option<Self> {
        let (_, extension) = path.rsplit_once('.')?;
        match extension.to_ascii_lowercase().as_str() {
            "json" | "json5" | "jsonc" => Some(Self::Json),
            "toml" => Some(Self::Toml),
            "properties" => Some(Self::Properties),
            _ => None,
        }
    }

    fn read(self, text: &str) -> Option<Values> {
        match self {
            Self::Json => json::read(text),
            Self::Toml => toml::read(text),
            Self::Properties => properties::read(text),
        }
    }

    fn write(self, new: &str, yours: &str, take: &Taken) -> Option<String> {
        match self {
            Self::Json => json::write(new, yours, take),
            Self::Toml => toml::write(new, yours, take),
            Self::Properties => properties::write(new, yours, take),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MergedFile {
    /// What to put in the instance: the pack's new file, with your settings in it. Your file as it
    /// is when the pack changed no setting, such as the same pack installed again.
    pub text: String,
    /// Every setting that was decided between you and the pack, as written in the files. When there
    /// are any, keep a copy of your file. Empty: `text` has everything you set.
    pub settings: BTreeMap<Setting, Merged<String>>,
}

/// `old` is the file as the previous version of the pack placed it, `yours` what is there now.
///
/// `None` when it is not certain that the result is right, such as a file that cannot be read or has
/// a setting twice. Then the pack's file goes in as it is, and a copy of yours is kept.
pub fn merge_file(
    format: Format,
    old: &str,
    yours: &str,
    new: &str,
) -> Option<MergedFile> {
    let [old, your_body, body] =
        [old, yours, new].map(|text| text.strip_prefix(BOM).unwrap_or(text));
    let [old_values, your_values, mut expected] = [
        format.read(old)?,
        format.read(your_body)?,
        format.read(body)?,
    ];
    // A crash leaves an empty file, and nobody removes every setting.
    if your_values.is_empty() && !old_values.is_empty() {
        return None;
    }
    if old_values == expected {
        return Some(MergedFile {
            text: yours.to_owned(),
            settings: BTreeMap::new(),
        });
    }
    let merged = merge(&old_values, &your_values, &expected);

    let mut take = BTreeSet::new();
    for (setting, merged) in &merged {
        if let (SetBy::You, Some(value)) = (merged.by, &merged.value) {
            take.insert(setting.clone());
            for section in setting.sections() {
                // It was an empty one.
                expected.remove(&section);
            }
            expected.insert(setting.clone(), value.clone());
        }
    }
    let text = if take.is_empty() {
        new.to_owned()
    } else {
        let text = format.write(body, your_body, &Taken(take))?;
        if format.read(&text)? != expected {
            return None;
        }
        if body.len() == new.len() {
            text
        } else {
            format!("{BOM}{text}")
        }
    };
    let settings = merged
        .into_iter()
        .map(|(setting, merged)| (setting, merged.map(|value| value.raw)))
        .collect();
    Some(MergedFile { text, settings })
}

const BOM: char = '\u{feff}';
