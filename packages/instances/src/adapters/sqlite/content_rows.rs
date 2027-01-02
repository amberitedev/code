#![allow(dead_code)]

use crate::RecordError;
use crate::addon_files::server_addon_type;
use crate::{
    ContentEntry, ContentRequirement, ContentSet, ContentSetRemoteRef,
    ContentSetRemoteRefType, ContentSetStatus, ContentSetSyncProvider,
    ContentSetSyncState, ContentSetSyncStatus, ContentSourceKind,
    ContentUpdateCheck, InstanceFile,
};
use crate::{ModLoader, ProjectType, ReleaseChannel};
use chrono::{DateTime, TimeZone, Utc};
use rsfx::sql::Transaction;
use rsfx::sql_sqlite::SqliteClient;
use serde::{Deserialize, Serialize};
use sqlx::{Executor, Sqlite};
use std::collections::HashSet;
use uuid::Uuid;

#[derive(Debug, sqlx::FromRow)]
pub struct ContentSetRow {
    pub id: String,
    pub instance_id: String,
    pub name: String,
    pub source_kind: String,
    pub status: String,
    pub game_version: String,
    pub protocol_version: Option<i64>,
    pub loader: String,
    pub loader_version: Option<String>,
    pub created: i64,
    pub modified: i64,
}

impl TryFrom<ContentSetRow> for ContentSet {
    type Error = RecordError;

    fn try_from(row: ContentSetRow) -> Result<Self, RecordError> {
        Ok(Self {
            id: row.id,
            instance_id: row.instance_id,
            name: row.name,
            source_kind: ContentSourceKind::parse(&row.source_kind)?,
            status: ContentSetStatus::parse(&row.status)?,
            game_version: row.game_version,
            protocol_version: row.protocol_version.map(|value| value as u32),
            loader: ModLoader::from_string(&row.loader),
            loader_version: row.loader_version,
            created: timestamp(row.created),
            modified: timestamp(row.modified),
        })
    }
}

#[derive(Debug, sqlx::FromRow)]
pub struct ContentSetRemoteRefRow {
    pub content_set_id: String,
    pub ref_type: String,
    pub ref_id: String,
}

impl TryFrom<ContentSetRemoteRefRow> for ContentSetRemoteRef {
    type Error = RecordError;

    fn try_from(row: ContentSetRemoteRefRow) -> Result<Self, RecordError> {
        Ok(Self {
            content_set_id: row.content_set_id,
            ref_type: ContentSetRemoteRefType::parse(&row.ref_type)?,
            ref_id: row.ref_id,
        })
    }
}

#[derive(Debug, sqlx::FromRow)]
pub struct ContentSetSyncStateRow {
    pub content_set_id: String,
    pub provider: String,
    pub applied_update_id: Option<String>,
    pub latest_available_update_id: Option<String>,
    pub checked_at: Option<i64>,
    pub status: String,
    pub applied_backtrack_version: Option<String>,
}

impl TryFrom<ContentSetSyncStateRow> for ContentSetSyncState {
    type Error = RecordError;

    fn try_from(row: ContentSetSyncStateRow) -> Result<Self, RecordError> {
        Ok(Self {
            content_set_id: row.content_set_id,
            provider: ContentSetSyncProvider::parse(&row.provider)?,
            applied_update_id: row.applied_update_id,
            applied_backtrack_version: row.applied_backtrack_version,
            latest_available_update_id: row.latest_available_update_id,
            checked_at: row.checked_at.and_then(optional_timestamp),
            status: ContentSetSyncStatus::parse(&row.status)?,
        })
    }
}

#[derive(Debug, sqlx::FromRow)]
pub struct InstanceFileRow {
    pub id: String,
    pub instance_id: String,
    pub relative_path: String,
    pub file_name: String,
    pub enabled: i64,
    pub sha1: String,
    pub size: i64,
    pub missing: i64,
    pub added_at: i64,
    pub modified_at: i64,
}

impl TryFrom<InstanceFileRow> for InstanceFile {
    type Error = RecordError;

    fn try_from(row: InstanceFileRow) -> Result<Self, RecordError> {
        Ok(Self {
            id: row.id,
            instance_id: row.instance_id,
            relative_path: row.relative_path,
            file_name: row.file_name,
            enabled: row.enabled == 1,
            sha1: row.sha1,
            size: unsigned(row.size, "size")?,
            missing: row.missing == 1,
            added_at: timestamp(row.added_at),
            modified_at: timestamp(row.modified_at),
        })
    }
}

#[derive(Debug, Deserialize, Serialize, sqlx::FromRow)]
pub struct ContentEntryRow {
    pub id: String,
    pub instance_id: String,
    pub content_set_id: String,
    pub file_id: Option<String>,
    /// `None` for a pack file of a server outside a content folder, such as a config.
    pub project_type: Option<String>,
    pub project_id: Option<String>,
    pub version_id: Option<String>,
    pub source_kind: String,
    pub server_requirement: String,
    pub client_requirement: String,
    pub enabled: i64,
    pub sides_unlocked: i64,
    pub server_override: i64,
    pub added_at: i64,
    pub modified_at: i64,
}

impl TryFrom<ContentEntryRow> for ContentEntry {
    type Error = RecordError;

    fn try_from(row: ContentEntryRow) -> Result<Self, RecordError> {
        Ok(Self {
            id: row.id,
            instance_id: row.instance_id,
            content_set_id: row.content_set_id,
            file_id: row.file_id,
            project_type: project_type_from_str(
                row.project_type.as_deref().unwrap_or_default(),
            )?,
            project_id: row.project_id,
            version_id: row.version_id,
            source_kind: ContentSourceKind::parse(&row.source_kind)?,
            server_requirement: ContentRequirement::parse(
                &row.server_requirement,
            )?,
            client_requirement: ContentRequirement::parse(
                &row.client_requirement,
            )?,
            enabled: row.enabled == 1,
            sides_unlocked: row.sides_unlocked == 1,
            server_override: row.server_override == 1,
            added_at: timestamp(row.added_at),
            modified_at: timestamp(row.modified_at),
        })
    }
}

#[derive(Debug, sqlx::FromRow)]
pub struct ContentUpdateCheckRow {
    pub content_entry_id: String,
    pub update_channel: String,
    pub update_version_id: Option<String>,
    pub checked_at: i64,
}

impl From<ContentUpdateCheckRow> for ContentUpdateCheck {
    fn from(row: ContentUpdateCheckRow) -> Self {
        Self {
            content_entry_id: row.content_entry_id,
            update_channel: ReleaseChannel::from_key(&row.update_channel),
            update_version_id: row.update_version_id,
            checked_at: timestamp(row.checked_at),
        }
    }
}

pub async fn get_applied_content_set<'e, E>(
    instance_id: &str,
    exec: E,
) -> Result<Option<ContentSet>, RecordError>
where
    E: Executor<'e, Database = Sqlite>,
{
    let row = sqlx::query_as!(
        ContentSetRow,
        "
		SELECT cs.*
		FROM instances i
		INNER JOIN instance_content_sets cs
			ON cs.id = i.applied_content_set_id
		WHERE i.id = ?
		",
        instance_id,
    )
    .fetch_optional(exec)
    .await?;

    row.map(TryInto::try_into).transpose()
}

pub async fn get_content_set<'e, E>(
    content_set_id: &str,
    exec: E,
) -> Result<Option<ContentSet>, RecordError>
where
    E: Executor<'e, Database = Sqlite>,
{
    let row = sqlx::query_as!(
        ContentSetRow,
        "
		SELECT *
		FROM instance_content_sets
		WHERE id = ?
		",
        content_set_id,
    )
    .fetch_optional(exec)
    .await?;

    row.map(TryInto::try_into).transpose()
}

pub async fn get_content_sets_for_instance<'e, E>(
    instance_id: &str,
    exec: E,
) -> Result<Vec<ContentSet>, RecordError>
where
    E: Executor<'e, Database = Sqlite>,
{
    let rows = sqlx::query_as!(
        ContentSetRow,
        "
		SELECT *
		FROM instance_content_sets
		WHERE instance_id = ?
		ORDER BY created ASC, id ASC
		",
        instance_id,
    )
    .fetch_all(exec)
    .await?;

    rows.into_iter().map(TryInto::try_into).collect()
}

pub async fn insert_content_set(
    content_set: &ContentSet,
    tx: &mut Transaction<Sqlite>,
) -> Result<(), RecordError> {
    let id = content_set.id.as_str();
    let instance_id = content_set.instance_id.as_str();
    let name = content_set.name.as_str();
    let source_kind = content_set.source_kind.as_str();
    let status = content_set.status.as_str();
    let game_version = content_set.game_version.as_str();
    let protocol_version =
        content_set.protocol_version.map(|value| value as i64);
    let loader = content_set.loader.as_str();
    let loader_version = content_set.loader_version.as_deref();
    let created = content_set.created.timestamp();
    let modified = content_set.modified.timestamp();

    sqlx::query!(
        "
		INSERT INTO instance_content_sets (
			id,
			instance_id,
			name,
			source_kind,
			status,
			game_version,
			protocol_version,
			loader,
			loader_version,
			created,
			modified
		)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		",
        id,
        instance_id,
        name,
        source_kind,
        status,
        game_version,
        protocol_version,
        loader,
        loader_version,
        created,
        modified,
    )
    .execute(&mut *tx)
    .await?;

    Ok(())
}

pub async fn update_content_set(
    content_set: &ContentSet,
    tx: &mut Transaction<Sqlite>,
) -> Result<(), RecordError> {
    let id = content_set.id.as_str();
    let name = content_set.name.as_str();
    let source_kind = content_set.source_kind.as_str();
    let status = content_set.status.as_str();
    let game_version = content_set.game_version.as_str();
    let protocol_version =
        content_set.protocol_version.map(|value| value as i64);
    let loader = content_set.loader.as_str();
    let loader_version = content_set.loader_version.as_deref();
    let modified = content_set.modified.timestamp();

    sqlx::query!(
        "
		UPDATE instance_content_sets
		SET
			name = ?,
			source_kind = ?,
			status = ?,
			game_version = ?,
			protocol_version = ?,
			loader = ?,
			loader_version = ?,
			modified = ?
		WHERE id = ?
		",
        name,
        source_kind,
        status,
        game_version,
        protocol_version,
        loader,
        loader_version,
        modified,
        id,
    )
    .execute(&mut *tx)
    .await?;

    Ok(())
}

pub async fn get_content_set_remote_refs<'e, E>(
    content_set_id: &str,
    exec: E,
) -> Result<Vec<ContentSetRemoteRef>, RecordError>
where
    E: Executor<'e, Database = Sqlite>,
{
    let rows = sqlx::query_as!(
        ContentSetRemoteRefRow,
        "
		SELECT *
		FROM instance_content_set_remote_refs
		WHERE content_set_id = ?
		ORDER BY ref_type ASC
		",
        content_set_id,
    )
    .fetch_all(exec)
    .await?;

    rows.into_iter().map(TryInto::try_into).collect()
}

pub async fn upsert_content_set_remote_ref(
    remote_ref: &ContentSetRemoteRef,
    tx: &mut Transaction<Sqlite>,
) -> Result<(), RecordError> {
    let content_set_id = remote_ref.content_set_id.as_str();
    let ref_type = remote_ref.ref_type.as_str();
    let ref_id = remote_ref.ref_id.as_str();

    sqlx::query!(
        "
		INSERT INTO instance_content_set_remote_refs (
			content_set_id,
			ref_type,
			ref_id
		)
		VALUES (?, ?, ?)
		ON CONFLICT (content_set_id, ref_type) DO UPDATE SET
			ref_id = excluded.ref_id
		",
        content_set_id,
        ref_type,
        ref_id,
    )
    .execute(&mut *tx)
    .await?;

    Ok(())
}

pub async fn delete_content_set_remote_ref(
    content_set_id: &str,
    ref_type: ContentSetRemoteRefType,
    tx: &mut Transaction<Sqlite>,
) -> Result<(), RecordError> {
    let ref_type = ref_type.as_str();

    sqlx::query!(
        "
		DELETE FROM instance_content_set_remote_refs
		WHERE content_set_id = ? AND ref_type = ?
		",
        content_set_id,
        ref_type,
    )
    .execute(&mut *tx)
    .await?;

    Ok(())
}

pub async fn upsert_content_set_sync_state(
    sync_state: &ContentSetSyncState,
    tx: &mut Transaction<Sqlite>,
) -> Result<(), RecordError> {
    let content_set_id = sync_state.content_set_id.as_str();
    let provider = sync_state.provider.as_str();
    let applied_update_id = sync_state.applied_update_id.as_deref();
    let applied_backtrack_version =
        sync_state.applied_backtrack_version.as_deref();
    let latest_available_update_id =
        sync_state.latest_available_update_id.as_deref();
    let checked_at = sync_state.checked_at.map(|value| value.timestamp());
    let status = sync_state.status.as_str();

    sqlx::query!(
        "
		INSERT INTO instance_content_set_sync_state (
			content_set_id,
			provider,
			applied_update_id,
			latest_available_update_id,
			checked_at,
			status,
			applied_backtrack_version
		)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (content_set_id) DO UPDATE SET
			provider = excluded.provider,
			applied_update_id = excluded.applied_update_id,
			latest_available_update_id = excluded.latest_available_update_id,
			checked_at = excluded.checked_at,
			status = excluded.status,
			applied_backtrack_version = excluded.applied_backtrack_version
		",
        content_set_id,
        provider,
        applied_update_id,
        latest_available_update_id,
        checked_at,
        status,
        applied_backtrack_version,
    )
    .execute(&mut *tx)
    .await?;

    Ok(())
}

pub async fn delete_content_set_sync_state(
    content_set_id: &str,
    tx: &mut Transaction<Sqlite>,
) -> Result<(), RecordError> {
    sqlx::query!(
        "
		DELETE FROM instance_content_set_sync_state
		WHERE content_set_id = ?
		",
        content_set_id,
    )
    .execute(&mut *tx)
    .await?;

    Ok(())
}

pub async fn get_instance_files<'e, E>(
    instance_id: &str,
    exec: E,
) -> Result<Vec<InstanceFile>, RecordError>
where
    E: Executor<'e, Database = Sqlite>,
{
    let rows = sqlx::query_as!(
        InstanceFileRow,
        "
		SELECT *
		FROM instance_files
		WHERE instance_id = ?
		ORDER BY relative_path ASC
		",
        instance_id,
    )
    .fetch_all(exec)
    .await?;

    rows.into_iter().map(TryInto::try_into).collect()
}

pub async fn get_locked_instance_file_ids(
    instance_id: &str,
    pool: &SqliteClient,
) -> Result<HashSet<String>, RecordError> {
    let file_ids = sqlx::query_scalar::<_, String>(
        "
		SELECT content_lock.file_id
		FROM instance_content_locks content_lock
		INNER JOIN instance_files file ON file.id = content_lock.file_id
		WHERE file.instance_id = ?
		",
    )
    .bind(instance_id)
    .fetch_all(pool)
    .await?;

    Ok(file_ids.into_iter().collect())
}

pub async fn is_instance_file_locked(
    instance_id: &str,
    relative_path: &str,
    pool: &SqliteClient,
) -> Result<bool, RecordError> {
    let locked = sqlx::query_scalar::<_, i64>(
        "
		SELECT EXISTS (
			SELECT 1
			FROM instance_content_locks content_lock
			INNER JOIN instance_files file ON file.id = content_lock.file_id
			WHERE file.instance_id = ? AND file.relative_path = ?
		)
		",
    )
    .bind(instance_id)
    .bind(relative_path)
    .fetch_one(pool)
    .await?;

    Ok(locked != 0)
}

/// Answers whether the instance has the file.
pub async fn set_instance_file_locked(
    instance_id: &str,
    relative_path: &str,
    locked: bool,
    pool: &SqliteClient,
) -> Result<bool, RecordError> {
    let Some(file) =
        get_instance_file_by_relative_path(instance_id, relative_path, pool)
            .await?
    else {
        return Ok(false);
    };

    if locked {
        sqlx::query(
            "
			INSERT INTO instance_content_locks (file_id)
			VALUES (?)
			ON CONFLICT (file_id) DO NOTHING
			",
        )
        .bind(&file.id)
        .execute(pool)
        .await?;
    } else {
        sqlx::query(
            "
			DELETE FROM instance_content_locks
			WHERE file_id = ?
			",
        )
        .bind(&file.id)
        .execute(pool)
        .await?;
    }

    Ok(true)
}

pub async fn set_instance_file_missing(
    file_id: &str,
    missing: bool,
    tx: &mut Transaction<Sqlite>,
) -> Result<Option<InstanceFile>, RecordError> {
    let missing = i64::from(missing);
    let modified_at = Utc::now().timestamp();
    let row = sqlx::query_as!(
        InstanceFileRow,
        "
		UPDATE instance_files
		SET
			missing = ?,
			modified_at = ?
		WHERE id = ?
		RETURNING
			id,
			instance_id,
			relative_path,
			file_name,
			enabled,
			sha1,
			size,
			missing,
			added_at,
			modified_at
		",
        missing,
        modified_at,
        file_id,
    )
    .fetch_optional(&mut *tx)
    .await?;

    row.map(TryInto::try_into).transpose()
}

pub async fn upsert_instance_file(
    file: &InstanceFile,
    tx: &mut Transaction<Sqlite>,
) -> Result<InstanceFile, RecordError> {
    let id = file.id.as_str();
    let instance_id = file.instance_id.as_str();
    let relative_path = file.relative_path.as_str();
    let file_name = file.file_name.as_str();
    let enabled = i64::from(file.enabled);
    let sha1 = file.sha1.as_str();
    let size = file.size as i64;
    let missing = i64::from(file.missing);
    let added_at = file.added_at.timestamp();
    let modified_at = file.modified_at.timestamp();

    let row = sqlx::query_as!(
        InstanceFileRow,
        "
		INSERT INTO instance_files (
			id,
			instance_id,
			relative_path,
			file_name,
			enabled,
			sha1,
			size,
			missing,
			added_at,
			modified_at
		)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (instance_id, relative_path) DO UPDATE SET
			file_name = excluded.file_name,
			enabled = excluded.enabled,
			sha1 = excluded.sha1,
			size = excluded.size,
			missing = excluded.missing,
			modified_at = excluded.modified_at
		RETURNING
			id,
			instance_id,
			relative_path,
			file_name,
			enabled,
			sha1,
			size,
			missing,
			added_at,
			modified_at
		",
        id,
        instance_id,
        relative_path,
        file_name,
        enabled,
        sha1,
        size,
        missing,
        added_at,
        modified_at,
    )
    .fetch_one(&mut *tx)
    .await?;

    row.try_into()
}

async fn insert_content_entry(
    entry: &ContentEntryRow,
    tx: &mut Transaction<Sqlite>,
) -> Result<(), RecordError> {
    sqlx::query(
        "
		INSERT INTO instance_content_entries (
			id,
			instance_id,
			content_set_id,
			file_id,
			project_type,
			project_id,
			version_id,
			source_kind,
			server_requirement,
			client_requirement,
			enabled,
			sides_unlocked,
			server_override,
			added_at,
			modified_at
		)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		",
    )
    .bind(&entry.id)
    .bind(&entry.instance_id)
    .bind(&entry.content_set_id)
    .bind(&entry.file_id)
    .bind(&entry.project_type)
    .bind(&entry.project_id)
    .bind(&entry.version_id)
    .bind(&entry.source_kind)
    .bind(&entry.server_requirement)
    .bind(&entry.client_requirement)
    .bind(entry.enabled)
    .bind(entry.sides_unlocked)
    .bind(entry.server_override)
    .bind(entry.added_at)
    .bind(entry.modified_at)
    .execute(&mut *tx)
    .await?;

    Ok(())
}

/// Every content entry of the instance as stored, for a backup.
pub async fn content_entry_rows(
    instance_id: &str,
    pool: &SqliteClient,
) -> Result<Vec<ContentEntryRow>, RecordError> {
    Ok(sqlx::query_as(
        "SELECT * FROM instance_content_entries WHERE instance_id = ?",
    )
    .bind(instance_id)
    .fetch_all(pool)
    .await?)
}

pub async fn restore_instance_content_snapshot(
    instance_id: &str,
    files: &[InstanceFile],
    entries: &[ContentEntryRow],
    locked: &HashSet<String>,
    pool: &SqliteClient,
) -> Result<(), RecordError> {
    pool.with_transaction(async |tx| {
        sqlx::query(
            "
		DELETE FROM instance_content_entries
		WHERE instance_id = ?
		",
        )
        .bind(instance_id)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "
		DELETE FROM instance_files
		WHERE instance_id = ?
		",
        )
        .bind(instance_id)
        .execute(&mut *tx)
        .await?;

        for file in files {
            upsert_instance_file(file, &mut *tx).await?;
            // Its lock went with its row.
            if locked.contains(&file.id) {
                sqlx::query(
                    "INSERT INTO instance_content_locks (file_id) VALUES (?)",
                )
                .bind(&file.id)
                .execute(&mut *tx)
                .await?;
            }
        }
        for entry in entries {
            insert_content_entry(entry, &mut *tx).await?;
        }

        Ok::<_, RecordError>(())
    })
    .await?;
    Ok(())
}

pub async fn get_content_entries<'e, E>(
    content_set_id: &str,
    exec: E,
) -> Result<Vec<ContentEntry>, RecordError>
where
    E: Executor<'e, Database = Sqlite>,
{
    let rows = sqlx::query_as!(
        ContentEntryRow,
        "
		SELECT
			id, instance_id, content_set_id, file_id, project_type AS \"project_type!\", project_id,
			version_id, source_kind, server_requirement, client_requirement, enabled,
			sides_unlocked, server_override, added_at, modified_at
		FROM instance_content_entries
		WHERE content_set_id = ? AND project_type IS NOT NULL
		ORDER BY added_at ASC, id ASC
		",
        content_set_id,
    )
    .fetch_all(exec)
    .await?;

    rows.into_iter().map(TryInto::try_into).collect()
}

pub async fn get_content_update_check<'e, E>(
    content_entry_id: &str,
    exec: E,
) -> Result<Option<ContentUpdateCheck>, RecordError>
where
    E: Executor<'e, Database = Sqlite>,
{
    let row = sqlx::query_as!(
        ContentUpdateCheckRow,
        "
		SELECT *
		FROM instance_content_update_checks
		WHERE content_entry_id = ?
		",
        content_entry_id,
    )
    .fetch_optional(exec)
    .await?;

    Ok(row.map(Into::into))
}

pub struct UpsertInstanceFile<'a> {
    pub instance_id: &'a str,
    pub relative_path: &'a str,
    pub file_name: &'a str,
    pub enabled: bool,
    pub sha1: &'a str,
    pub size: u64,
    pub missing: bool,
}

pub async fn get_instance_file_by_relative_path(
    instance_id: &str,
    relative_path: &str,
    pool: &SqliteClient,
) -> Result<Option<InstanceFile>, RecordError> {
    let row = sqlx::query_as!(
        InstanceFileRow,
        "
		SELECT *
		FROM instance_files
		WHERE instance_id = ? AND relative_path = ?
		",
        instance_id,
        relative_path,
    )
    .fetch_optional(pool)
    .await?;

    row.map(TryInto::try_into).transpose()
}

pub async fn upsert_instance_file_from_parts(
    input: UpsertInstanceFile<'_>,
    tx: &mut Transaction<Sqlite>,
) -> Result<InstanceFile, RecordError> {
    let now = Utc::now();
    let file = InstanceFile {
        id: format!("instance-file:{}", Uuid::new_v4()),
        instance_id: input.instance_id.to_string(),
        relative_path: input.relative_path.to_string(),
        file_name: input.file_name.to_string(),
        enabled: input.enabled,
        sha1: input.sha1.to_string(),
        size: input.size,
        missing: input.missing,
        added_at: now,
        modified_at: now,
    };

    upsert_instance_file(&file, tx).await
}

/// Also moves what a pack or a share placed there, so the next version of that still replaces it.
pub async fn rename_instance_file(
    instance_id: &str,
    old_relative_path: &str,
    new_relative_path: &str,
    new_file_name: &str,
    enabled: bool,
    tx: &mut Transaction<Sqlite>,
) -> Result<Option<InstanceFile>, RecordError> {
    let enabled = i64::from(enabled);
    let modified_at = Utc::now().timestamp();

    let source_id = sqlx::query_scalar!(
        "
		SELECT id
		FROM instance_files
		WHERE instance_id = ? AND relative_path = ?
		",
        instance_id,
        old_relative_path,
    )
    .fetch_optional(&mut *tx)
    .await?;
    let target_id = sqlx::query_scalar!(
        "
		SELECT id
		FROM instance_files
		WHERE instance_id = ? AND relative_path = ?
		",
        instance_id,
        new_relative_path,
    )
    .fetch_optional(&mut *tx)
    .await?;

    if let (Some(source_id), Some(target_id)) =
        (source_id.as_deref(), target_id.as_deref())
        && source_id != target_id
    {
        sqlx::query!(
			"INSERT INTO instance_content_locks (file_id) SELECT ? WHERE EXISTS (SELECT 1 FROM instance_content_locks WHERE file_id = ?) ON CONFLICT (file_id) DO NOTHING",
			source_id,
			target_id,
		)
		.execute(&mut *tx)
		.await?;

        sqlx::query!(
            "
				DELETE FROM instance_content_entries
				WHERE id IN (
					SELECT target_entry.id
					FROM instance_content_entries target_entry
					WHERE target_entry.instance_id = ?
						AND target_entry.file_id = ?
						AND EXISTS (
							SELECT 1
							FROM instance_content_entries source_entry
							WHERE source_entry.instance_id = target_entry.instance_id
								AND source_entry.content_set_id = target_entry.content_set_id
								AND source_entry.file_id = ?
						)
				)
				",
            instance_id,
            target_id,
            source_id,
        )
        .execute(&mut *tx)
        .await?;

        sqlx::query!(
            "
				UPDATE instance_content_entries
				SET file_id = ?, modified_at = ?
				WHERE instance_id = ? AND file_id = ?
				",
            source_id,
            modified_at,
            instance_id,
            target_id,
        )
        .execute(&mut *tx)
        .await?;

        sqlx::query!(
            "
				DELETE FROM instance_files
				WHERE id = ?
				",
            target_id,
        )
        .execute(&mut *tx)
        .await?;
    }

    sqlx::query!(
        "
		UPDATE instance_files
		SET
			relative_path = ?,
			file_name = ?,
			enabled = ?,
			missing = 0,
			modified_at = ?
		WHERE instance_id = ? AND relative_path = ?
		",
        new_relative_path,
        new_file_name,
        enabled,
        modified_at,
        instance_id,
        old_relative_path,
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE OR REPLACE placed_files SET path = ? WHERE instance_id = ? AND path = ?",
    )
    .bind(new_relative_path)
    .bind(instance_id)
    .bind(old_relative_path)
    .execute(&mut *tx)
    .await?;

    let row = sqlx::query_as!(
        InstanceFileRow,
        "
		SELECT *
		FROM instance_files
		WHERE instance_id = ? AND relative_path = ?
		",
        instance_id,
        new_relative_path,
    )
    .fetch_optional(&mut *tx)
    .await?;

    row.map(TryInto::try_into).transpose()
}

pub async fn remove_instance_file_by_relative_path(
    instance_id: &str,
    relative_path: &str,
    tx: &mut Transaction<Sqlite>,
) -> Result<(), RecordError> {
    sqlx::query!(
        "
		DELETE FROM instance_files
		WHERE instance_id = ? AND relative_path = ?
		",
        instance_id,
        relative_path,
    )
    .execute(&mut *tx)
    .await?;

    Ok(())
}

pub struct UpsertContentEntry<'a> {
    pub instance_id: &'a str,
    pub content_set_id: &'a str,
    pub file_id: Option<&'a str>,
    pub project_type: ProjectType,
    pub project_id: Option<&'a str>,
    pub version_id: Option<&'a str>,
    pub source_kind: ContentSourceKind,
    pub server_requirement: ContentRequirement,
    pub client_requirement: ContentRequirement,
    pub enabled: bool,
}

pub async fn get_content_entry_by_file(
    content_set_id: &str,
    file_id: &str,
    pool: &SqliteClient,
) -> Result<Option<ContentEntry>, RecordError> {
    let row = sqlx::query_as!(
        ContentEntryRow,
        "
		SELECT
			id, instance_id, content_set_id, file_id, project_type AS \"project_type!\", project_id,
			version_id, source_kind, server_requirement, client_requirement, enabled,
			sides_unlocked, server_override, added_at, modified_at
		FROM instance_content_entries
		WHERE content_set_id = ? AND file_id = ? AND project_type IS NOT NULL
		ORDER BY modified_at DESC
		LIMIT 1
		",
        content_set_id,
        file_id,
    )
    .fetch_optional(pool)
    .await?;

    row.map(TryInto::try_into).transpose()
}

pub async fn upsert_content_entry_from_parts(
    input: UpsertContentEntry<'_>,
    tx: &mut Transaction<Sqlite>,
) -> Result<ContentEntry, RecordError> {
    let id = format!("content-entry:{}", Uuid::new_v4());
    let project_type = input.project_type.get_name();
    let source_kind = input.source_kind.as_str();
    let server_requirement = input.server_requirement.as_str();
    let client_requirement = input.client_requirement.as_str();
    let enabled = i64::from(input.enabled);
    let now = Utc::now().timestamp();
    let row = if let Some(file_id) = input.file_id {
        sqlx::query_as!(
            ContentEntryRow,
            "
			INSERT INTO instance_content_entries (
				id,
				instance_id,
				content_set_id,
				file_id,
				project_type,
				project_id,
				version_id,
				source_kind,
				server_requirement,
				client_requirement,
				enabled,
				added_at,
				modified_at
			)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (content_set_id, file_id)
				WHERE file_id IS NOT NULL
			DO UPDATE SET
				instance_id = excluded.instance_id,
				project_type = excluded.project_type,
				project_id = excluded.project_id,
				version_id = excluded.version_id,
				source_kind = excluded.source_kind,
				server_requirement = excluded.server_requirement,
				client_requirement = excluded.client_requirement,
				enabled = excluded.enabled,
				modified_at = excluded.modified_at
			RETURNING
				id,
				instance_id,
				content_set_id,
				file_id,
				project_type AS \"project_type!\",
				project_id,
				version_id,
				source_kind,
				server_requirement,
				client_requirement,
				enabled,
				sides_unlocked,
				server_override,
				added_at,
				modified_at
			",
            id,
            input.instance_id,
            input.content_set_id,
            file_id,
            project_type,
            input.project_id,
            input.version_id,
            source_kind,
            server_requirement,
            client_requirement,
            enabled,
            now,
            now,
        )
        .fetch_one(&mut *tx)
        .await?
    } else if let (Some(project_id), Some(version_id)) =
        (input.project_id, input.version_id)
    {
        sqlx::query_as!(
            ContentEntryRow,
            "
			INSERT INTO instance_content_entries (
				id,
				instance_id,
				content_set_id,
				file_id,
				project_type,
				project_id,
				version_id,
				source_kind,
				server_requirement,
				client_requirement,
				enabled,
				added_at,
				modified_at
			)
			VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (content_set_id, project_id, version_id)
				WHERE file_id IS NULL
					AND project_id IS NOT NULL
					AND version_id IS NOT NULL
			DO UPDATE SET
				instance_id = excluded.instance_id,
				project_type = excluded.project_type,
				source_kind = excluded.source_kind,
				server_requirement = excluded.server_requirement,
				client_requirement = excluded.client_requirement,
				enabled = excluded.enabled,
				modified_at = excluded.modified_at
			RETURNING
				id,
				instance_id,
				content_set_id,
				file_id,
				project_type AS \"project_type!\",
				project_id,
				version_id,
				source_kind,
				server_requirement,
				client_requirement,
				enabled,
				sides_unlocked,
				server_override,
				added_at,
				modified_at
			",
            id,
            input.instance_id,
            input.content_set_id,
            project_type,
            project_id,
            version_id,
            source_kind,
            server_requirement,
            client_requirement,
            enabled,
            now,
            now,
        )
        .fetch_one(&mut *tx)
        .await?
    } else {
        sqlx::query_as!(
            ContentEntryRow,
            "
			INSERT INTO instance_content_entries (
				id,
				instance_id,
				content_set_id,
				file_id,
				project_type,
				project_id,
				version_id,
				source_kind,
				server_requirement,
				client_requirement,
				enabled,
				added_at,
				modified_at
			)
			VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			RETURNING
				id,
				instance_id,
				content_set_id,
				file_id,
				project_type AS \"project_type!\",
				project_id,
				version_id,
				source_kind,
				server_requirement,
				client_requirement,
				enabled,
				sides_unlocked,
				server_override,
				added_at,
				modified_at
			",
            id,
            input.instance_id,
            input.content_set_id,
            project_type,
            input.project_id,
            input.version_id,
            source_kind,
            server_requirement,
            client_requirement,
            enabled,
            now,
            now,
        )
        .fetch_one(&mut *tx)
        .await?
    };

    row.try_into()
}

pub async fn set_content_entry_enabled_for_file(
    content_set_id: &str,
    file_id: &str,
    enabled: bool,
    tx: &mut Transaction<Sqlite>,
) -> Result<bool, RecordError> {
    let enabled = i64::from(enabled);
    let modified_at = Utc::now().timestamp();

    let result = sqlx::query!(
        "
		UPDATE instance_content_entries
		SET enabled = ?, modified_at = ?
		WHERE content_set_id = ? AND file_id = ?
		",
        enabled,
        modified_at,
        content_set_id,
        file_id,
    )
    .execute(&mut *tx)
    .await?;

    Ok(result.rows_affected() > 0)
}

pub async fn remove_content_entries_for_file(
    content_set_id: &str,
    file_id: &str,
    tx: &mut Transaction<Sqlite>,
) -> Result<(), RecordError> {
    sqlx::query!(
        "
		DELETE FROM instance_content_entries
		WHERE content_set_id = ? AND file_id = ?
		",
        content_set_id,
        file_id,
    )
    .execute(&mut *tx)
    .await?;

    Ok(())
}

pub async fn upsert_content_update_check(
    content_entry_id: &str,
    update_channel: ReleaseChannel,
    update_version_id: Option<&str>,
    pool: &SqliteClient,
) -> Result<(), RecordError> {
    let update_channel = update_channel.key();
    let checked_at = Utc::now().timestamp();

    sqlx::query!(
        "
		INSERT INTO instance_content_update_checks (
			content_entry_id,
			update_channel,
			update_version_id,
			checked_at
		)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(content_entry_id) DO UPDATE SET
			update_channel = excluded.update_channel,
			update_version_id = excluded.update_version_id,
			checked_at = excluded.checked_at
		",
        content_entry_id,
        update_channel,
        update_version_id,
        checked_at,
    )
    .execute(pool)
    .await?;

    Ok(())
}

// A server's record of the files it tracks: `instance_files` joined with the entry that
// says where each came from. Rows of the pack's client-only files are `missing`.

/// A file of a server Amberite tracks, by its enabled path. This is what pack installs read and
/// write.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrackedFile {
    pub relative_path: String,
    /// `Local` for a file someone on the server added, `SharedInstance` for one a share adds to its
    /// pack, or the kind of the pack.
    pub source_kind: ContentSourceKind,
    /// As the engine placed it.
    pub sha1: String,
    /// As the engine placed it or kept the owner's edit; 0 for a file it found there.
    pub size: u64,
    pub project_id: Option<String>,
    pub version_id: Option<String>,
}

impl TrackedFile {
    /// Whether the pack the server follows put it there, and not its owner or a share.
    pub fn by_pack(&self) -> bool {
        !matches!(
            self.source_kind,
            ContentSourceKind::Local | ContentSourceKind::SharedInstance
        )
    }
}

/// A file of the pack the server leaves out because it is client only. It is never on the
/// server's disk; the content list shows it as not installed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkippedFile {
    pub relative_path: String,
    pub sha1: String,
    pub size: u64,
    pub project_id: Option<String>,
    pub version_id: Option<String>,
}

/// Which sides a tracked file is on for, from its entry. A file the engine does not track is on
/// for both, the default.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EntrySides {
    /// Off for both sides: the file is `.disabled` on disk.
    pub enabled: bool,
    /// `Unsupported`: the file is `.disabled` on disk, and players still get it.
    pub server_requirement: ContentRequirement,
    /// `Unsupported`: the server runs it, and its share leaves it out.
    pub client_requirement: ContentRequirement,
    /// Someone set the sides by hand.
    pub unlocked: bool,
    /// A client-only file of the pack that someone turned on for the server, so it was placed.
    /// Pack updates keep it; turning the server side off makes it a [`SkippedFile`] again.
    pub server_override: bool,
}

impl EntrySides {
    pub fn off_for_server(&self) -> bool {
        self.server_requirement == ContentRequirement::Unsupported
    }

    /// Whether the file is on where it is: neither off for both sides nor for the server alone.
    pub fn runs(&self) -> bool {
        self.enabled && !self.off_for_server()
    }

    /// These sides for a file whose name on disk says whether the server runs it.
    pub fn as_on_disk(mut self, runs: bool) -> Self {
        if runs {
            self.server_requirement = ContentRequirement::Required;
        }
        if runs || !self.off_for_server() {
            self.enabled = runs;
        }
        self
    }
}

impl Default for EntrySides {
    fn default() -> Self {
        Self {
            enabled: true,
            server_requirement: ContentRequirement::Required,
            client_requirement: ContentRequirement::Required,
            unlocked: false,
            server_override: false,
        }
    }
}

/// The pack files someone turned on for the server although they are client only: by path, and
/// by Modrinth project for the ones that have one, so a pack update that renames a file (a new
/// version's jar is usually named for it) keeps it on.
#[derive(Debug, Clone, Default)]
pub struct ServerOn {
    pub paths: HashSet<String>,
    pub projects: HashSet<String>,
}

#[derive(sqlx::FromRow)]
struct TrackedRow {
    relative_path: String,
    sha1: String,
    size: i64,
    source_kind: String,
    project_id: Option<String>,
    version_id: Option<String>,
    enabled: bool,
    server_requirement: String,
    client_requirement: String,
    sides_unlocked: bool,
    server_override: bool,
}

const TRACKED: &str = "SELECT f.relative_path, f.sha1, f.size, e.source_kind, \
     e.project_id, e.version_id, e.enabled, e.server_requirement, e.client_requirement, \
     e.sides_unlocked, e.server_override FROM instance_files f \
     JOIN instance_content_entries e ON e.file_id = f.id \
     WHERE f.instance_id = ? AND f.missing = 0";

impl TryFrom<TrackedRow> for (TrackedFile, EntrySides) {
    type Error = RecordError;

    fn try_from(row: TrackedRow) -> Result<Self, RecordError> {
        Ok((
            TrackedFile {
                relative_path: row.relative_path,
                source_kind: ContentSourceKind::parse(&row.source_kind)?,
                sha1: row.sha1,
                size: u64::try_from(row.size).unwrap_or_default(),
                project_id: row.project_id,
                version_id: row.version_id,
            },
            EntrySides {
                enabled: row.enabled,
                server_requirement: ContentRequirement::parse(
                    &row.server_requirement,
                )?,
                client_requirement: ContentRequirement::parse(
                    &row.client_requirement,
                )?,
                unlocked: row.sides_unlocked,
                server_override: row.server_override,
            },
        ))
    }
}

fn server_file_name(relative_path: &str) -> &str {
    relative_path.rsplit('/').next().unwrap_or(relative_path)
}

fn server_signed(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

/// Every file the engine tracks on the server, with its sides, by path. The pack's client-only
/// files are not among them.
pub async fn tracked_files(
    pool: &SqliteClient,
    instance_id: &str,
) -> Result<Vec<(TrackedFile, EntrySides)>, RecordError> {
    let rows: Vec<TrackedRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{TRACKED} ORDER BY f.relative_path"
    )))
    .bind(instance_id)
    .fetch_all(pool)
    .await?;
    rows.into_iter().map(TryInto::try_into).collect()
}

pub async fn tracked_file(
    pool: &SqliteClient,
    instance_id: &str,
    relative_path: &str,
) -> Result<Option<(TrackedFile, EntrySides)>, RecordError> {
    let row: Option<TrackedRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{TRACKED} AND f.relative_path = ?"
    )))
    .bind(instance_id)
    .bind(relative_path)
    .fetch_optional(pool)
    .await?;
    row.map(TryInto::try_into).transpose()
}

async fn remove_file_rows(
    tx: &mut Transaction<Sqlite>,
    instance_id: &str,
    relative_path: &str,
    missing: bool,
) -> sqlx::Result<()> {
    sqlx::query(
        "DELETE FROM instance_content_entries WHERE file_id IN (SELECT id FROM instance_files \
         WHERE instance_id = ? AND relative_path = ? AND missing = ?)",
    )
    .bind(instance_id)
    .bind(relative_path)
    .bind(missing)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "DELETE FROM instance_files WHERE instance_id = ? AND relative_path = ? AND missing = ?",
    )
    .bind(instance_id)
    .bind(relative_path)
    .bind(missing)
    .execute(&mut *tx)
    .await?;
    Ok(())
}

/// Record a file the engine placed or found, replacing what was recorded for its path but its
/// sides, which stay with the path. A client-only row of the pack at the path gives way to it. A
/// new hash drops the file's content store binding, which names the old content.
pub async fn upsert_tracked_file(
    pool: &SqliteClient,
    instance_id: &str,
    content_set_id: &str,
    file: &TrackedFile,
) -> Result<(), RecordError> {
    let project_type = server_addon_type(&file.relative_path);
    pool.with_transaction(async |tx| {
        write_tracked_file(
            &mut *tx,
            instance_id,
            content_set_id,
            file,
            project_type,
        )
        .await
    })
    .await?;
    Ok(())
}

/// [`upsert_tracked_file`] in an open transaction. Returns the id of the file's row.
pub(crate) async fn write_tracked_file(
    tx: &mut Transaction<Sqlite>,
    instance_id: &str,
    content_set_id: &str,
    file: &TrackedFile,
    project_type: Option<ProjectType>,
) -> Result<String, RecordError> {
    let now = Utc::now().timestamp();
    remove_file_rows(&mut *tx, instance_id, &file.relative_path, true).await?;
    let previous: Option<(String, String)> = sqlx::query_as(
        "SELECT id, sha1 FROM instance_files WHERE instance_id = ? AND relative_path = ? \
         AND missing = 0",
    )
    .bind(instance_id)
    .bind(&file.relative_path)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((id, sha1)) = previous
        && sha1 != file.sha1
    {
        remove_file_storage(&mut *tx, &id).await?;
    }
    let file_id: String = sqlx::query_scalar(
        "INSERT INTO instance_files (id, instance_id, relative_path, file_name, enabled, sha1, \
         size, missing, added_at, modified_at) VALUES (?, ?, ?, ?, 1, ?, ?, 0, ?, ?) \
         ON CONFLICT (instance_id, relative_path) DO UPDATE SET sha1 = excluded.sha1, \
         size = excluded.size, modified_at = excluded.modified_at \
         RETURNING id",
    )
    .bind(format!("instance-file:{}", Uuid::new_v4()))
    .bind(instance_id)
    .bind(&file.relative_path)
    .bind(server_file_name(&file.relative_path))
    .bind(&file.sha1)
    .bind(server_signed(file.size))
    .bind(now)
    .bind(now)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE instance_content_entries SET content_set_id = ? WHERE file_id = ?",
    )
    .bind(content_set_id)
    .bind(&file_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO instance_content_entries (id, instance_id, content_set_id, file_id, \
         project_type, project_id, version_id, source_kind, server_requirement, \
         client_requirement, enabled, added_at, modified_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'required', 'required', 1, ?, ?) \
         ON CONFLICT (content_set_id, file_id) WHERE file_id IS NOT NULL DO UPDATE SET \
         project_type = excluded.project_type, project_id = excluded.project_id, \
         version_id = excluded.version_id, source_kind = excluded.source_kind, \
         modified_at = excluded.modified_at",
    )
    .bind(format!("content-entry:{}", Uuid::new_v4()))
    .bind(instance_id)
    .bind(content_set_id)
    .bind(&file_id)
    .bind(project_type.map(|kind| kind.get_name()))
    .bind(&file.project_id)
    .bind(&file.version_id)
    .bind(file.source_kind.as_str())
    .bind(now)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    Ok(file_id)
}

/// Forget a tracked file, its sides with it.
pub async fn remove_tracked_file(
    pool: &SqliteClient,
    instance_id: &str,
    relative_path: &str,
) -> Result<(), RecordError> {
    pool.with_transaction(async |tx| {
        forget_tracked_file(&mut *tx, instance_id, relative_path).await
    })
    .await?;
    Ok(())
}

/// [`remove_tracked_file`] in an open transaction.
pub(crate) async fn forget_tracked_file(
    tx: &mut Transaction<Sqlite>,
    instance_id: &str,
    relative_path: &str,
) -> Result<(), RecordError> {
    Ok(remove_file_rows(tx, instance_id, relative_path, false).await?)
}

/// Record a tracked file's sides. `false` when the engine does not track the file.
pub async fn set_entry_sides(
    pool: &SqliteClient,
    instance_id: &str,
    relative_path: &str,
    sides: &EntrySides,
) -> Result<bool, RecordError> {
    pool.with_transaction(async |tx| {
    let file_id: Option<String> = sqlx::query_scalar(
        "SELECT id FROM instance_files WHERE instance_id = ? AND relative_path = ? AND missing = 0",
    )
    .bind(instance_id)
    .bind(relative_path)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(file_id) = file_id else {
        return Ok(false);
    };
        write_entry_sides(&mut *tx, &file_id, sides).await?;
        Ok::<_, RecordError>(true)
    }).await
}

/// [`set_entry_sides`] of the file with this id, in an open transaction.
pub(crate) async fn write_entry_sides(
    tx: &mut Transaction<Sqlite>,
    file_id: &str,
    sides: &EntrySides,
) -> Result<(), RecordError> {
    let now = Utc::now().timestamp();
    sqlx::query(
        "UPDATE instance_content_entries SET enabled = ?, server_requirement = ?, \
         client_requirement = ?, sides_unlocked = ?, server_override = ?, modified_at = ? \
         WHERE file_id = ?",
    )
    .bind(sides.enabled)
    .bind(sides.server_requirement.as_str())
    .bind(sides.client_requirement.as_str())
    .bind(sides.unlocked)
    .bind(sides.server_override)
    .bind(now)
    .bind(file_id)
    .execute(&mut *tx)
    .await?;
    // The file runs on the server unless it is off for both or for the server alone.
    sqlx::query("UPDATE instance_files SET enabled = ? WHERE id = ?")
        .bind(sides.runs())
        .bind(file_id)
        .execute(&mut *tx)
        .await?;
    Ok(())
}

/// Record the client-only files of the pack the server follows, whose files are `by`, in place of
/// those recorded before. A path the engine already tracks keeps its row.
pub async fn set_skipped_files(
    pool: &SqliteClient,
    instance_id: &str,
    content_set_id: &str,
    by: ContentSourceKind,
    skipped: &[SkippedFile],
) -> Result<(), RecordError> {
    pool.with_transaction(async |tx| {
        let skipped = skipped.iter().map(|file| (by, file));
        write_skipped_files(&mut *tx, instance_id, content_set_id, skipped)
            .await
    })
    .await
}

/// [`set_skipped_files`] in an open transaction, where each file says who brings it.
pub(crate) async fn write_skipped_files<'a>(
    tx: &mut Transaction<Sqlite>,
    instance_id: &str,
    content_set_id: &str,
    skipped: impl IntoIterator<Item = (ContentSourceKind, &'a SkippedFile)>,
) -> Result<(), RecordError> {
    sqlx::query(
        "DELETE FROM instance_content_entries WHERE file_id IN (SELECT id FROM instance_files \
         WHERE instance_id = ? AND missing = 1)",
    )
    .bind(instance_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "DELETE FROM instance_files WHERE instance_id = ? AND missing = 1",
    )
    .bind(instance_id)
    .execute(&mut *tx)
    .await?;
    for (by, file) in skipped {
        insert_skipped_file(&mut *tx, instance_id, content_set_id, by, file)
            .await?;
    }
    Ok(())
}

/// Record one client-only file of the pack, unless the engine tracks its path.
async fn insert_skipped_file(
    tx: &mut Transaction<Sqlite>,
    instance_id: &str,
    content_set_id: &str,
    by: ContentSourceKind,
    file: &SkippedFile,
) -> Result<(), RecordError> {
    let now = Utc::now().timestamp();
    let file_id: Option<String> = sqlx::query_scalar(
        "INSERT OR IGNORE INTO instance_files (id, instance_id, relative_path, file_name, \
         enabled, sha1, size, missing, added_at, modified_at) \
         VALUES (?, ?, ?, ?, 0, ?, ?, 1, ?, ?) RETURNING id",
    )
    .bind(format!("instance-file:{}", Uuid::new_v4()))
    .bind(instance_id)
    .bind(&file.relative_path)
    .bind(server_file_name(&file.relative_path))
    .bind(&file.sha1)
    .bind(server_signed(file.size))
    .bind(now)
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(file_id) = file_id else {
        return Ok(());
    };
    sqlx::query(
        "INSERT INTO instance_content_entries (id, instance_id, content_set_id, file_id, \
         project_type, project_id, version_id, source_kind, server_requirement, \
         client_requirement, enabled, added_at, modified_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unsupported', 'required', 1, ?, ?)",
    )
    .bind(format!("content-entry:{}", Uuid::new_v4()))
    .bind(instance_id)
    .bind(content_set_id)
    .bind(&file_id)
    .bind(server_addon_type(&file.relative_path).map(|kind| kind.get_name()))
    .bind(&file.project_id)
    .bind(&file.version_id)
    .bind(by.as_str())
    .bind(now)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    Ok(())
}

/// Forget the tracked file at `file`'s path and record it as a client-only file of the pack
/// again: someone turned the server side of an [`EntrySides::server_override`] file off.
pub async fn return_to_client_only(
    pool: &SqliteClient,
    instance_id: &str,
    content_set_id: &str,
    by: ContentSourceKind,
    file: &SkippedFile,
) -> Result<(), RecordError> {
    pool.with_transaction(async |tx| {
        remove_file_rows(&mut *tx, instance_id, &file.relative_path, false)
            .await?;
        insert_skipped_file(&mut *tx, instance_id, content_set_id, by, file)
            .await?;
        Ok::<_, RecordError>(())
    })
    .await?;
    Ok(())
}

/// The pack's client-only files someone turned on for the server.
pub async fn server_overrides(
    pool: &SqliteClient,
    instance_id: &str,
) -> Result<ServerOn, RecordError> {
    let rows: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT f.relative_path, e.project_id FROM instance_files f \
         JOIN instance_content_entries e ON e.file_id = f.id \
         WHERE f.instance_id = ? AND f.missing = 0 AND e.server_override = 1 \
         AND e.source_kind != 'local'",
    )
    .bind(instance_id)
    .fetch_all(pool)
    .await?;
    let mut on = ServerOn::default();
    for (path, project_id) in rows {
        on.paths.insert(path);
        on.projects.extend(project_id);
    }
    Ok(on)
}

/// Mark the pack files at `paths` as turned on for the server by hand
/// ([`EntrySides::server_override`]): a pack update placed them only because they were.
pub async fn set_server_overrides(
    pool: &SqliteClient,
    instance_id: &str,
    paths: &HashSet<String>,
) -> Result<(), RecordError> {
    for path in paths {
        sqlx::query(
            "UPDATE instance_content_entries SET server_override = 1, sides_unlocked = 1 \
             WHERE file_id = (SELECT id FROM instance_files \
             WHERE instance_id = ? AND relative_path = ? AND missing = 0)",
        )
        .bind(instance_id)
        .bind(path)
        .execute(pool)
        .await?;
    }
    Ok(())
}

/// The client-only files of the pack the server follows, by path.
pub async fn skipped_files(
    pool: &SqliteClient,
    instance_id: &str,
) -> Result<Vec<SkippedFile>, RecordError> {
    let rows: Vec<(String, String, i64, Option<String>, Option<String>)> =
        sqlx::query_as(
            "SELECT f.relative_path, f.sha1, f.size, e.project_id, e.version_id \
             FROM instance_files f JOIN instance_content_entries e ON e.file_id = f.id \
             WHERE f.instance_id = ? AND f.missing = 1 ORDER BY f.relative_path",
        )
        .bind(instance_id)
        .fetch_all(pool)
        .await?;
    Ok(rows
        .into_iter()
        .map(|(relative_path, sha1, size, project_id, version_id)| {
            SkippedFile {
                relative_path,
                sha1,
                size: u64::try_from(size).unwrap_or_default(),
                project_id,
                version_id,
            }
        })
        .collect())
}

pub(super) fn project_type_from_str(
    value: &str,
) -> Result<ProjectType, RecordError> {
    ProjectType::from_name(value).ok_or_else(|| {
        RecordError::Stored(format!("unknown content project type {value}"))
    })
}

fn timestamp(value: i64) -> DateTime<Utc> {
    Utc.timestamp_opt(value, 0)
        .single()
        .unwrap_or_else(Utc::now)
}

fn optional_timestamp(value: i64) -> Option<DateTime<Utc>> {
    Utc.timestamp_opt(value, 0).single()
}

fn unsigned(value: i64, column: &str) -> Result<u64, RecordError> {
    if value < 0 {
        return Err(RecordError::Stored(format!(
            "expected {column} to be non-negative"
        )));
    }

    Ok(value as u64)
}

pub async fn remove_file_storage(
    tx: &mut Transaction<Sqlite>,
    file_id: &str,
) -> sqlx::Result<()> {
    sqlx::query!(
        "DELETE FROM store_instance_files WHERE file_id = ?",
        file_id
    )
    .execute(&mut *tx)
    .await?;
    Ok(())
}
