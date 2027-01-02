//! Whose value wins. Knows nothing of files or formats.

use crate::value::{Value, Written};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::ops::Bound;

/// The names that lead to a setting, such as `gui` and then `scale`. A list is one setting.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Setting(pub Vec<String>);

impl Setting {
    /// The sections it is in, from the outside in.
    pub(crate) fn sections(&self) -> impl Iterator<Item = Self> {
        (1..self.0.len()).map(|length| Self(self.0[..length].to_vec()))
    }
}

/// The settings that go from your file into the new one.
pub(crate) struct Taken(pub BTreeSet<Setting>);

impl Taken {
    pub fn has(&self, path: &[String]) -> bool {
        self.0.contains(&Setting(path.to_vec()))
    }

    /// Whether the setting at `path` is taken, or one in that section. A section only you have is
    /// always taken whole.
    pub fn has_any(&self, path: &[String]) -> bool {
        self.0
            .range(Setting(path.to_vec())..)
            .next()
            .is_some_and(|next| next.0.starts_with(path))
    }
}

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

pub(crate) type Values = BTreeMap<Setting, Written>;

/// The settings where yours and the pack's new file differ because of you or a mod. A setting that
/// only the pack changed is not in it.
pub(crate) fn merge(
    old: &Values,
    yours: &Values,
    new: &Values,
) -> BTreeMap<Setting, Merged<Written>> {
    let mut merged = BTreeMap::new();
    for (setting, value) in yours {
        let (before, now) = (old.get(setting), new.get(setting));
        if before == Some(value) || now == Some(value) {
            continue;
        }
        // You emptied it: what was in it is missing, which the loop below names.
        if value.is_empty_section()
            && (is_filled(setting, old) || is_filled(setting, new))
        {
            continue;
        }
        let is_yours = !is_own_version(setting, value, old, new)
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
    // It could be you who removed it, but the text cannot tell: mods drop settings when they rewrite
    // a file, and ModernFix writes the ones it drops as comments. So it comes back, and is named.
    for (setting, now) in new {
        let is_missing = !yours.contains_key(setting)
            && !(now.is_empty_section() && is_filled(setting, yours));
        if old.contains_key(setting) && is_missing {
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
fn has_room(setting: &Setting, old: &Values, new: &Values) -> bool {
    !is_filled(setting, new)
        && setting.sections().all(|section| {
            let in_new = is_section(&section, new);
            in_new || !new.contains_key(&section) && !is_section(&section, old)
        })
}

fn is_section(name: &Setting, values: &Values) -> bool {
    is_filled(name, values)
        || values.get(name).is_some_and(Written::is_empty_section)
}

/// Whether it is a section with something in it.
fn is_filled(name: &Setting, values: &Values) -> bool {
    values
        .range((Bound::Excluded(name), Bound::Unbounded))
        .next()
        .is_some_and(|(next, _)| next.0.starts_with(&name.0))
}

/// The version a mod gives its config file. Mods raise it when they rewrite the file, and would
/// convert the pack's new file a second time if it had your old number. Not the `version` in a
/// section only you have.
fn is_own_version(
    setting: &Setting,
    written: &Written,
    old: &Values,
    new: &Values,
) -> bool {
    matches!(written.value, Value::Number(_) | Value::Text(_))
        && setting.0.last().is_some_and(|name| is_version_name(name))
        && setting.sections().last().is_none_or(|section| {
            is_section(&section, old) || is_section(&section, new)
        })
}

fn is_version_name(name: &str) -> bool {
    let name: String = name
        .chars()
        .filter(|char| char.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect();
    matches!(
        &*name,
        "version" | "fileversion" | "configfileversion" | "formatversion"
    ) || name.ends_with("configversion")
        || name.ends_with("schemaversion")
}
