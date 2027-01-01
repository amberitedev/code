//! Whose value wins. Knows nothing of files or formats.

use crate::value::{Value, Written};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::ops::Bound;

/// The names that lead to a setting, such as `gui` and then `scale`. A list is one setting.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Setting(pub Vec<String>);

impl fmt::Display for Setting {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0.join("."))
    }
}

/// A setting where your file and the pack's differ.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Merged<V> {
    /// What the new file has. `None`: it has no such setting.
    pub value: Option<V>,
    pub by: SetBy,
    /// The value that lost, if the other side had changed or set one. `None` with [`SetBy::Pack`]:
    /// your file did not have the setting, and it is back.
    pub lost: Option<V>,
}

impl<V> Merged<V> {
    pub(crate) fn map<T>(self, convert: impl Fn(V) -> T) -> Merged<T> {
        Merged {
            value: self.value.map(&convert),
            by: self.by,
            lost: self.lost.map(convert),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SetBy {
    You,
    Pack,
}

pub(crate) type Values<V = Written> = BTreeMap<Setting, V>;

/// The settings where yours and the pack's new file differ because of you or a mod. A setting that
/// only the pack changed is not in it. `packs`: settings only the pack sets.
pub(crate) fn merge<V: Clone + PartialEq>(
    old: &Values<V>,
    yours: &Values<V>,
    new: &Values<V>,
    packs: &BTreeSet<Setting>,
) -> BTreeMap<Setting, Merged<V>> {
    let mut merged = BTreeMap::new();
    for (setting, value) in yours {
        let (before, now) = (old.get(setting), new.get(setting));
        if before == Some(value) || now == Some(value) {
            continue;
        }
        let is_yours = !packs.contains(setting)
            && match (before, now) {
                (Some(_), Some(_)) => true,
                // Mods fill in what a pack leaves out, so yours is mostly the mod's default.
                (None, Some(_)) => false,
                // The pack removed it.
                (Some(_), None) => false,
                (None, None) => has_room(setting, old, new),
            };
        let outcome = if is_yours {
            Merged {
                value: Some(value.clone()),
                by: SetBy::You,
                lost: now.filter(|now| before != Some(*now)).cloned(),
            }
        } else {
            Merged {
                value: now.cloned(),
                by: SetBy::Pack,
                lost: Some(value.clone()),
            }
        };
        merged.insert(setting.clone(), outcome);
    }
    // It could be you who removed it, but mods also drop settings when they rewrite a JSON, TOML or
    // properties file, and the text looks the same. So it comes back, and is named.
    for (setting, now) in new {
        if old.contains_key(setting) && !yours.contains_key(setting) {
            let back = Merged {
                value: Some(now.clone()),
                by: SetBy::Pack,
                lost: None,
            };
            merged.insert(setting.clone(), back);
        }
    }
    merged
}

/// Whether a setting only you have can be added to the new file: nothing else is in its place, and
/// the pack did not remove the section it was in.
fn has_room<V>(setting: &Setting, old: &Values<V>, new: &Values<V>) -> bool {
    !is_section(setting, new)
        && (1..setting.0.len()).all(|length| {
            let section = Setting(setting.0[..length].to_vec());
            !new.contains_key(&section)
                && (is_section(&section, new) || !is_section(&section, old))
        })
}

fn is_section<V>(name: &Setting, values: &Values<V>) -> bool {
    values
        .range((Bound::Excluded(name), Bound::Unbounded))
        .next()
        .is_some_and(|(next, _)| next.0.starts_with(&name.0))
}

/// The version a mod gives its config file. Mods raise it when they rewrite the file, and would
/// convert the pack's new file a second time if it had your old number.
pub(crate) fn own_versions(values: &Values) -> BTreeSet<Setting> {
    values
        .iter()
        .filter(|(setting, written)| {
            matches!(written.value, Value::Number(_) | Value::Text(_))
                && setting.0.last().is_some_and(|name| is_own_version(name))
        })
        .map(|(setting, _)| setting.clone())
        .collect()
}

fn is_own_version(name: &str) -> bool {
    let name: String = name
        .chars()
        .filter(|char| char.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect();
    name == "version"
        || ["config", "schema", "file", "format"].iter().any(|of| {
            name.strip_suffix("version")
                .is_some_and(|start| start.ends_with(of))
        })
}
