use crate::ErrorKind;
use crate::state::content_store::PathError;
use crate::state::content_store::model::InstancePathContent;
use crate::util::content_hash::hash_file;
use crate::util::io;
use anyhow::bail;
use std::fs::Metadata;
use std::path::Path;
use tokio::fs::{self, File};

pub(crate) async fn symlink_metadata_if_exists(
    path: &Path,
) -> std::io::Result<Option<Metadata>> {
    match fs::symlink_metadata(path).await {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

pub async fn sync_directory(path: &Path) -> crate::Result<()> {
    #[cfg(unix)]
    File::open(path).await?.sync_all().await?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

#[expect(
    clippy::disallowed_methods,
    reason = "a copy is renamed or checked once it is on disk"
)]
pub(crate) async fn writable_copy(
    source: &Path,
    destination: &Path,
) -> crate::Result<()> {
    let mut input = File::open(source).await?;
    let permissions = input.metadata().await?.permissions();
    let mut output = File::create(destination).await?;
    tokio::io::copy(&mut input, &mut output).await?;
    io::finish(&mut output).await?;
    fs::set_permissions(destination, permissions).await?;
    make_writable(destination).await
}

async fn make_writable(destination: &Path) -> crate::Result<()> {
    let mut permissions = fs::metadata(destination).await?.permissions();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        permissions.set_mode(permissions.mode() | 0o200);
    }
    #[cfg(not(unix))]
    #[allow(
        clippy::permissions_set_readonly_false,
        reason = "Windows only: clears the read-only attribute"
    )]
    permissions.set_readonly(false);
    fs::set_permissions(destination, permissions).await?;
    Ok(())
}
pub(in crate::state::content_store) async fn move_instance_file(
    source: &Path,
    target: &Path,
) -> crate::Result<()> {
    let metadata = fs::symlink_metadata(source).await?;
    if metadata.is_dir() {
        bail!(ErrorKind::ContentStoreError(
            "refusing to move a directory as content".into()
        ));
    }
    let parent = target.parent().ok_or_else(|| {
        ErrorKind::ContentStoreError("content destination has no parent".into())
    })?;
    fs::create_dir_all(parent).await?;
    if symlink_metadata_if_exists(target).await?.is_some() {
        bail!(ErrorKind::ContentStoreError(
            "content destination already exists".into()
        ));
    }
    // On this task: after a cancel another thread would still do it, while the undo runs.
    std::fs::rename(source, target)?;
    if let Some(source_parent) = source.parent() {
        sync_directory(source_parent).await?;
    }
    if source.parent() != Some(parent) {
        sync_directory(parent).await?;
    }
    Ok(())
}

#[cfg(windows)]
pub(crate) fn link_unavailable(error: &std::io::Error) -> bool {
    matches!(
        error.kind(),
        std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::Unsupported
    ) || cfg!(windows) && matches!(error.raw_os_error(), Some(1 | 50 | 1314))
}

/// On this task, like [`move_instance_file`].
pub(crate) async fn remove_instance_file(path: &Path) -> crate::Result<()> {
    let metadata = fs::symlink_metadata(path).await?;
    if metadata.is_dir() {
        bail!(ErrorKind::ContentStoreError(
            "refusing to remove a directory as content".into()
        ));
    }
    #[cfg(windows)]
    if metadata.is_file() && metadata.permissions().readonly() {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::{
            FILE_READ_ATTRIBUTES, FILE_WRITE_ATTRIBUTES,
        };
        let file = std::fs::OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES.0 | FILE_WRITE_ATTRIBUTES.0)
            .open(path)?;
        let original = file.metadata()?.permissions();
        let mut writable = original.clone();
        #[allow(
            clippy::permissions_set_readonly_false,
            reason = "Windows only: clears the read-only attribute"
        )]
        writable.set_readonly(false);
        file.set_permissions(writable)?;
        let removed = std::fs::remove_file(path);
        file.set_permissions(original)?;
        removed?;
    } else {
        std::fs::remove_file(path)?;
    }
    #[cfg(not(windows))]
    std::fs::remove_file(path)?;
    if let Some(parent) = path.parent() {
        sync_directory(parent).await?;
    }
    Ok(())
}

pub(crate) async fn validate_parent_directories(
    root: &Path,
    path: &Path,
) -> Result<(), PathError> {
    let outside = || PathError::Relative(path.display().to_string());
    let parent = path.parent().ok_or_else(outside)?;
    let below = parent.strip_prefix(root).map_err(|_| outside())?;
    let mut current = root.to_path_buf();
    for component in below.components() {
        current.push(component);
        if let Some(metadata) = symlink_metadata_if_exists(&current).await?
            && !metadata.is_dir()
        {
            let name = component.as_os_str().to_string_lossy();
            return Err(PathError::NotAFolder(name.into_owned()));
        }
    }
    Ok(())
}

pub(in crate::state::content_store) async fn inspect_instance_path(
    path: &Path,
) -> crate::Result<InstancePathContent> {
    Ok(match symlink_metadata_if_exists(path).await? {
        None => InstancePathContent::Missing,
        Some(metadata) if metadata.is_file() => {
            InstancePathContent::File(hash_file(path).await?.sha512)
        }
        Some(_) => InstancePathContent::Conflict,
    })
}

pub(in crate::state::content_store) async fn path_exists(
    path: &Path,
) -> crate::Result<bool> {
    Ok(fs::try_exists(path).await?)
}
