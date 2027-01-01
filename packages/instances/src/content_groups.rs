//! The groups a user sorts one kind of an instance's content into. They belong to the instance,
//! not to a content set, and stay on this computer: a share does not carry them.

mod rows;

use std::collections::HashSet;

use futures::Stream;
use rsfx::sql::{SqlError, Transaction};
use rsfx::sql_sqlite::SqliteClient;
use sqlx::Sqlite;
use uuid::Uuid;

use crate::changes::{self, keys};
use crate::state::ProjectType;
use crate::state::instances::adapters::sqlite::instance_rows;

rsfx::import!({ ContentGroup } from "@amberite/contracts/engine");

const MAX_NAME_LENGTH: usize = 256;
const MAX_ITEM_KEY_LENGTH: usize = 1024;

/// Each but the last is told to the user as it is.
#[derive(Debug, thiserror::Error)]
pub enum ContentGroupError {
    #[error("This group no longer exists")]
    Gone,
    #[error("Group name cannot be empty")]
    EmptyName,
    #[error("Group name cannot exceed {MAX_NAME_LENGTH} characters")]
    LongName,
    #[error("Content group item key is invalid")]
    ItemKey,
    #[error("Content group order must list every group exactly once")]
    Order,
    #[error(transparent)]
    Database(#[from] SqlError),
}

pub struct ContentGroups {
    pool: SqliteClient,
}

impl ContentGroups {
    pub(crate) fn new(pool: SqliteClient) -> Self {
        Self { pool }
    }

    /// The instance's groups, now and again after each change to them. `None` once the instance is
    /// gone. An error ends the stream.
    pub fn watch(
        &self,
        instance_id: &str,
    ) -> impl Stream<Item = crate::Result<Option<Vec<ContentGroup>>>> + Send + use<>
    {
        let (pool, id) = (self.pool.clone(), instance_id.to_owned());
        self.pool
            .reactive([keys::content_groups(instance_id)], move || {
                let (pool, id) = (pool.clone(), id.clone());
                async move {
                    let path =
                        instance_rows::get_instance_path_by_id(&id, &pool);
                    match path.await? {
                        Some(_) => Ok(Some(rows::list(&id, &pool).await?)),
                        None => Ok(None),
                    }
                }
            })
    }

    #[tracing::instrument(skip(self))]
    pub async fn create(
        &self,
        instance_id: &str,
        project_type: ProjectType,
        name: &str,
        item_keys: Vec<String>,
    ) -> Result<ContentGroup, ContentGroupError> {
        let name = validate_name(name)?;
        let item_keys = normalize_item_keys(item_keys)?;
        let id = Uuid::new_v4().to_string();
        self.pool
            .with_transaction(async |tx| {
                rows::insert_first(
                    &id,
                    instance_id,
                    project_type,
                    name,
                    &mut *tx,
                )
                .await?;
                set_memberships(
                    instance_id,
                    project_type,
                    &item_keys,
                    Some(&id),
                    &mut *tx,
                )
                .await
            })
            .await?;

        changes::content_groups(&self.pool, instance_id);
        Ok(ContentGroup {
            id,
            project_type: project_type.into(),
            name: name.to_owned(),
            item_keys,
        })
    }

    #[tracing::instrument(skip(self))]
    pub async fn rename(
        &self,
        instance_id: &str,
        id: &str,
        new_name: &str,
    ) -> Result<(), ContentGroupError> {
        let new_name = validate_name(new_name)?;
        if !rows::rename(instance_id, id, new_name, &self.pool).await? {
            return Err(ContentGroupError::Gone);
        }
        changes::content_groups(&self.pool, instance_id);
        Ok(())
    }

    #[tracing::instrument(skip(self))]
    pub async fn delete(
        &self,
        instance_id: &str,
        id: &str,
    ) -> Result<(), ContentGroupError> {
        if !rows::delete(instance_id, id, &self.pool).await? {
            return Err(ContentGroupError::Gone);
        }
        changes::content_groups(&self.pool, instance_id);
        Ok(())
    }

    #[tracing::instrument(skip(self))]
    pub async fn set_order(
        &self,
        instance_id: &str,
        project_type: ProjectType,
        group_ids: &[String],
    ) -> Result<(), ContentGroupError> {
        self.pool
            .with_transaction(async |tx| {
                let existing =
                    rows::ids(instance_id, project_type, &mut *tx).await?;
                let ordered = group_ids.iter().collect::<HashSet<_>>();
                if ordered.len() != group_ids.len()
                    || ordered != existing.iter().collect()
                {
                    return Err(ContentGroupError::Order);
                }
                for (display_order, id) in (0..).zip(group_ids) {
                    rows::set_display_order(id, display_order, &mut *tx)
                        .await?;
                }
                Ok(())
            })
            .await?;
        changes::content_groups(&self.pool, instance_id);
        Ok(())
    }

    /// Moves the items to the group, or out of the one each is in when it is `None`.
    #[tracing::instrument(skip(self))]
    pub async fn move_items(
        &self,
        instance_id: &str,
        project_type: ProjectType,
        item_keys: Vec<String>,
        group_id: Option<&str>,
    ) -> Result<(), ContentGroupError> {
        let item_keys = normalize_item_keys(item_keys)?;
        if item_keys.is_empty() {
            return Ok(());
        }
        self.pool
            .with_transaction(async |tx| {
                set_memberships(
                    instance_id,
                    project_type,
                    &item_keys,
                    group_id,
                    &mut *tx,
                )
                .await
            })
            .await?;
        changes::content_groups(&self.pool, instance_id);
        Ok(())
    }
}

async fn set_memberships(
    instance_id: &str,
    project_type: ProjectType,
    item_keys: &[String],
    group_id: Option<&str>,
    tx: &mut Transaction<Sqlite>,
) -> Result<(), ContentGroupError> {
    let Some(group_id) = group_id else {
        for key in item_keys {
            rows::remove_member(instance_id, project_type, key, &mut *tx)
                .await?;
        }
        return Ok(());
    };
    let groups = rows::ids(instance_id, project_type, &mut *tx).await?;
    if !groups.iter().any(|id| id == group_id) {
        return Err(ContentGroupError::Gone);
    }
    for key in item_keys {
        rows::set_member(instance_id, project_type, key, group_id, &mut *tx)
            .await?;
    }
    Ok(())
}

fn validate_name(name: &str) -> Result<&str, ContentGroupError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(ContentGroupError::EmptyName);
    }
    if name.chars().count() > MAX_NAME_LENGTH {
        return Err(ContentGroupError::LongName);
    }
    Ok(name)
}

/// The keys without repeats, in their order.
fn normalize_item_keys(
    item_keys: Vec<String>,
) -> Result<Vec<String>, ContentGroupError> {
    let mut unique = HashSet::new();
    let mut normalized = Vec::with_capacity(item_keys.len());
    for item_key in item_keys {
        if item_key.trim().is_empty() || item_key.len() > MAX_ITEM_KEY_LENGTH {
            return Err(ContentGroupError::ItemKey);
        }
        if unique.insert(item_key.clone()) {
            normalized.push(item_key);
        }
    }
    Ok(normalized)
}
