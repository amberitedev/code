use crate::state::SyncedInstance;
use crate::state::SyncedOptions;
use engine::ErrorKind;
pub(crate) use engine::server_list::{
    nbt_from_bytes, nbt_to_bytes, read_nbt_file,
};
use engine::state::{InstanceInstallStage, InstanceMetadata, SyncedOption};
use engine::util::io;
use sha1_smol::Sha1;
use std::path::{Path, PathBuf};

pub(crate) struct SyncCheckpoint {
    pub expected_sha1: String,
    pub merge_base: Option<Vec<u8>>,
    pub source_revision: i64,
    pub status: CheckpointStatus,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum CheckpointStatus {
    Pending,
    Ready,
}

impl CheckpointStatus {
    fn from_str(value: &str) -> Option<Self> {
        match value {
            "pending" => Some(Self::Pending),
            "ready" => Some(Self::Ready),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum LinkMode {
    Symbolic,
    #[cfg(windows)]
    Hard,
    #[cfg(windows)]
    Copy,
}

impl LinkMode {
    fn as_str(self) -> &'static str {
        match self {
            Self::Symbolic => "symbolic",
            #[cfg(windows)]
            Self::Hard => "hard",
            #[cfg(windows)]
            Self::Copy => "copy",
        }
    }
}

pub(crate) fn safe_instance_id(instance_id: &str) -> String {
    instance_id.replace([':', '/', '\\'], "_")
}

pub(crate) fn instance_dir(
    metadata: &InstanceMetadata,
    state: &SyncedOptions,
) -> PathBuf {
    state
        .directories
        .instances_dir()
        .join(&metadata.instance.path)
}

pub(crate) fn sync_files_are_protected(metadata: &InstanceMetadata) -> bool {
    matches!(
        metadata.instance.install_stage,
        InstanceInstallStage::MinecraftInstalling
            | InstanceInstallStage::PackInstalling
    )
}

pub(crate) async fn instance_is_running(
    metadata: &InstanceMetadata,
    state: &SyncedOptions,
) -> engine::Result<bool> {
    state
        .process_manager
        .is_running(&metadata.instance.id)
        .await
}

pub(crate) fn option_can_apply_while_running(option: SyncedOption) -> bool {
    matches!(
        option,
        SyncedOption::GameOptions
            | SyncedOption::Screenshots
            | SyncedOption::ResourcePacks
    )
}

pub(crate) fn instance_option_enabled(
    metadata: &SyncedInstance,
    option: SyncedOption,
) -> bool {
    match option {
        SyncedOption::GameOptions => metadata.synced.game_options,
        SyncedOption::CommandHistory => metadata.synced.command_history,
        SyncedOption::MultiplayerServers => metadata.synced.multiplayer_servers,
        SyncedOption::CreativeHotbars => metadata.synced.creative_hotbars,
        SyncedOption::Screenshots => metadata.synced.screenshots,
        SyncedOption::ResourcePacks => metadata.synced.resource_packs,
        SyncedOption::DataPacks => metadata.synced.data_packs,
    }
}

pub(crate) async fn ensure_link(
    source: &Path,
    target: &Path,
) -> engine::Result<LinkMode> {
    if let Some(parent) = target.parent() {
        io::create_dir_all(parent).await?;
    }
    if tokio::fs::symlink_metadata(target)
        .await
        .is_ok_and(|metadata| metadata.file_type().is_symlink())
        && tokio::fs::read_link(target)
            .await
            .is_ok_and(|current| current == source)
    {
        return Ok(LinkMode::Symbolic);
    }
    make_replaceable(target)?;
    let source = source.to_owned();
    Ok(io::replace(target, move |new| link(&source, new)).await?)
}

/// Windows deletes a read-only file, but lets nothing be renamed over one.
#[expect(
    clippy::permissions_set_readonly_false,
    reason = "only on Windows, where it changes no one's rights"
)]
fn make_replaceable(target: &Path) -> std::io::Result<()> {
    let Ok(metadata) = std::fs::symlink_metadata(target) else {
        return Ok(());
    };
    let mut permissions = metadata.permissions();
    if cfg!(windows) && metadata.is_file() && permissions.readonly() {
        permissions.set_readonly(false);
        std::fs::set_permissions(target, permissions)?;
    }
    Ok(())
}

fn link(source: &Path, new: &Path) -> std::io::Result<LinkMode> {
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(source, new)?;
        Ok(LinkMode::Symbolic)
    }
    #[cfg(windows)]
    {
        if std::os::windows::fs::symlink_file(source, new).is_ok() {
            return Ok(LinkMode::Symbolic);
        }
        if std::fs::hard_link(source, new).is_ok() {
            return Ok(LinkMode::Hard);
        }
        io::copy_to_disk(source, new)?;
        Ok(LinkMode::Copy)
    }
}

/// Replaces a link to `source` with a copy of it.
///
/// The game can modify both of these, so `target` could be a link to something else,
/// and `source` could also be a link.
pub(crate) async fn detach_link(
    source: &Path,
    target: &Path,
    state: &SyncedOptions,
) -> engine::Result<()> {
    let Ok(metadata) = tokio::fs::symlink_metadata(target).await else {
        return Ok(());
    };
    let contents = if !metadata.is_symlink() {
        let (Some(instance_dir), Some(file_name)) =
            (target.parent(), target.file_name())
        else {
            return Err(ErrorKind::InputError(format!(
                "invalid link path {}",
                target.display()
            ))
            .into());
        };
        Some(io::read_no_follow(instance_dir, Path::new(file_name)).await?)
    } else {
        let synced_options_dir = state.directories.synced_options_dir();
        let linked = tokio::fs::read_link(target).await.unwrap_or_default();
        let synced_path = [linked.as_path(), source]
            .into_iter()
            .find_map(|path| path.strip_prefix(&synced_options_dir).ok());
        match synced_path {
            Some(path) => {
                match io::read_no_follow(&synced_options_dir, path).await {
                    Ok(contents) => Some(contents),
                    Err(error)
                        if error.kind() == std::io::ErrorKind::NotFound =>
                    {
                        None
                    }
                    Err(error) => return Err(error.into()),
                }
            }
            None => None,
        }
    };
    match contents {
        Some(contents) => {
            make_replaceable(target)?;
            io::write(target, contents).await?;
        }
        None => std::fs::remove_file(target)?,
    }
    Ok(())
}

pub(crate) async fn begin_checkpoint(
    instance_id: &str,
    option: SyncedOption,
    variant: &str,
    expected_sha1: &str,
    merge_base: Option<&[u8]>,
    source_revision: i64,
    state: &SyncedOptions,
) -> engine::Result<()> {
    let option_name = option.as_str();
    sqlx::query!(
        "
		INSERT INTO instance_sync_checkpoints
			(instance_id, feature, variant, expected_sha1, merge_base,
			 source_revision, status, link_mode)
		VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL)
		ON CONFLICT(instance_id, feature, variant) DO UPDATE SET
			expected_sha1 = excluded.expected_sha1,
			merge_base = excluded.merge_base,
			source_revision = excluded.source_revision,
			status = 'pending',
			link_mode = NULL
		",
        instance_id,
        option_name,
        variant,
        expected_sha1,
        merge_base,
        source_revision,
    )
    .execute(state.db())
    .await?;
    Ok(())
}

pub(crate) async fn finish_checkpoint(
    instance_id: &str,
    option: SyncedOption,
    variant: &str,
    mode: LinkMode,
    state: &SyncedOptions,
) -> engine::Result<()> {
    let option_name = option.as_str();
    let link_mode = mode.as_str();
    sqlx::query!(
        "
		UPDATE instance_sync_checkpoints
		SET status = 'ready', link_mode = ?
		WHERE instance_id = ? AND feature = ? AND variant = ?
		",
        link_mode,
        instance_id,
        option_name,
        variant,
    )
    .execute(state.db())
    .await?;
    Ok(())
}

pub(crate) async fn finish_plain_checkpoint(
    instance_id: &str,
    option: SyncedOption,
    variant: &str,
    state: &SyncedOptions,
) -> engine::Result<()> {
    let option_name = option.as_str();
    sqlx::query!(
        "
		UPDATE instance_sync_checkpoints
		SET status = 'ready', link_mode = NULL
		WHERE instance_id = ? AND feature = ? AND variant = ?
		",
        instance_id,
        option_name,
        variant,
    )
    .execute(state.db())
    .await?;
    Ok(())
}

pub(crate) async fn checkpoint(
    instance_id: &str,
    option: SyncedOption,
    variant: &str,
    state: &SyncedOptions,
) -> engine::Result<Option<SyncCheckpoint>> {
    let option_name = option.as_str();
    let row = sqlx::query!(
        r#"
		SELECT expected_sha1, merge_base,
			source_revision AS "source_revision!: i64", status
		FROM instance_sync_checkpoints
		WHERE instance_id = ? AND feature = ? AND variant = ?
		"#,
        instance_id,
        option_name,
        variant,
    )
    .fetch_optional(state.db())
    .await?;
    row.map(|row| {
        Ok(SyncCheckpoint {
            expected_sha1: row.expected_sha1,
            merge_base: row.merge_base,
            source_revision: row.source_revision,
            status: CheckpointStatus::from_str(&row.status).ok_or(
                ErrorKind::InputError(format!(
                    "unknown sync checkpoint status {}",
                    row.status
                )),
            )?,
        })
    })
    .transpose()
}

pub(crate) async fn sha1_file(path: &Path) -> engine::Result<String> {
    Ok(Sha1::from(io::read(path).await?).digest().to_string())
}

pub(crate) fn sha1_bytes(bytes: &[u8]) -> String {
    Sha1::from(bytes).digest().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_link_takes_the_place_of_a_read_only_file_and_of_a_link() {
        let folder = tempfile::tempdir().unwrap();
        let [first, second, target] = ["first", "second", "options.txt"]
            .map(|name| folder.path().join(name));
        for path in [&first, &second, &target] {
            std::fs::write(path, path.as_os_str().as_encoded_bytes()).unwrap();
        }
        let mut read_only = std::fs::metadata(&target).unwrap().permissions();
        read_only.set_readonly(true);
        std::fs::set_permissions(&target, read_only).unwrap();

        for source in [&first, &first, &second] {
            ensure_link(source, &target).await.unwrap();
            let seen = std::fs::read(&target).unwrap();
            assert_eq!(seen, source.as_os_str().as_encoded_bytes());
        }
        assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 3);
    }

    /// What `link` makes without the right to make symbolic links, at every sync again.
    #[cfg(windows)]
    #[tokio::test]
    async fn a_hard_link_takes_the_place_of_one_to_the_same_file() {
        let folder = tempfile::tempdir().unwrap();
        let [source, target] =
            ["source", "target"].map(|name| folder.path().join(name));
        std::fs::write(&source, "history").unwrap();

        for _ in 0..2 {
            let source = source.clone();
            io::replace(&target, move |new| std::fs::hard_link(&source, new))
                .await
                .unwrap();
        }
        assert_eq!(std::fs::read(&target).unwrap(), b"history");
        assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 2);
    }
}
