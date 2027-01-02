//! The steps of every install that changes an instance's files: it plans what changes
//! (`install::plan`), gets every file (`install::ready`), and then changes all files and rows at once
//! (`instances::apply`). Before that last step nothing in the instance is different, so an install that
//! fails or is stopped there has nothing to undo but new worlds it was gathering.

use std::collections::HashSet;
use std::sync::Arc;

use copal_files::Folder;
use copal_library::Sha512;
use tokio_util::sync::CancellationToken;

use crate::Engine;
use crate::api::pack::sandboxed_install::{
    follows_share, instance_dir, open_folder,
};
use crate::install::configs::MergedConfigs;
use crate::install::new_worlds::NewWorlds;
use crate::install::plan::plan;
use crate::install::ready::{NotReady, get_ready};
use crate::install::wanted::{Wanted, WantedFile};
use crate::install::{InstallPhaseId, InstallProgress};
use crate::util::fetch::DownloadMeta;
use ::instances::{
    ContentSourceKind, InstanceMetadata,
    apply::{Current, FileChange, NewWorld, Old, Plan, Ready, Sources},
    paths::place_on_disk,
};

/// Shows the phase an install is in, and how far that is.
pub(crate) type Show<'a> =
    &'a (dyn Fn(InstallPhaseId, Option<InstallProgress>) + Send + Sync);

/// The folder in a server for the files an install replaced that someone had edited.
pub(crate) const REPLACED_FILES: &str = "replaced-files";

/// How often a change is tried when the server changes while its files are downloaded.
const TRIES: usize = 3;

/// Where the files go that someone edited and the pack has a new version of: a folder of its own for
/// each install, outside of `config/`, where a mod could read them.
pub(crate) fn aside(version: &str) -> String {
    let now = chrono::Local::now().format("%Y-%m-%d %H.%M.%S");
    let version: String = version
        .chars()
        .take(40)
        .map(|letter| match letter {
            '+' | '-' | '.' | '_' => letter,
            letter if letter.is_ascii_alphanumeric() => letter,
            _ => '_',
        })
        .collect();
    let name = format!("{now} {version}");
    format!("{REPLACED_FILES}/{}", name.trim_end_matches([' ', '.']))
}

/// Makes the files and rows of the instance what `wanted` says, all at once. Given `worlds`, its new
/// worlds are only gathered there: an install moves them in once the game is installed too. `before`
/// is the pack it had, when the settings someone changed in its configs are to be kept. `show` gets
/// how far it is. Do not hold the instance's content lock.
pub(crate) async fn change(
    state: &Engine,
    metadata: &InstanceMetadata,
    worlds: Option<&NewWorlds>,
    wanted: Wanted,
    aside: String,
    before: Option<Sha512>,
    meta: Option<&DownloadMeta>,
    show: Show<'_>,
) -> crate::Result<()> {
    let id = metadata.instance.id.as_str();
    let folder = open_folder(&instance_dir(state, metadata)).await?;
    if let Some(worlds) = worlds {
        worlds.brings(wanted.files.keys().map(String::as_str));
    }
    let asked = wanted.asks();
    // Two installs can start in one second.
    let (first, mut aside, mut n) = (aside.clone(), aside, 2);
    while folder.exists(&aside) {
        aside = format!("{first} ({n})");
        n += 1;
    }
    let (kept, follows_share) = (worlds.cloned(), follows_share(metadata));
    let gathers = worlds.is_some();
    let planned = aside.clone();
    let make_plan = Arc::new(move |current: &Current| {
        let mut plan = plan(current, &wanted, &planned);
        let shares: HashSet<String> = current
            .rows
            .iter()
            .filter(|(row, _)| {
                follows_share
                    && row.source_kind == ContentSourceKind::SharedInstance
            })
            .map(|(row, _)| current.key(&row.relative_path))
            .collect();
        leave(&mut plan, |path| {
            kept.as_ref().is_some_and(|worlds| worlds.keeps(path))
                || shares.contains(&current.key(path))
        });
        plan
    });
    let content = &state.content_files;
    for tries_left in (0..TRIES).rev() {
        let current = content.current(id, &asked).await?;
        let mut plan = make_plan(&current);
        let ready =
            get_ready(state, &metadata.instance, &plan, meta, &|progress| {
                show(InstallPhaseId::DownloadingContent, Some(progress));
            })
            .await?;
        let ready = Arc::new(ready);
        let merged = match before {
            Some(before) => {
                let store = &state.content_store;
                MergedConfigs::of(
                    store, &folder, before, &current, &plan, &ready,
                )
                .await?
            }
            None => MergedConfigs::default(),
        };
        merged.put_in(&mut plan, &current);
        let puts_aside = plan.files.iter().any(|change| {
            matches!(
                change,
                FileChange::Replace {
                    old: Old::Aside,
                    ..
                } | FileChange::Remove {
                    old: Old::Aside,
                    ..
                }
            )
        });
        if let Some(worlds) = worlds {
            let new = ready.fill(plan)?.worlds;
            gather(state, id, worlds, &folder, new).await?;
        }
        show(InstallPhaseId::ExtractingOverrides, None);
        let (again, got) = (Arc::clone(&make_plan), Arc::clone(&ready));
        let changed = content
            .apply_plan(id, asked.clone(), move |current| {
                let mut plan = again(current);
                merged.put_in(&mut plan, current);
                if gathers {
                    plan.worlds.clear();
                }
                Ok::<_, crate::Error>(got.fill(plan)?)
            })
            .await;
        match changed {
            Err(error) if tries_left > 0 && error.is::<NotReady>() => {
                tracing::info!(instance_id = id, %error, "Getting the files of a pack again, as the server changed");
            }
            done => {
                if puts_aside && done.is_ok() {
                    tracing::info!(instance_id = id, folder = %aside, "Kept the edited files that a pack has new versions of");
                }
                return done;
            }
        }
    }
    unreachable!("the last try returns")
}

/// Takes everything about the files that `stays` names out of `plan`.
fn leave(plan: &mut Plan<WantedFile>, stays: impl Fn(&str) -> bool) {
    let rows = &mut plan.rows;
    // Both names of a file that gets another one.
    let moved: HashSet<String> = rows
        .moved
        .iter()
        .filter(|(from, to)| stays(from) || stays(to))
        .flat_map(|(from, to)| [from.clone(), to.clone()])
        .collect();
    let stays = |path: &str| {
        let path = place_on_disk(path, true);
        moved.contains(&path) || stays(&path)
    };
    plan.files.retain(|change| !stays(change.path()));
    rows.moved.retain(|from, _| !stays(from));
    rows.tracked.retain(|path, _| !stays(path));
    rows.placed.retain(|path, _| !stays(path));
}

/// Writes the files of `new` worlds where `worlds` gathers them. Cancelled, it stops after the file it
/// is at, and the undo waits for that: it takes the content lock too.
async fn gather(
    state: &Engine,
    instance_id: &str,
    worlds: &NewWorlds,
    folder: &Arc<Folder>,
    new: Vec<NewWorld<Ready>>,
) -> crate::Result<()> {
    if new.is_empty() {
        return Ok(());
    }
    // One of them may have only data packs, and be a world by the name in `server.properties`.
    let levels: Vec<String> = new
        .iter()
        .map(|world| format!("{}/level.dat", world.folder))
        .collect();
    worlds.brings(levels.iter().map(String::as_str));
    let files = new.iter().flat_map(|world| world.files.values());
    let sources = Sources::of(files.collect(), &state.content_store).await?;
    let (worlds, folder) = (worlds.clone(), Arc::clone(folder));
    let cancelled = CancellationToken::new();
    let _cancels = cancelled.clone().drop_guard();
    let write = move || -> crate::Result<()> {
        for NewWorld {
            folder: world,
            files,
        } in new
        {
            for (path, file) in files {
                if cancelled.is_cancelled() {
                    return Ok(());
                }
                let target = worlds.target(&format!("{world}/{path}"))?;
                if let Some(target) = target {
                    folder.write(&target, &mut sources.open(&file)?)?;
                }
            }
        }
        Ok(())
    };
    let (locks, id) =
        (Arc::clone(&state.instance_locks), instance_id.to_owned());
    tokio::spawn(async move {
        locks.content(&id, tokio::task::spawn_blocking(write)).await
    })
    .await??
}
