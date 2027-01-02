use super::{ContentError, ContentFiles, FileStamp};
use crate::adapters::sqlite::content_rows::{self, EntrySides, TrackedFile};
use crate::adapters::sqlite::instance_rows;
use crate::addon_files::server_addon_type;
use crate::apply::{
    Bytes, Current, FileChange, Listed, Old, OnDisk, Plan, Ready, RowChanges,
};
use crate::content_store::{
    FileContent, StoreError, StoredFileHandle, content_file_path,
    file_path_on_disk, is_content_path, is_managed_content_path,
};
use crate::{
    ContentProblem, ContentRequirement, ContentSourceKind, Instance,
    InstanceFile, ProjectType, RecordError,
};
use chrono::Utc;
use shared::Side;
use std::collections::BTreeSet;
use std::sync::Arc;

#[derive(Clone, Copy)]
pub struct ContentOrigin<'a> {
    pub project_id: &'a str,
    pub version_id: &'a str,
}

pub struct InstallContent<'a> {
    pub requested_path: &'a str,
    pub stored_file: &'a StoredFileHandle,
    pub project_type: ProjectType,
    pub source_kind: ContentSourceKind,
    pub origin: Option<ContentOrigin<'a>>,
    pub enabled_override: Option<bool>,
    pub previous_path: Option<&'a str>,
}

impl ContentFiles {
    /// Runs `work` on the instance, holding its content lock and the store's files until it ends.
    pub(super) async fn with_instance<T, F>(
        &self,
        instance_id: &str,
        work: impl FnOnce(Instance) -> F,
    ) -> Result<T, ContentError>
    where
        F: Future<Output = Result<T, ContentError>>,
    {
        let work = async {
            let instance =
                instance_rows::get_instance_by_id(instance_id, &self.pool)
                    .await?
                    .ok_or(RecordError::NoInstance)?;
            crate::apply::settle(self, &instance).await?;
            work(instance).await
        };
        let work = self.content_store.with_files(work);
        self.instance_locks.content(instance_id, work).await
    }

    /// Adds a mod or pack, or puts it in place of the one at `previous_path`: the files and the rows
    /// together, or neither.
    pub async fn install_stored_file(
        self: &Arc<Self>,
        instance_id: &str,
        request: InstallContent<'_>,
    ) -> Result<String, ContentError> {
        let stored = request.stored_file.clone();
        let (_, sha1) =
            crate::content_hash::sha1_file_async(stored.path()).await?;
        let path = canonical_content_path(request.requested_path).to_owned();
        let previous = request.previous_path.map(canonical_content_path);
        let origin = request.origin.map(|origin| {
            (origin.project_id.to_owned(), origin.version_id.to_owned())
        });
        let wanted = Install {
            requested: request.requested_path.to_owned(),
            previous: previous.map(str::to_owned),
            on: request.enabled_override,
            file: TrackedFile {
                relative_path: path.clone(),
                source_kind: request.source_kind,
                sha1,
                size: stored.size(),
                project_id: origin.as_ref().map(|(project, _)| project.clone()),
                version_id: origin.map(|(_, version)| version),
            },
            stored,
        };
        let asked = [Some(&path), wanted.previous.as_ref()];
        let asked = asked.into_iter().flatten().cloned().collect();
        self.apply_to_one(instance_id, asked, move |current, listed| {
            Ok((plan_install(current, listed, &wanted)?, ()))
        })
        .await?;
        Ok(path)
    }

    /// Turns a mod or pack on or off: the name of its file and its row together, or neither.
    pub async fn toggle_disable_project(
        self: &Arc<Self>,
        instance_id: &str,
        project_path: &str,
        desired_enabled: Option<bool>,
    ) -> Result<String, ContentError> {
        let path = canonical_content_path(project_path).to_owned();
        if !is_content_path(&path) {
            return Err(ContentProblem::NotFound.into());
        }
        if self
            .turn_off_missing(instance_id, &path, desired_enabled)
            .await?
        {
            return Ok(path);
        }
        let row = content_rows::get_instance_file_by_relative_path(
            instance_id,
            &path,
            &self.pool,
        )
        .await?
        .ok_or(ContentProblem::NotFound)?;
        let found = self.adopt(instance_id, &path).await?;
        let is_edited = found
            .as_ref()
            .is_some_and(|found| found.adopted.as_ref() != Some(&row.sha1));
        let copy = match self.content_store.file_content(&row).await? {
            FileContent::Stored { stored_file, .. } if !is_edited => {
                Some(LibraryCopy {
                    stored: stored_file,
                    adopted: None,
                })
            }
            _ => found,
        };
        let asked = BTreeSet::from([path.clone()]);
        let at = path.clone();
        self.apply_to_one(instance_id, asked, move |current, listed| {
            let copy = copy.as_ref();
            let plan =
                plan_switch(current, listed, &at, desired_enabled, copy)?;
            Ok((plan, ()))
        })
        .await?;
        Ok(path)
    }

    /// Puts the file that is at `path` in the library, on or off. `None` when there is none.
    async fn adopt(
        &self,
        instance_id: &str,
        path: &str,
    ) -> Result<Option<LibraryCopy>, ContentError> {
        let instance =
            instance_rows::get_instance_by_id(instance_id, &self.pool)
                .await?
                .ok_or(RecordError::NoInstance)?;
        for on in [true, false] {
            let place = self
                .content_store
                .instance_place(&instance.path, &file_path_on_disk(path, on))
                .await?;
            if place.metadata().await?.is_some_and(|found| found.is_file()) {
                let stored =
                    self.content_store.store_instance_file(&place).await?;
                let (_, sha1) =
                    crate::content_hash::sha1_file_async(stored.path()).await?;
                let adopted = Some(sha1);
                return Ok(Some(LibraryCopy { stored, adopted }));
            }
        }
        Ok(None)
    }

    /// Turns off a mod or pack whose file is gone, so there is only its row to change. False when
    /// there is a file, or it is to be turned on.
    async fn turn_off_missing(
        &self,
        instance_id: &str,
        path: &str,
        desired_enabled: Option<bool>,
    ) -> Result<bool, ContentError> {
        self.with_instance(instance_id, |instance| async move {
            let row = content_rows::get_instance_file_by_relative_path(
                instance_id,
                path,
                &self.pool,
            )
            .await?
            .ok_or(ContentProblem::NotFound)?;
            // On a server, a missing one is a file of its pack for players only.
            let is_server = instance.kind.is_server();
            if is_server && row.missing {
                return Err(ContentProblem::NotFound.into());
            }
            if desired_enabled.unwrap_or(!row.enabled) {
                return Ok(false);
            }
            for on in [true, false] {
                let place = file_path_on_disk(path, on);
                let place = self
                    .content_store
                    .instance_place(&instance.path, &place)
                    .await?;
                if place.metadata().await?.is_some() {
                    return Ok(false);
                }
            }
            let row = InstanceFile {
                enabled: false,
                missing: !is_server,
                modified_at: Utc::now(),
                ..row
            };
            self.pool
                .with_transaction(async |tx| {
                    content_rows::upsert_instance_file(&row, &mut *tx).await?;
                    if let Some(set) = &instance.applied_content_set_id {
                        content_rows::set_content_entry_enabled_for_file(
                            set, &row.id, false, &mut *tx,
                        )
                        .await?;
                    }
                    Ok::<_, ContentError>(())
                })
                .await?;
            crate::commands::mark_shared_instance_stale(
                instance_id,
                &self.pool,
            )
            .await?;
            Ok(true)
        })
        .await
    }

    /// Removes a mod or pack: its file and its row together, or neither.
    pub async fn remove_project(
        self: &Arc<Self>,
        instance_id: &str,
        project_path: &str,
    ) -> Result<(), ContentError> {
        let canonical = canonical_content_path(project_path);
        ProjectType::get_from_parent_folder(canonical)
            .ok_or(ContentProblem::NotFound)?;
        if !is_content_path(project_path) {
            return Err(StoreError::NotContent.into());
        }
        let asked = BTreeSet::from([canonical.to_owned()]);
        let path = project_path.to_owned();
        self.apply_to_one(instance_id, asked, move |current, listed| {
            Ok((plan_removal(current, listed, &path)?, ()))
        })
        .await
    }

    /// Remembers the hash of a file that was just placed. Call this with the content locked, or the
    /// file may be another one by now.
    pub(crate) async fn save_hash(
        &self,
        instance: &Instance,
        path: &str,
        sha1: String,
    ) -> Result<(), ContentError> {
        let place = self
            .content_store
            .instance_place(&instance.path, path)
            .await?;
        let metadata = place.open().await?.metadata()?;
        let path = format!("{}/{path}", instance.path);
        let stamp = FileStamp::new(path, &metadata)?;
        self.hashes.set(&stamp, sha1).await?;
        Ok(())
    }
}

fn canonical_content_path(path: &str) -> &str {
    path.trim_end_matches(".disabled")
}

struct Install {
    /// Ends in `.disabled` when it is to be turned off.
    requested: String,
    previous: Option<String>,
    on: Option<bool>,
    file: TrackedFile,
    /// Held, so the library keeps it until it is placed.
    stored: StoredFileHandle,
}

fn plan_install(
    current: &Current,
    listed: &[Listed],
    wanted: &Install,
) -> Result<Plan, ContentError> {
    let path = wanted.file.relative_path.as_str();
    let previous = wanted.previous.as_deref();
    let is_server = current.side == Side::Server;
    // A server's plugins and world datapacks are addons too.
    if !is_managed_content_path(path)
        && !(is_server && server_addon_type(path).is_some())
    {
        return Err(ContentError::Destination);
    }
    if !is_content_path(path) {
        return Err(StoreError::NotContent.into());
    }
    for Listed { file, .. } in listed {
        let registered = canonical_content_path(&file.relative_path);
        if registered != path
            && registered.eq_ignore_ascii_case(path)
            && Some(registered) != previous
        {
            return Err(ContentError::OnlyCaseDiffers {
                path: path.to_owned(),
                registered: registered.to_owned(),
            });
        }
    }
    let row = find(listed, previous.unwrap_or(path));
    if previous.is_some() && row.is_none() {
        return Err(ContentError::ChangedMeanwhile);
    }
    if previous.is_some_and(|previous| previous != path)
        && find(listed, path).is_some()
    {
        return Err(ContentError::NameTaken);
    }
    let old = row.map_or_else(
        || wanted.requested.clone(),
        |row| content_file_path(&row.file),
    );
    // Someone may have turned it on or off by hand.
    let other = file_path_on_disk(&old, old.ends_with(".disabled"));
    let old = if is_file(current, &old)? {
        Some(old)
    } else if is_file(current, &other)? {
        Some(other)
    } else {
        None
    };
    let was_on = row.map(|row| {
        old.as_ref()
            .map_or(row.file.enabled, |old| !old.ends_with(".disabled"))
    });
    let on = wanted.on.unwrap_or_else(|| match previous {
        Some(_) => was_on.unwrap_or(false),
        None => {
            !wanted.requested.ends_with(".disabled") && was_on.unwrap_or(true)
        }
    });

    let mut plan = no_change();
    let place = file_path_on_disk(path, on);
    let file = ready(&wanted.stored, &wanted.file.sha1)?;
    plan.files.push(match old {
        Some(old) => FileChange::Replace {
            moved_from: (old != place).then_some(old),
            path: place,
            file,
            old: Old::Gone,
        },
        None => FileChange::Add { path: place, file },
    });

    let sides = row.map(|row| row.tracked().1).unwrap_or_default();
    let sides = if is_server && previous.is_some() {
        // Another version is on for the same sides as the one it replaces.
        sides.as_on_disk(on)
    } else {
        EntrySides {
            enabled: on,
            server_requirement: ContentRequirement::Required,
            client_requirement: ContentRequirement::Required,
            ..sides
        }
    };
    if let Some(row) = row {
        revive(&mut plan, &row.file, path);
    }
    let row = Some((wanted.file.clone(), sides));
    plan.rows.tracked.insert(path.to_owned(), row);
    Ok(plan)
}

/// The library's copy of a mod or pack that is switched.
struct LibraryCopy {
    stored: StoredFileHandle,
    /// The SHA-1 of a file that its row does not name in the library yet.
    adopted: Option<String>,
}

fn plan_switch(
    current: &Current,
    listed: &[Listed],
    path: &str,
    desired: Option<bool>,
    copy: Option<&LibraryCopy>,
) -> Result<Plan, ContentError> {
    let row = find(listed, path).ok_or(ContentProblem::NotFound)?;
    super::sync::project_type_for_file(&row.file)
        .ok_or(ContentProblem::NotFound)?;
    let on = desired.unwrap_or(!row.file.enabled);
    let (mut file, mut sides) = row.tracked();
    sides.enabled = on;
    if on {
        sides.server_requirement = ContentRequirement::Required;
    }

    let mut plan = no_change();
    let is_there = |on| is_file(current, &file_path_on_disk(path, on));
    match (is_there(true)?, is_there(false)?) {
        (true, true) => return Err(ContentProblem::Damaged.into()),
        (false, false) if on => {
            let LibraryCopy { stored, adopted } =
                copy.ok_or(ContentProblem::Damaged)?;
            if let Some(sha1) = adopted {
                file.sha1.clone_from(sha1);
            }
            file.size = stored.size();
            plan.files.push(FileChange::Add {
                path: path.to_owned(),
                file: ready(stored, &file.sha1)?,
            });
        }
        // It went after `turn_off_missing` looked.
        (false, false) => {
            return Err(ContentError::EditedMeanwhile(path.to_owned()));
        }
        (is_on, _) if is_on != on => {
            let from = file_path_on_disk(path, is_on);
            let found = current.file(path).map(|found| found.sha1);
            let adopted = copy.filter(|copy| {
                copy.adopted.is_some() && copy.adopted.as_deref() == found
            });
            plan.files.push(match (adopted, found) {
                // Placed from the library, so its row names the copy there from now on.
                (Some(LibraryCopy { stored, .. }), Some(sha1)) => {
                    file.sha1 = sha1.to_owned();
                    file.size = stored.size();
                    FileChange::Replace {
                        path: file_path_on_disk(path, on),
                        file: ready(stored, sha1)?,
                        moved_from: Some(from),
                        old: Old::Gone,
                    }
                }
                _ => FileChange::Switch { path: from, on },
            });
        }
        _ => {}
    }
    revive(&mut plan, &row.file, path);
    plan.rows
        .tracked
        .insert(path.to_owned(), Some((file, sides)));
    Ok(plan)
}

fn find<'a>(listed: &'a [Listed], path: &str) -> Option<&'a Listed> {
    listed.iter().find(|row| row.file.relative_path == path)
}

fn ready(stored: &StoredFileHandle, sha1: &str) -> Result<Ready, StoreError> {
    Ok(Ready {
        from: Bytes::Library(stored.sha512.parse()?),
        sha1: sha1.to_owned(),
        size: stored.size(),
    })
}

/// `path` is the row's or, of one that is off, the file's.
fn plan_removal(
    current: &Current,
    listed: &[Listed],
    path: &str,
) -> Result<Plan, ContentError> {
    let canonical = canonical_content_path(path);
    let row = find(listed, path).or_else(|| {
        find(listed, canonical)
            .filter(|row| content_file_path(&row.file) == path)
    });
    let row = row.map(|row| &row.file);
    let mut at = row.map_or_else(|| path.to_owned(), content_file_path);
    // Someone may have turned it on or off by hand.
    let other = file_path_on_disk(&at, at.ends_with(".disabled"));
    let is_other_listed = listed
        .iter()
        .any(|row| content_file_path(&row.file) == other);
    if row.is_some() && !is_other_listed && !is_file(current, &at)? {
        at = other;
    }
    let mut plan = no_change();
    if is_file(current, &at)? {
        plan.files.push(FileChange::Remove {
            path: at,
            old: Old::Gone,
        });
    }
    // Added again by hand, it is theirs and not the pack's.
    let placed = row.map_or(canonical, |row| &row.relative_path);
    if current.placed.contains_key(placed) {
        plan.rows.placed.insert(placed.to_owned(), None);
    }
    if let Some(row) = row {
        let path = row.relative_path.clone();
        revive(&mut plan, row, &path);
        plan.rows.tracked.insert(path, None);
    }
    Ok(plan)
}

/// Whether a file is at `path`, as on disk.
fn is_file(current: &Current, path: &str) -> Result<bool, StoreError> {
    match current.disk.get(&current.key(path)) {
        Some(OnDisk::File { .. }) => Ok(true),
        Some(OnDisk::Folder | OnDisk::Other) => Err(StoreError::NotAFile(
            "a link or a folder is in the place of this content; move it away first",
        )),
        None => Ok(false),
    }
}

fn no_change() -> Plan {
    Plan {
        files: Vec::new(),
        worlds: Vec::new(),
        rows: RowChanges::default(),
        aside: String::new(),
    }
}

/// The row is at `path` from now on, and no longer counts as missing: a plan's other changes of rows
/// pass over those.
fn revive(plan: &mut Plan, row: &InstanceFile, path: &str) {
    if row.missing || row.relative_path != path {
        plan.rows
            .moved
            .insert(row.relative_path.clone(), path.to_owned());
    }
}
