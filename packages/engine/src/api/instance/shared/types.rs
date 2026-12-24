use super::*;
rsfx::import!({ InstanceUsers, InviteLink } from "@amberite/contracts/backend");
pub use crate::sharing::diff::{
    SharedInstanceUpdateDiff, SharedInstanceUpdateDiffType,
};
pub use crate::sharing::history::SharedInstanceHistoryEntry;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SharedInstanceUsers {
    pub user_ids: Vec<String>,
    #[serde(default)]
    pub users: Vec<SharedInstanceUser>,
    #[serde(default)]
    pub tokens: i32,
}

impl SharedInstanceUsers {
    pub(super) fn empty() -> Self {
        Self {
            user_ids: Vec::new(),
            users: Vec::new(),
            tokens: 0,
        }
    }

    /// Who the backend says a share is shared with. It tells a player nobody.
    pub(super) fn of(users: Option<&InstanceUsers>) -> crate::Result<Self> {
        let Some(users) = users else {
            return Ok(Self::empty());
        };
        Ok(Self {
            user_ids: users.users.iter().map(|user| user.id.clone()).collect(),
            users: users
                .users
                .iter()
                .map(SharedInstanceUser::of)
                .collect::<crate::Result<_>>()?,
            tokens: users.tokens as i32,
        })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedInstanceUser {
    pub id: String,
    pub username: String,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
    pub joined_at: Option<DateTime<Utc>>,
    pub join_type: SharedInstanceJoinType,
    pub last_played: Option<DateTime<Utc>>,
}

impl SharedInstanceUser {
    fn of(user: &InstanceUser) -> crate::Result<Self> {
        Ok(Self {
            id: user.id.clone(),
            username: user.username.clone(),
            display_name: user.display_name.clone(),
            avatar_url: user.avatar_url.clone(),
            joined_at: user.joined_at.as_deref().map(date).transpose()?,
            join_type: match user.join_type {
                JoinType::Owner => SharedInstanceJoinType::Owner,
                JoinType::Invite => SharedInstanceJoinType::Invite,
                JoinType::Link => SharedInstanceJoinType::Link,
            },
            last_played: user.last_played.as_deref().map(date).transpose()?,
        })
    }
}

/// A date the backend sent, which it writes as ISO 8601.
fn date(text: &str) -> crate::Result<DateTime<Utc>> {
    let date = DateTime::parse_from_rfc3339(text)
        .with_context(|| format!("the backend sent an invalid date: {text}"))?;
    Ok(date.with_timezone(&Utc))
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SharedInstanceJoinType {
    Owner,
    Invite,
    Link,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedInstanceInstallPreview {
    pub shared_instance_id: String,
    pub version: i32,
    pub name: String,
    pub icon_url: Option<String>,
    pub game_version: String,
    pub loader: ModLoader,
    pub mod_count: usize,
    pub external_file_count: usize,
    pub modpack_version_id: Option<String>,
    pub content_version_ids: Vec<String>,
    pub external_files: Vec<SharedInstanceExternalFilePreview>,
    #[serde(default)]
    pub removed_files: Vec<RemovedFile>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedInstanceExternalFilePreview {
    pub file_name: String,
    pub file_type: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedInstanceUpdatePreview {
    pub shared_instance_id: String,
    pub current_version: Option<i32>,
    pub latest_version: i32,
    pub update_available: bool,
    pub diffs: Vec<SharedInstanceUpdateDiff>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedInstancePublishPreview {
    pub shared_instance_id: String,
    pub latest_version: i32,
    pub diffs: Vec<SharedInstanceUpdateDiff>,
    pub files: Vec<SharedInstancePublishFile>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedInstancePublishFile {
    pub path: String,
    pub size: u64,
    /// In the instance, but a share cannot carry it (see `crate::sharing::rules`).
    pub blocked: bool,
    /// The share's latest version carries it.
    pub shared: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedInstanceInviteLink {
    pub invite_id: String,
    pub expires_at: DateTime<Utc>,
    pub max_uses: i32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedInstanceInvite {
    pub id: String,
    pub expiration: DateTime<Utc>,
    pub max_uses: i32,
    pub uses: i32,
}

impl SharedInstanceInvite {
    pub(super) fn of(link: &InviteLink) -> crate::Result<Self> {
        Ok(Self {
            id: link.id.clone(),
            expiration: date(&link.expiration)?,
            max_uses: link.max_uses as i32,
            uses: link.uses as i32,
        })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedInstanceInviteInstallPreview {
    pub shared_instance_id: String,
    pub inviter: Option<SharedInstanceInviteCreator>,
    pub manager_id: Option<String>,
    pub server_manager_name: Option<String>,
    pub server_manager_icon_url: Option<String>,
    pub instance_icon_url: Option<String>,
    pub instance_icon_config: Option<IconConfig>,
    pub preview: SharedInstanceInstallPreview,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SharedInstanceInviteCreator {
    pub id: String,
    pub name: String,
    pub avatar: Option<String>,
}

/// How many versions each share's local history keeps (`None` for all), and how many each
/// share has now, by share id.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SharedHistorySettings {
    pub kept: Option<usize>,
    pub entries: HashMap<String, usize>,
}

/// What relinking a local instance would link it to, shown before confirming.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedInstanceRelinkPreview {
    pub shared_instance_id: String,
    pub name: String,
    pub icon_url: Option<String>,
    pub version: i32,
    pub game_version: String,
    pub loader: ModLoader,
    pub game_version_mismatch: bool,
    pub loader_mismatch: bool,
    pub blocker: Option<SharedInstanceRelinkBlocker>,
}

/// Why a shared instance can't be relinked to a local instance.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum SharedInstanceRelinkBlocker {
    /// Only the owner's instance can be relinked.
    NotOwner,
    /// Shared instances of a server are managed by the server.
    ServerManaged,
    /// Another local instance is already linked to the shared instance.
    AlreadyLinked {
        instance_id: String,
        instance_name: String,
    },
}
