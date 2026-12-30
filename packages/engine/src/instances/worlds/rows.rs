//! What Amberite remembers of a world or a server that Minecraft's own files do not hold.

use std::collections::HashMap;

rsfx::import!({ DisplayStatus, WorldType } from "@amberite/contracts/engine");

pub(super) struct AttachedWorldData {
    pub display_status: DisplayStatus,
    pub project_id: Option<String>,
    pub content_kind: Option<String>,
}

impl AttachedWorldData {
    pub(super) async fn get_for_world(
        instance_id: &str,
        world_type: &WorldType,
        world_id: &str,
        exec: impl sqlx::Executor<'_, Database = sqlx::Sqlite>,
    ) -> crate::Result<Option<Self>> {
        let world_type = world_type_text(world_type);

        let attached_data = sqlx::query!(
            "
			SELECT display_status, project_id, content_kind
			FROM attached_world_data
			WHERE instance_id = ? and world_type = ? and world_id = ?
			",
            instance_id,
            world_type,
            world_id,
        )
        .fetch_optional(exec)
        .await?;

        Ok(attached_data.map(|row| AttachedWorldData {
            display_status: read_display_status(&row.display_status),
            project_id: row.project_id,
            content_kind: row.content_kind,
        }))
    }

    pub(super) async fn get_all_for_instance(
        instance_id: &str,
        exec: impl sqlx::Executor<'_, Database = sqlx::Sqlite>,
    ) -> crate::Result<HashMap<(WorldType, String), Self>> {
        let attached_data = sqlx::query!(
            "
			SELECT world_type, world_id, display_status, project_id, content_kind
			FROM attached_world_data
			WHERE instance_id = ?
			",
            instance_id,
        )
        .fetch_all(exec)
        .await?;

        Ok(attached_data
            .into_iter()
            .map(|row| {
                let world_type = read_world_type(&row.world_type);
                let display_status = read_display_status(&row.display_status);
                (
                    (world_type, row.world_id),
                    AttachedWorldData {
                        display_status,
                        project_id: row.project_id,
                        content_kind: row.content_kind,
                    },
                )
            })
            .collect())
    }

    pub(super) async fn remove_for_world(
        instance_id: &str,
        world_type: &WorldType,
        world_id: &str,
        exec: impl sqlx::Executor<'_, Database = sqlx::Sqlite>,
    ) -> crate::Result<()> {
        let world_type = world_type_text(world_type);

        sqlx::query!(
            "
			DELETE FROM attached_world_data
			WHERE instance_id = ? and world_type = ? and world_id = ?
			",
            instance_id,
            world_type,
            world_id,
        )
        .execute(exec)
        .await?;

        Ok(())
    }
}

pub(super) async fn set_display_status(
    instance_id: &str,
    world_type: &WorldType,
    world_id: &str,
    display_status: &DisplayStatus,
    exec: impl sqlx::Executor<'_, Database = sqlx::Sqlite>,
) -> crate::Result<()> {
    let world_type = world_type_text(world_type);
    let display_status = display_status_text(display_status);

    sqlx::query!(
        "
		INSERT INTO attached_world_data (instance_id, world_type, world_id, display_status)
		VALUES (?, ?, ?, ?)
		ON CONFLICT (instance_id, world_type, world_id) DO UPDATE
			SET display_status = excluded.display_status
		",
        instance_id,
        world_type,
        world_id,
        display_status,
    )
    .execute(exec)
    .await?;

    Ok(())
}

pub(super) async fn set_project_id(
    instance_id: &str,
    world_type: &WorldType,
    world_id: &str,
    project_id: &str,
    exec: impl sqlx::Executor<'_, Database = sqlx::Sqlite>,
) -> crate::Result<()> {
    let world_type = world_type_text(world_type);

    sqlx::query!(
        "
		INSERT INTO attached_world_data (instance_id, world_type, world_id, project_id)
		VALUES (?, ?, ?, ?)
		ON CONFLICT (instance_id, world_type, world_id) DO UPDATE
			SET project_id = excluded.project_id
		",
        instance_id,
        world_type,
        world_id,
        project_id,
    )
    .execute(exec)
    .await?;

    Ok(())
}

pub(super) async fn set_content_kind(
    instance_id: &str,
    world_type: &WorldType,
    world_id: &str,
    content_kind: &str,
    exec: impl sqlx::Executor<'_, Database = sqlx::Sqlite>,
) -> crate::Result<()> {
    let world_type = world_type_text(world_type);

    sqlx::query!(
        "
		INSERT INTO attached_world_data (instance_id, world_type, world_id, content_kind)
		VALUES (?, ?, ?, ?)
		ON CONFLICT (instance_id, world_type, world_id) DO UPDATE
			SET content_kind = excluded.content_kind
		",
        instance_id,
        world_type,
        world_id,
        content_kind,
    )
    .execute(exec)
    .await?;

    Ok(())
}

fn world_type_text(world_type: &WorldType) -> &'static str {
    match world_type {
        WorldType::Singleplayer => "singleplayer",
        WorldType::Server => "server",
    }
}

fn read_world_type(text: &str) -> WorldType {
    match text {
        "server" => WorldType::Server,
        _ => WorldType::Singleplayer,
    }
}

fn display_status_text(status: &DisplayStatus) -> &'static str {
    match status {
        DisplayStatus::Normal => "normal",
        DisplayStatus::Hidden => "hidden",
        DisplayStatus::Favorite => "favorite",
    }
}

fn read_display_status(text: &str) -> DisplayStatus {
    match text {
        "hidden" => DisplayStatus::Hidden,
        "favorite" => DisplayStatus::Favorite,
        _ => DisplayStatus::Normal,
    }
}
