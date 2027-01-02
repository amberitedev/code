//! Puts the settings someone changed into the new config files that a pack brings.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{self, Read};
use std::path::Path;
use std::sync::Arc;

use ::instances::apply::{Current, FileChange, Old, Plan, Ready, Sources};
use ::instances::content_store::ContentStore;
use config_merge::{Format, MergedFile, merge_file};
use copal_files::{Folder, archive};
use copal_library::Sha512;

use super::ready::ReadyFiles;
use super::wanted::{Source, WantedFile};
use crate::util::disk_room::LIMITS;

/// A larger config is not merged, only kept.
const MAX_CONFIG: u64 = 1024 * 1024;

/// A config file that someone edited and the pack has a new version of.
struct Edited {
    path: String,
    format: Format,
    /// What the pack placed, what is there now and what the pack has now, by SHA-1.
    placed: String,
    yours: String,
    new: Ready,
}

struct Merged {
    yours: String,
    new: String,
    file: MergedFile,
}

/// The files that were merged, by path.
#[derive(Default)]
pub(crate) struct MergedConfigs(BTreeMap<String, Merged>);

impl MergedConfigs {
    /// Merges each config file that `plan` would replace and keep a copy of. The copy stays: theirs
    /// can have comments that the merged one does not. `old` is the pack whose
    /// files are there now. One that cannot be merged stays in the plan as it is.
    pub(crate) async fn of(
        store: &ContentStore,
        folder: &Arc<Folder>,
        old: Sha512,
        current: &Current,
        plan: &Plan<WantedFile>,
        ready: &ReadyFiles,
    ) -> crate::Result<Self> {
        let edited = edited(current, plan, ready);
        if edited.is_empty() {
            return Ok(Self::default());
        }
        let Some(old) = store.lookup(&old.to_string()).await? else {
            return Ok(Self::default());
        };
        let new = edited.iter().map(|edited| &edited.new).collect();
        let sources = Sources::of(new, store).await?;
        let folder = Arc::clone(folder);
        tokio::task::spawn_blocking(move || {
            let mut placed =
                placed(old.path(), &edited).unwrap_or_else(|error| {
                    tracing::warn!(%error, "The pack from before cannot be read, so no config file is merged");
                    BTreeMap::new()
                });
            let merged = edited.into_iter().filter_map(|edited| {
                let placed = placed.remove(&edited.path)?;
                let merged = merge(&folder, &sources, &placed, &edited);
                let file = merged.unwrap_or_else(|error| {
                    tracing::warn!(path = edited.path, %error, "A config file was not merged");
                    None
                })?;
                let (yours, new) = (edited.yours, edited.new.sha1);
                Some((edited.path, Merged { yours, new, file }))
            });
            Ok(Self(merged.collect()))
        })
        .await?
    }

    /// Has `plan` place the merged files. A file that changed since is not among them any more.
    pub(crate) fn put_in(
        &self,
        plan: &mut Plan<WantedFile>,
        current: &Current,
    ) {
        plan.files.retain_mut(|change| {
            let FileChange::Replace { path, file, .. } = change else {
                return true;
            };
            let yours = current.file(path).map(|found| found.sha1);
            let Some(merged) = self.0.get(path).filter(|merged| {
                yours == Some(&*merged.yours) && file.sha1 == merged.new
            }) else {
                return true;
            };
            let text = merged.file.text.as_bytes();
            file.sha1 = sha1_smol::Sha1::from(text).hexdigest();
            file.size = Some(text.len() as u64);
            file.from = Source::Text(text.to_vec());
            file.sha1 != merged.yours
        });
    }
}

fn edited(
    current: &Current,
    plan: &Plan<WantedFile>,
    ready: &ReadyFiles,
) -> Vec<Edited> {
    let edited = plan.files.iter().filter_map(|change| {
        let FileChange::Replace {
            path,
            file,
            moved_from: None,
            old: Old::Aside,
        } = change
        else {
            return None;
        };
        let new = ready.take(path, file.clone()).ok()?;
        let yours = current.file(path)?;
        if new.size > MAX_CONFIG || yours.size > MAX_CONFIG {
            return None;
        }
        Some(Edited {
            path: path.clone(),
            format: Format::of(path)?,
            placed: current.placed.get(path)?.sha1.clone(),
            yours: yours.sha1.to_owned(),
            new,
        })
    });
    edited.collect()
}

/// The text each of these files had in the pack at `old`, by path.
fn placed(
    old: &Path,
    edited: &[Edited],
) -> crate::Result<BTreeMap<String, String>> {
    let wanted: BTreeMap<&str, &str> = edited
        .iter()
        .map(|edited| (&*edited.path, &*edited.placed))
        .collect();
    let mut pack = zip::ZipArchive::new(io::BufReader::new(File::open(old)?))?;
    let entries = archive::entries(&mut pack, LIMITS.max_entries)?;
    let mut placed = BTreeMap::new();
    for (n, (entry, is_dir)) in entries.iter().enumerate() {
        let path = ["overrides/", "server-overrides/", "client-overrides/"]
            .iter()
            .find_map(|folder| entry.strip_prefix(folder));
        // Only one of two with the same path was placed.
        if let Some(path) = path.filter(|_| !is_dir)
            && let Some(sha1) = wanted.get(path)
            && let Some(text) = text(pack.by_index(n)?, sha1)?
        {
            placed.insert(path.to_owned(), text);
        }
    }
    Ok(placed)
}

/// `None` when it is not the file with this hash, or no text.
fn text(content: impl Read, sha1: &str) -> io::Result<Option<String>> {
    let mut bytes = Vec::new();
    content.take(MAX_CONFIG + 1).read_to_end(&mut bytes)?;
    let found = sha1_smol::Sha1::from(&bytes).hexdigest();
    Ok((found.eq_ignore_ascii_case(sha1))
        .then(|| String::from_utf8(bytes).ok())
        .flatten())
}

fn merge(
    folder: &Folder,
    sources: &Sources,
    placed: &str,
    edited: &Edited,
) -> crate::Result<Option<MergedFile>> {
    let Some(yours) = folder.open_file(&edited.path)? else {
        return Ok(None);
    };
    let Some(yours) = text(yours, &edited.yours)? else {
        return Ok(None);
    };
    let Some(new) = text(sources.open(&edited.new)?, &edited.new.sha1)? else {
        return Ok(None);
    };
    Ok(merge_file(edited.format, placed, &yours, &new))
}
