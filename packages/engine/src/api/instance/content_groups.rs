//! The groups a user sorts one kind of an instance's content into. They belong to the instance,
//! not to a content set, and stay on this computer: a share does not carry them.

use std::collections::HashSet;
use std::sync::Arc;

use anyhow::bail;
use futures::Stream;
use rsfx::sql::Transaction;
use sqlx::Sqlite;
use uuid::Uuid;

use crate::changes::{self, keys};
use crate::state::instances::adapters::sqlite::{
    content_group_rows as rows, instance_rows,
};
use crate::state::{Engine, ProjectType};
use crate::{Error, ErrorKind};

rsfx::import!({ ContentGroup } from "@amberite/contracts/engine");

const MAX_GROUP_NAME_LENGTH: usize = 256;
const MAX_ITEM_KEY_LENGTH: usize = 1024;

/// The instance's groups, now and again after each change to them. `None` once the instance is
/// gone. An error ends the stream.
pub fn watch_content_groups(
    state: &Arc<Engine>,
    instance_id: &str,
) -> impl Stream<Item = crate::Result<Option<Vec<ContentGroup>>>> + Send + use<>
{
    let (engine, id) = (Arc::clone(state), instance_id.to_owned());
    state
        .pool
        .reactive([keys::content_groups(instance_id)], move || {
            let (engine, id) = (Arc::clone(&engine), id.clone());
            async move {
                let path =
                    instance_rows::get_instance_path_by_id(&id, &engine.pool)
                        .await?;
                match path {
                    Some(_) => rows::get_content_groups(&id, &engine.pool)
                        .await
                        .map(Some),
                    None => Ok(None),
                }
            }
        })
}

#[tracing::instrument(skip(state))]
pub async fn create_content_group(
    state: &Engine,
    instance_id: &str,
    project_type: ProjectType,
    name: &str,
    item_keys: Vec<String>,
) -> crate::Result<ContentGroup> {
    let name = validate_group_name(name)?;
    let item_keys = normalize_item_keys(item_keys)?;
    let id = Uuid::new_v4().to_string();
    state
        .pool
        .with_transaction(async |tx| {
            rows::insert_first_content_group(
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

    changes::content_groups(state, instance_id);
    Ok(ContentGroup {
        id,
        project_type: project_type.into(),
        name: name.to_owned(),
        item_keys,
    })
}

#[tracing::instrument(skip(state))]
pub async fn rename_content_group(
    state: &Engine,
    instance_id: &str,
    id: &str,
    new_name: &str,
) -> crate::Result<()> {
    let new_name = validate_group_name(new_name)?;
    if !rows::rename_content_group(instance_id, id, new_name, &state.pool)
        .await?
    {
        bail!(unknown_group());
    }
    changes::content_groups(state, instance_id);
    Ok(())
}

#[tracing::instrument(skip(state))]
pub async fn delete_content_group(
    state: &Engine,
    instance_id: &str,
    id: &str,
) -> crate::Result<()> {
    if !rows::delete_content_group(instance_id, id, &state.pool).await? {
        bail!(unknown_group());
    }
    changes::content_groups(state, instance_id);
    Ok(())
}

#[tracing::instrument(skip(state))]
pub async fn set_content_group_order(
    state: &Engine,
    instance_id: &str,
    project_type: ProjectType,
    group_ids: &[String],
) -> crate::Result<()> {
    state
        .pool
        .with_transaction(async |tx| {
            let existing = rows::get_content_group_ids(
                instance_id,
                project_type,
                &mut *tx,
            )
            .await?;
            let ordered = group_ids.iter().collect::<HashSet<_>>();
            if ordered.len() != group_ids.len()
                || ordered != existing.iter().collect()
            {
                bail!(ErrorKind::InputError(
                    "content group order must list every group exactly once"
                        .to_string(),
                ));
            }
            for (display_order, id) in (0..).zip(group_ids) {
                rows::set_content_group_display_order(
                    id,
                    display_order,
                    &mut *tx,
                )
                .await?;
            }
            Ok::<_, Error>(())
        })
        .await?;
    changes::content_groups(state, instance_id);
    Ok(())
}

/// Moves the items to the group, or out of the one each is in when it is `None`.
#[tracing::instrument(skip(state))]
pub async fn set_content_group_memberships(
    state: &Engine,
    instance_id: &str,
    project_type: ProjectType,
    item_keys: Vec<String>,
    group_id: Option<&str>,
) -> crate::Result<()> {
    let item_keys = normalize_item_keys(item_keys)?;
    if item_keys.is_empty() {
        return Ok(());
    }
    state
        .pool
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
    changes::content_groups(state, instance_id);
    Ok(())
}

async fn set_memberships(
    instance_id: &str,
    project_type: ProjectType,
    item_keys: &[String],
    group_id: Option<&str>,
    tx: &mut Transaction<Sqlite>,
) -> crate::Result<()> {
    let Some(group_id) = group_id else {
        for key in item_keys {
            rows::delete_content_group_membership(
                instance_id,
                project_type,
                key,
                &mut *tx,
            )
            .await?;
        }
        return Ok(());
    };
    let groups =
        rows::get_content_group_ids(instance_id, project_type, &mut *tx)
            .await?;
    if !groups.iter().any(|id| id == group_id) {
        bail!(unknown_group());
    }
    for key in item_keys {
        rows::upsert_content_group_membership(
            instance_id,
            project_type,
            key,
            group_id,
            &mut *tx,
        )
        .await?;
    }
    Ok(())
}

fn unknown_group() -> ErrorKind {
    ErrorKind::InputError("this group no longer exists".to_string())
}

fn validate_group_name(name: &str) -> crate::Result<&str> {
    let name = name.trim();
    if name.is_empty() {
        bail!(ErrorKind::InputError(
            "group name cannot be empty".to_string(),
        ));
    }
    if name.chars().count() > MAX_GROUP_NAME_LENGTH {
        bail!(ErrorKind::InputError(format!(
            "group name cannot exceed {MAX_GROUP_NAME_LENGTH} characters"
        )));
    }
    Ok(name)
}

/// The keys without repeats, in their order.
fn normalize_item_keys(item_keys: Vec<String>) -> crate::Result<Vec<String>> {
    let mut unique = HashSet::new();
    let mut normalized = Vec::with_capacity(item_keys.len());
    for item_key in item_keys {
        if item_key.trim().is_empty() || item_key.len() > MAX_ITEM_KEY_LENGTH {
            bail!(ErrorKind::InputError(
                "content group item key is invalid".to_string(),
            ));
        }
        if unique.insert(item_key.clone()) {
            normalized.push(item_key);
        }
    }
    Ok(normalized)
}
