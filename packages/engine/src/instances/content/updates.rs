use super::Content;
use crate::modrinth::{FileUpdates, release_channel};
use crate::state::instances::{
    ContentEntry, InstanceFile,
    adapters::sqlite::{content_rows, instance_rows},
};
use crate::state::{CacheBehaviour, CachedEntry, ProjectType, ReleaseChannel};
use std::collections::HashMap;

use super::sync::project_type_for_file;

#[derive(Clone, Debug)]
pub(crate) struct ContentUpdate {
    pub project_id: String,
    pub relative_path: String,
    pub current_version_id: String,
    pub update_version_id: String,
}

#[derive(Clone, Debug)]
struct UpdateCandidate {
    entry: Option<ContentEntry>,
    file: InstanceFile,
    project_type: ProjectType,
    current_version_id: String,
}

impl Content {
    pub(crate) async fn check_content_updates(
        &self,
        instance_id: &str,
        cache_behaviour: Option<CacheBehaviour>,
    ) -> crate::Result<Vec<ContentUpdate>> {
        self.sync_content_files(instance_id).await?;
        self.check_content_updates_with_cache_behaviours(
            instance_id,
            cache_behaviour,
            cache_behaviour,
        )
        .await
    }

    pub(crate) async fn refresh_content_updates(
        &self,
        instance_id: &str,
    ) -> crate::Result<()> {
        // The watcher skips a server's world, so data packs copied into it are only found here.
        self.sync_content_files(instance_id).await?;
        tokio::try_join!(
            self.check_content_updates_with_cache_behaviours(
                instance_id,
                None,
                Some(CacheBehaviour::Bypass)
            ),
            self.refresh_linked_modpack_update(instance_id),
        )?;
        // The live content list reads the updates this stored, but nothing else tells it.
        crate::changes::content(&self.pool, instance_id);

        Ok(())
    }

    async fn check_content_updates_with_cache_behaviours(
        &self,
        instance_id: &str,
        cache_behaviour: Option<CacheBehaviour>,
        update_cache_behaviour: Option<CacheBehaviour>,
    ) -> crate::Result<Vec<ContentUpdate>> {
        let instance =
            instance_rows::get_instance_by_id(instance_id, &self.pool)
                .await?
                .ok_or(crate::ErrorKind::InputError(
                    "unknown instance".to_string(),
                ))?;
        let content_set =
            content_rows::get_applied_content_set(&instance.id, &self.pool)
                .await?
                .ok_or(crate::ErrorKind::InputError(format!(
                    "instance {} has no applied content set",
                    instance.id
                )))?;
        let entries =
            content_rows::get_content_entries(&content_set.id, &self.pool)
                .await?;
        let entries_by_file_id = entries
            .iter()
            .filter_map(|entry| {
                entry.file_id.as_deref().map(|file_id| (file_id, entry))
            })
            .collect::<HashMap<_, _>>();
        let files =
            content_rows::get_instance_files(&instance.id, &self.pool).await?;
        let hashes = files
            .iter()
            .map(|file| file.sha1.as_str())
            .collect::<Vec<_>>();
        let file_info = CachedEntry::get_file_many(
            &hashes,
            cache_behaviour,
            &self.pool,
            &self.api_semaphore,
            &self.sessions,
        )
        .await?;
        let file_info_by_hash = file_info
            .into_iter()
            .map(|file| (file.hash.clone(), file))
            .collect::<HashMap<_, _>>();
        let candidates = files
            .into_iter()
            .filter_map(|file| {
                let project_type = project_type_for_file(&file)?;
                let metadata = file_info_by_hash.get(&file.sha1)?;
                Some(UpdateCandidate {
                    entry: entries_by_file_id
                        .get(file.id.as_str())
                        .copied()
                        .cloned(),
                    file,
                    project_type,
                    current_version_id: metadata.version_id.clone(),
                })
            })
            .collect::<Vec<_>>();

        if candidates.is_empty() {
            return Ok(Vec::new());
        }

        let installed_channels = self
            .installed_update_channels(&candidates, cache_behaviour)
            .await?;
        let files = candidates
            .iter()
            .map(|candidate| {
                file_updates(
                    &candidate.file.sha1,
                    candidate.project_type,
                    effective_update_channel(
                        instance.update_channel,
                        installed_channels.get(&candidate.file.sha1).copied(),
                    ),
                    &content_set.game_version,
                    content_set.loader.as_str(),
                )
            })
            .collect::<Vec<_>>();
        let mut updates_by_hash = self
            .modrinth
            .fresh_if(update_cache_behaviour == Some(CacheBehaviour::Bypass))
            .updates(&files)
            .await?;

        let mut output = Vec::new();
        for candidate in candidates {
            let update_version_id = updates_by_hash
                .remove(&candidate.file.sha1)
                .unwrap_or_default()
                .into_iter()
                .find(|version| {
                    let metadata = &file_info_by_hash[&candidate.file.sha1];
                    let project_id = candidate
                        .entry
                        .as_ref()
                        .and_then(|entry| entry.project_id.as_deref())
                        .unwrap_or(&metadata.project_id);
                    version.id != candidate.current_version_id
                        && metadata.project_id == project_id
                        && version.project_id == project_id
                })
                .map(|version| version.id);

            if let Some(entry) = &candidate.entry {
                content_rows::upsert_content_update_check(
                    &entry.id,
                    instance.update_channel,
                    update_version_id.as_deref(),
                    &self.pool,
                )
                .await?;
            }

            if let Some(update_version_id) = update_version_id {
                output.push(ContentUpdate {
                    project_id: file_info_by_hash[&candidate.file.sha1]
                        .project_id
                        .clone(),
                    relative_path: candidate.file.relative_path,
                    current_version_id: candidate.current_version_id,
                    update_version_id,
                });
            }
        }

        Ok(output)
    }

    async fn installed_update_channels(
        &self,
        candidates: &[UpdateCandidate],
        cache_behaviour: Option<CacheBehaviour>,
    ) -> crate::Result<HashMap<String, ReleaseChannel>> {
        let version_ids = candidates
            .iter()
            .map(|candidate| candidate.current_version_id.as_str())
            .collect::<Vec<_>>();
        let versions = self
            .modrinth
            .fresh_if(cache_behaviour == Some(CacheBehaviour::Bypass))
            .versions(&version_ids)
            .await?;
        let channels_by_version_id = versions
            .into_iter()
            .map(|version| (version.id, release_channel(&version.version_type)))
            .collect::<HashMap<_, _>>();

        Ok(candidates
            .iter()
            .filter_map(|candidate| {
                channels_by_version_id
                    .get(&candidate.current_version_id)
                    .copied()
                    .map(|channel| (candidate.file.sha1.clone(), channel))
            })
            .collect())
    }
}

fn effective_update_channel(
    preferred: ReleaseChannel,
    installed: Option<ReleaseChannel>,
) -> ReleaseChannel {
    installed.map_or(preferred, |channel| preferred.least_stable(channel))
}

/// Which updates to look for: a mod's are its instance's loader's, other content's are those its
/// type installs on.
pub(super) fn file_updates(
    hash: &str,
    project_type: ProjectType,
    channel: ReleaseChannel,
    game_version: &str,
    loader: &str,
) -> FileUpdates {
    FileUpdates {
        hash: hash.to_owned(),
        loaders: if project_type == ProjectType::Mod {
            vec![loader]
        } else {
            project_type.get_loaders().to_vec()
        }
        .into_iter()
        .filter(|loader| !loader.is_empty())
        .map(str::to_owned)
        .collect(),
        channel,
        game_version: game_version.to_owned(),
    }
}
