//! Caches mod translations and remembers which JAR supplied each setting.

mod archive;
mod origins;
mod sources;
mod storage;

use super::catalog::{is_never_sync_key, setting_by_file_key};
use super::options_file::{GameOptionsDocument, options_path, read_document};
use crate::state::Desktop;
use engine::state::InstanceMetadata;
use serde::{Deserialize, Serialize};
use sources::{ArchiveSource, Snapshot};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::sync::Notify;

#[derive(Default)]
pub(crate) struct GameLocaleIndexer {
    notify: Notify,
    started: AtomicBool,
}

#[derive(Clone, Serialize, Deserialize)]
struct Observation {
    snapshot: String,
    raw_key: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct Origin {
    instance_id: String,
    game_version: String,
    archive: ArchiveSource,
    nested_path: String,
    translation_key: String,
    choices: BTreeMap<String, String>,
}

struct Candidate {
    snapshot_id: String,
    snapshot: Snapshot,
    keys: BTreeMap<String, String>,
}

impl GameLocaleIndexer {
    pub(crate) fn queue(&self) {
        self.notify.notify_one();
    }
}

/// Reindexes mod setting labels soon, once for any number of calls before it runs.
pub fn queue_game_locale_index(state: &Desktop) {
    state.synced_options().locales.queue();
}

pub(crate) fn start_game_locale_indexer(state: Desktop) {
    if state
        .synced_options()
        .locales
        .started
        .swap(true, Ordering::AcqRel)
    {
        return;
    }
    state.synced_options().locales.notify.notify_one();
    tokio::spawn(async move {
        loop {
            state.synced_options().locales.notify.notified().await;
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            if let Err(error) = index_installed_sources(&state).await {
                tracing::warn!(%error, "Game setting locales: indexing failed");
            }
        }
    });
}

fn mod_translation_key(raw_key: &str) -> Option<&str> {
    if setting_by_file_key(raw_key).is_some() || is_never_sync_key(raw_key) {
        return None;
    }
    raw_key.strip_prefix("key_")
}

fn document_keys(document: &GameOptionsDocument) -> BTreeMap<String, String> {
    document
        .effective_entries()
        .keys()
        .filter(|key| mod_translation_key(key).is_some())
        .map(|key| (format!("external:{key}"), (*key).to_owned()))
        .collect()
}

pub(super) fn has_localizable_mod_settings(
    document: &GameOptionsDocument,
) -> bool {
    document
        .effective_entries()
        .keys()
        .any(|key| mod_translation_key(key).is_some())
}

/// Records mod JAR hashes before saving new options.
pub(super) async fn capture_observation(
    metadata: &InstanceMetadata,
    state: &Desktop,
) -> Option<String> {
    match sources::snapshot_instance(metadata, state).await {
        Ok(id) => Some(id),
        Err(error) => {
            tracing::warn!(%error, instance_id = metadata.instance.id,
				"Game setting locales: snapshot capture failed");
            None
        }
    }
}

pub(super) async fn record_observations(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    metadata: &InstanceMetadata,
    document: &GameOptionsDocument,
    snapshot: Option<&str>,
) {
    let Some(snapshot) = snapshot else {
        return;
    };
    for (id, raw_key) in document_keys(document) {
        let observation = Observation {
            snapshot: snapshot.to_owned(),
            raw_key,
        };
        if let Err(error) = storage::observe(
            tx,
            "",
            &id,
            &metadata.instance.id,
            &metadata.applied_content_set.game_version,
            &observation,
        )
        .await
        {
            tracing::warn!(%error, "Could not record game-setting translation provenance");
        }
    }
}

#[tracing::instrument(skip_all, err)]
async fn index_installed_sources(state: &Desktop) -> engine::Result<()> {
    let mut instances =
        crate::synced_options::state::list_instances(state).await?;
    instances.sort_by(|a, b| a.instance.id.cmp(&b.instance.id));
    let mut candidates = Vec::new();
    let mut resolver = origins::OriginResolver::default();
    for metadata in instances {
        if super::super::sync_files_are_protected(&metadata) {
            continue;
        }
        let document = match read_document(&options_path(&metadata, state))
            .await
        {
            Ok((document, _)) => document,
            Err(error)
                if error.chain().any(|cause| {
                    cause
                        .downcast_ref::<engine::util::io::IOError>()
                        .map(|error| error.kind())
                        .or_else(|| {
                            cause
                                .downcast_ref::<std::io::Error>()
                                .map(|error| error.kind())
                        })
                        == Some(std::io::ErrorKind::NotFound)
                }) =>
            {
                continue;
            }
            Err(error) => {
                tracing::warn!(%error, instance_id = metadata.instance.id, "Game setting locales: options file read failed");
                continue;
            }
        };
        let keys = document_keys(&document);
        if keys.is_empty() {
            continue;
        }
        let Some(snapshot_id) = capture_observation(&metadata, state).await
        else {
            continue;
        };
        let snapshot = match sources::load_snapshot(state, &snapshot_id).await {
            Ok(snapshot) => snapshot,
            Err(error) => {
                tracing::warn!(%error, instance_id = metadata.instance.id, %snapshot_id,
					"Could not load game-setting locale snapshot");
                continue;
            }
        };
        resolver
            .index_snapshot(state, &snapshot_id, snapshot.clone())
            .await?;
        let mut tx = state.db().begin_with("BEGIN IMMEDIATE").await?;
        for (id, key) in &keys {
            let observation = Observation {
                snapshot: snapshot_id.clone(),
                raw_key: key.clone(),
            };
            storage::observe(
                &mut tx,
                &metadata.instance.id,
                id,
                &metadata.instance.id,
                &snapshot.game_version,
                &observation,
            )
            .await?;
        }
        tx.commit().await?;
        candidates.push(Candidate {
            snapshot_id,
            snapshot,
            keys,
        });
    }
    let rows = storage::load(state.db(), None).await?;
    for row in rows {
        if row.origin.is_some() {
            continue;
        }
        let mut observations = Vec::new();
        if let Some(observation) = &row.observation {
            observations.push(observation.clone());
        } else {
            let mut matching: Vec<_> = candidates
                .iter()
                .filter(|c| {
                    (row.scope.is_empty()
                        || row.scope == c.snapshot.instance_id)
                        && c.keys.contains_key(&row.option_id)
                        && (row.backfilled
                            || row
                                .source_instance_id
                                .as_ref()
                                .is_none_or(|id| *id == c.snapshot.instance_id)
                                && row.source_game_version.as_ref().is_none_or(
                                    |v| *v == c.snapshot.game_version,
                                ))
                })
                .collect();
            matching.sort_by_key(|c| {
                (
                    row.source_instance_id.as_deref()
                        != Some(c.snapshot.instance_id.as_str()),
                    row.source_game_version.as_deref()
                        != Some(c.snapshot.game_version.as_str()),
                    c.snapshot.instance_id.clone(),
                )
            });
            observations.extend(matching.into_iter().map(|c| Observation {
                snapshot: c.snapshot_id.clone(),
                raw_key: c.keys[&row.option_id].clone(),
            }));
        }
        for observation in observations {
            match resolver.resolve(state, &observation).await {
                Ok(Some(origin)) => {
                    storage::pin(state.db(), &row, &origin).await?;
                    break;
                }
                Ok(None) => {}
                Err(error) => {
                    tracing::warn!(%error, scope = row.scope, option_id = row.option_id,
					snapshot_id = observation.snapshot, "Game setting locales: origin resolution failed")
                }
            }
        }
    }
    Ok(())
}

fn is_plain_label(value: &str) -> bool {
    !value.trim().is_empty() && !value.contains('%') && !value.contains('§')
}
