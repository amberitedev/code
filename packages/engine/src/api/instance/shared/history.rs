//! The owner's local history of a share: each version this App pushed, kept with its files in the
//! App's content store (`crate::sharing::history`). The History tab reads it, and restoring a
//! version reads only it, never the pool.

use super::diff::*;
use super::install::shared_instance_install_data;
use super::publish::*;
use super::types::*;
use super::*;
use crate::sharing::history::{
    self, HistoryEntry, HistoryError, HistoryStore, SharedInstanceHistoryEntry,
    restore::Carried,
};
use crate::sharing::push::Pushed;
use std::path::{Path, PathBuf};

/// How many entries each share keeps: a number, or `all`. Unset keeps
/// [`history::DEFAULT_KEPT`].
const KEPT_SETTING: &str = "share_history_kept";

/// The App's history: entries in the App's database, files retained in the content store.
struct AppHistory<'a>(&'a Engine);

impl HistoryStore for AppHistory<'_> {
    type Error = crate::Error;

    fn db(&self) -> &sqlx::SqlitePool {
        self.0.pool.pool()
    }

    async fn kept(&self) -> crate::Result<Option<usize>> {
        let setting =
            crate::state::content_store::setting(&self.0.pool, KEPT_SETTING)
                .await?;
        Ok(match setting.as_deref() {
            None => Some(history::DEFAULT_KEPT),
            Some("all") => None,
            Some(kept) => Some(kept.parse().map_err(|_| {
                crate::ErrorKind::InputError(format!(
                    "the kept versions setting {kept} is invalid"
                ))
            })?),
        })
    }

    async fn store_file(&self, path: &Path) -> crate::Result<String> {
        Ok(self.0.content_store.store_file(path).await?.metadata.sha512)
    }

    async fn blob_path(&self, blob: &str) -> crate::Result<Option<PathBuf>> {
        Ok(self
            .0
            .content_store
            .lookup(Some(blob), None)
            .await?
            .map(|stored| stored.path))
    }

    async fn retain(&self, owner: &str, blobs: &[String]) -> crate::Result<()> {
        self.0
            .content_store
            .retain(history::OWNER_KIND, owner, blobs)
            .await
    }

    async fn release(&self, owner: &str) -> crate::Result<()> {
        self.0
            .content_store
            .release(history::OWNER_KIND, owner)
            .await
    }
}

fn history_error(error: HistoryError<crate::Error>) -> crate::Error {
    match error {
        HistoryError::Store(error) => error,
        error => crate::ErrorKind::InputError(error.to_string()).into(),
    }
}

/// Records a push of `share_id`, naming what it changed over the version before it
/// (`crate::sharing::history::record_push`).
pub(super) async fn record_push(
    share_id: &str,
    content: &VersionContent,
    pushed: &Pushed,
    state: &Engine,
) {
    let after = InstanceVersion {
        manifest: VersionManifest {
            content: content.clone(),
            version_hash: shared::Hash([0; 32]).into(),
            external_files: pushed.external_files.clone(),
        },
        version: pushed.version,
        ready: true,
        download: None,
        upload: None,
        reports: None,
    };
    let diffs = async {
        shared_version_diffs(pushed.previous.as_ref(), &after, state)
            .await
            .map(|(diffs, _)| diffs)
    };
    history::record_push(&AppHistory(state), share_id, content, pushed, diffs)
        .await;
}

/// Deletes the whole history of `share_id`, once the share is gone.
pub async fn forget_share_history(
    share_id: &str,
    state: &Engine,
) -> crate::Result<()> {
    history::prune(&AppHistory(state), share_id, Some(0)).await
}

/// The instance's share history, newest first. Only its owner has one; an instance with no share
/// has none.
#[tracing::instrument(skip(state))]
pub async fn get_shared_instance_history(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<Vec<SharedInstanceHistoryEntry>> {
    let Some(attachment) = shared_attachment(instance_id, state).await? else {
        return Ok(Vec::new());
    };
    if attachment.role != SharedInstanceRole::Owner {
        return Ok(Vec::new());
    }
    Ok(history::list(&AppHistory(state), &attachment.id)
        .await?
        .into_iter()
        .map(SharedInstanceHistoryEntry::from)
        .collect())
}

/// An entry as the share version it recorded, for the code that reads versions. Its files are
/// read from the history, so it names no pool.
fn entry_version(entry: &HistoryEntry) -> InstanceVersion {
    InstanceVersion {
        manifest: VersionManifest {
            content: entry.content.clone(),
            version_hash: shared::Hash([0; 32]).into(),
            external_files: entry.manifest().cloned().collect(),
        },
        version: entry.version,
        ready: true,
        download: None,
        upload: None,
        reports: None,
    }
}

/// A carried file as the App keys its content, or `None` for a config.
fn carried_file(file: &ExternalFile) -> Option<(ProjectType, String)> {
    ProjectType::from_name(&file.file_type)
        .map(|project_type| (project_type, file.file_name.clone()))
}

/// What updating the owner's instance to `version`, pushed from another computer, may replace of
/// their own content, without projects.
pub(super) async fn update_replaces(
    share_id: &str,
    version: &InstanceVersion,
    state: &Engine,
) -> crate::Result<Carried<(ProjectType, String)>> {
    let last = history::latest(&AppHistory(state), share_id).await?;
    let manifest = &version.manifest;
    let ids = last
        .iter()
        .flat_map(|last| &last.content.modrinth_ids)
        .chain(&manifest.content.modrinth_ids);
    let files = last
        .iter()
        .flat_map(HistoryEntry::manifest)
        .chain(&manifest.external_files);
    Ok(Carried::new(ids.cloned(), files.filter_map(carried_file)))
}

/// What putting the owner's instance back to `version` applies.
pub(crate) async fn restore_data(
    state: &Engine,
    instance_id: &str,
    version: i32,
) -> crate::Result<crate::install::SharedInstanceInstallData> {
    let metadata = crate::state::get_instance(instance_id, &state.pool)
        .await?
        .ok_or(crate::ErrorKind::InputError("unknown instance".to_string()))?;
    let attachment = owner_attachment(instance_id, state).await?;
    let plan =
        history::restore_plan(&AppHistory(state), &attachment.id, version)
            .await
            .map_err(history_error)?;
    let restored = entry_version(&plan.entry);
    let carried = Carried::of(&plan, carried_file);
    let mut data = shared_instance_install_data(
        &attachment.id,
        attachment.manager_id.clone(),
        attachment.server_manager_name.clone(),
        attachment.server_manager_icon_url.clone(),
        None,
        None,
        metadata.instance.name,
        restored,
        plan.configs,
        Some(&plan.files),
        state,
    )
    .await?;
    data.replaces = Some(carried);
    Ok(data)
}

/// Deletes `version` from the instance's share history. The newest entry is the last push, so it
/// stays (`crate::sharing::history::delete_older`).
#[tracing::instrument(skip(state))]
pub async fn delete_shared_instance_version(
    state: &Engine,
    instance_id: &str,
    version: i32,
) -> crate::Result<()> {
    let attachment = owner_attachment(instance_id, state).await?;
    history::delete_older(&AppHistory(state), &attachment.id, version)
        .await
        .map_err(history_error)?;
    crate::changes::share(state, instance_id);
    Ok(())
}

/// How many versions each share's history keeps, and how many each has now.
#[tracing::instrument(skip(state))]
pub async fn get_shared_history_settings(
    state: &Engine,
) -> crate::Result<SharedHistorySettings> {
    Ok(SharedHistorySettings {
        kept: AppHistory(state).kept().await?,
        entries: history::counts(state.pool.pool()).await?,
    })
}

/// Keeps the newest `kept` versions of every share's history, all of them when `None`, and
/// deletes the rest now.
#[tracing::instrument(skip(state))]
pub async fn set_shared_history_kept(
    state: &Engine,
    kept: Option<usize>,
) -> crate::Result<SharedHistorySettings> {
    let value = kept.map_or_else(|| "all".to_string(), |kept| kept.to_string());
    crate::state::content_store::set_setting(&state.pool, KEPT_SETTING, &value)
        .await?;
    let store = AppHistory(state);
    for share_id in history::counts(state.pool.pool()).await?.into_keys() {
        history::prune(&store, &share_id, kept).await?;
    }
    get_shared_history_settings(state).await
}

async fn attachment(
    instance_id: &str,
    state: &Engine,
) -> crate::Result<SharedInstanceAttachment> {
    shared_attachment(instance_id, state).await?.ok_or_else(|| {
        crate::ErrorKind::InputError(
            "instance is not attached to a shared instance".to_string(),
        )
        .into()
    })
}

async fn owner_attachment(
    instance_id: &str,
    state: &Engine,
) -> crate::Result<SharedInstanceAttachment> {
    let attachment = attachment(instance_id, state).await?;
    if attachment.role != SharedInstanceRole::Owner {
        bail!(crate::ErrorKind::InputError(
            "only the owner has a shared instance's history".to_string(),
        ));
    }
    Ok(attachment)
}
