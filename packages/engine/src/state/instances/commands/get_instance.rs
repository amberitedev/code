use crate::state::instances::RecordError;
use crate::state::instances::{
    ContentSet, Instance, InstanceLaunchOverrides, InstanceLink,
    SharedInstanceAttachment, adapters::sqlite::instance_rows,
};
use rsfx::sql_sqlite::SqliteClient;
use serde::{Deserialize, Serialize};

rsfx::import!({ IconConfig } from "@amberite/contracts/icons");

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct InstanceMetadata {
    pub instance: Instance,
    #[serde(default)]
    pub icon_config: Option<IconConfig>,
    pub applied_content_set: ContentSet,
    pub link: InstanceLink,
    /// The player's instance this server is linked to.
    #[serde(default)]
    pub parent_id: Option<String>,
    pub shared_instance: Option<SharedInstanceAttachment>,
    #[serde(default)]
    pub quarantined: bool,
    #[serde(default)]
    pub launch_blocked: bool,
    #[serde(default)]
    pub content_locked: bool,
    pub launch_overrides: InstanceLaunchOverrides,
}

pub async fn get_instance(
    instance_id: &str,
    pool: &SqliteClient,
) -> Result<Option<InstanceMetadata>, RecordError> {
    get_instance_metadata(instance_id, pool).await
}

pub(crate) async fn get_instance_metadata(
    instance_id: &str,
    pool: &SqliteClient,
) -> Result<Option<InstanceMetadata>, RecordError> {
    let Some(record) =
        instance_rows::get_instance_metadata_by_id(instance_id, pool).await?
    else {
        return Ok(None);
    };
    let quarantined =
        instance_rows::is_instance_quarantined(instance_id, pool).await?;

    Ok(Some(instance_metadata(record, quarantined)))
}

pub(crate) async fn get_instances_metadata(
    instance_ids: &[&str],
    pool: &SqliteClient,
) -> Result<Vec<InstanceMetadata>, RecordError> {
    let records =
        instance_rows::get_instance_metadata_many(instance_ids, pool).await?;
    let quarantined_ids =
        instance_rows::get_quarantined_instance_ids(pool).await?;

    Ok(records
        .into_iter()
        .map(|record| {
            let quarantined = quarantined_ids.contains(&record.instance.id);
            instance_metadata(record, quarantined)
        })
        .collect())
}

pub async fn list_instances(
    pool: &SqliteClient,
) -> Result<Vec<InstanceMetadata>, RecordError> {
    let records = instance_rows::list_instance_metadata(pool).await?;
    let quarantined_ids =
        instance_rows::get_quarantined_instance_ids(pool).await?;

    Ok(records
        .into_iter()
        .map(|record| {
            let quarantined = quarantined_ids.contains(&record.instance.id);
            instance_metadata(record, quarantined)
        })
        .collect())
}

fn instance_metadata(
    record: instance_rows::InstanceMetadataRecord,
    quarantined: bool,
) -> InstanceMetadata {
    let owned = record
        .shared_instance
        .as_ref()
        .is_some_and(|attachment| !attachment.role.is_member());
    let member_locked = quarantined && !owned;

    InstanceMetadata {
        launch_blocked: member_locked,
        content_locked: member_locked,
        instance: record.instance,
        icon_config: record.icon_config,
        applied_content_set: record.applied_content_set,
        link: record.link,
        parent_id: record.parent_id,
        shared_instance: record.shared_instance,
        quarantined,
        launch_overrides: record.launch_overrides,
    }
}
