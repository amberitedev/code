use super::content_rows::project_type_from_str;
use crate::state::ProjectType;
use rsfx::sql::Transaction;
use sqlx::{Executor, Sqlite};

rsfx::import!({ ContentGroup } from "@amberite/contracts/engine");

/// The instance's groups of every kind, each kind's in the order they are shown.
pub(crate) async fn get_content_groups<'e, E>(
    instance_id: &str,
    exec: E,
) -> crate::Result<Vec<ContentGroup>>
where
    E: Executor<'e, Database = Sqlite>,
{
    let rows = sqlx::query!(
        r#"
		SELECT
			content_group.id,
			content_group.content_type,
			content_group.name,
			membership.item_key AS "item_key?"
		FROM instance_content_groups content_group
		LEFT JOIN instance_content_group_memberships membership
			ON membership.group_id = content_group.id
		WHERE content_group.instance_id = ?
		ORDER BY
			content_group.content_type,
			content_group.display_order,
			content_group.rowid,
			membership.item_key
		"#,
        instance_id,
    )
    .fetch_all(exec)
    .await?;

    let mut groups = Vec::<ContentGroup>::new();
    for row in rows {
        if groups.last().is_none_or(|group| group.id != row.id) {
            groups.push(ContentGroup {
                id: row.id,
                project_type: project_type_from_str(&row.content_type)?.into(),
                name: row.name,
                item_keys: Vec::new(),
            });
        }
        if let (Some(group), Some(key)) = (groups.last_mut(), row.item_key) {
            group.item_keys.push(key);
        }
    }
    Ok(groups)
}

pub(crate) async fn get_content_group_ids(
    instance_id: &str,
    project_type: ProjectType,
    tx: &mut Transaction<Sqlite>,
) -> crate::Result<Vec<String>> {
    let content_type = project_type.get_name();
    Ok(sqlx::query_scalar!(
        "
		SELECT id
		FROM instance_content_groups
		WHERE instance_id = ? AND content_type = ?
		",
        instance_id,
        content_type,
    )
    .fetch_all(&mut *tx)
    .await?)
}

/// Adds the group before the others of its kind.
pub(crate) async fn insert_first_content_group(
    id: &str,
    instance_id: &str,
    project_type: ProjectType,
    name: &str,
    tx: &mut Transaction<Sqlite>,
) -> crate::Result<()> {
    let content_type = project_type.get_name();
    sqlx::query!(
        "
		UPDATE instance_content_groups
		SET display_order = display_order + 1
		WHERE instance_id = ? AND content_type = ?
		",
        instance_id,
        content_type,
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        "
		INSERT INTO instance_content_groups (id, instance_id, content_type, name, display_order)
		VALUES (?, ?, ?, ?, 0)
		",
        id,
        instance_id,
        content_type,
        name,
    )
    .execute(&mut *tx)
    .await?;
    Ok(())
}

/// Whether the instance had the group.
pub(crate) async fn rename_content_group<'e, E>(
    instance_id: &str,
    id: &str,
    name: &str,
    exec: E,
) -> crate::Result<bool>
where
    E: Executor<'e, Database = Sqlite>,
{
    let result = sqlx::query!(
        "UPDATE instance_content_groups SET name = ? WHERE id = ? AND instance_id = ?",
        name,
        id,
        instance_id,
    )
    .execute(exec)
    .await?;
    Ok(result.rows_affected() > 0)
}

/// Whether the instance had the group. Its memberships go with it.
pub(crate) async fn delete_content_group<'e, E>(
    instance_id: &str,
    id: &str,
    exec: E,
) -> crate::Result<bool>
where
    E: Executor<'e, Database = Sqlite>,
{
    let result = sqlx::query!(
        "DELETE FROM instance_content_groups WHERE id = ? AND instance_id = ?",
        id,
        instance_id,
    )
    .execute(exec)
    .await?;
    Ok(result.rows_affected() > 0)
}

pub(crate) async fn set_content_group_display_order(
    id: &str,
    display_order: i64,
    tx: &mut Transaction<Sqlite>,
) -> crate::Result<()> {
    sqlx::query!(
        "UPDATE instance_content_groups SET display_order = ? WHERE id = ?",
        display_order,
        id,
    )
    .execute(&mut *tx)
    .await?;
    Ok(())
}

/// Moves the item to the group, out of the one it was in.
pub(crate) async fn upsert_content_group_membership(
    instance_id: &str,
    project_type: ProjectType,
    item_key: &str,
    group_id: &str,
    tx: &mut Transaction<Sqlite>,
) -> crate::Result<()> {
    let content_type = project_type.get_name();
    sqlx::query!(
        "
		INSERT INTO instance_content_group_memberships (instance_id, content_type, item_key, group_id)
		VALUES (?, ?, ?, ?)
		ON CONFLICT (instance_id, content_type, item_key)
		DO UPDATE SET group_id = excluded.group_id
		",
        instance_id,
        content_type,
        item_key,
        group_id,
    )
    .execute(&mut *tx)
    .await?;
    Ok(())
}

pub(crate) async fn delete_content_group_membership(
    instance_id: &str,
    project_type: ProjectType,
    item_key: &str,
    tx: &mut Transaction<Sqlite>,
) -> crate::Result<()> {
    let content_type = project_type.get_name();
    sqlx::query!(
        "
		DELETE FROM instance_content_group_memberships
		WHERE instance_id = ? AND content_type = ? AND item_key = ?
		",
        instance_id,
        content_type,
        item_key,
    )
    .execute(&mut *tx)
    .await?;
    Ok(())
}
