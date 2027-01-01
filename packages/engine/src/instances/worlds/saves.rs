//! The worlds in an instance's `saves` folder. Minecraft locks the one it has open.

use std::fs as stdfs;
use std::io::Cursor;
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;

use chrono::{Local, TimeZone, Utc};
use fs4::tokio::AsyncFileExt;
use quartz_nbt::io::{Flavor, NbtIoError, read_nbt, write_nbt};
use quartz_nbt::{NbtCompound, NbtTag};
use regex::{Regex, RegexBuilder};
use rsfx::rpc::Failure;
use tokio::fs::File;
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

use super::WorldsError;
use crate::failure::{cause, defect, fail};
use crate::util::io::{self, IOError};

rsfx::import!({
    DisplayStatus, GameMode, InvalidWorld, InvalidWorldName, SingleplayerWorld, WorldInUse,
    WorldNotFound,
} from "@amberite/contracts/engine");

/// Why a world's `level.dat` was not read.
#[derive(Debug, thiserror::Error)]
pub(super) enum LevelError {
    #[error("it has no level.dat")]
    Missing,
    #[error("its level.dat cannot be read: {0}")]
    Damaged(#[from] NbtIoError),
    #[error("its level.dat has no Data tag")]
    NoData,
    #[error(transparent)]
    Files(#[from] IOError),
}

/// A world a caller named, whose folder is there.
pub(super) struct SavedWorld {
    instance: PathBuf,
    name: String,
    folder: PathBuf,
}

impl SavedWorld {
    pub(super) fn find<E>(
        instance: PathBuf,
        name: &str,
    ) -> Result<Self, Failure<E>>
    where
        E: From<InvalidWorldName> + From<WorldNotFound>,
    {
        let name = name.to_owned();
        let mut components = Path::new(&name).components();
        if !matches!(
            (components.next(), components.next()),
            (Some(Component::Normal(_)), None)
        ) {
            return Err(fail(InvalidWorldName { world: name }));
        }
        let folder = instance.join("saves").join(&name);
        if !folder.is_dir() {
            return Err(fail(WorldNotFound { world: name }));
        }
        Ok(Self {
            instance,
            name,
            folder,
        })
    }

    pub(super) async fn read<E>(self) -> Result<SingleplayerWorld, Failure<E>>
    where
        E: From<WorldNotFound> + From<InvalidWorld>,
    {
        let Self { name, folder, .. } = self;
        read(folder)
            .await
            .map_err(|error| level_failure(name, error))
    }

    pub(super) async fn rename<E>(
        &self,
        new_name: &str,
    ) -> Result<(), Failure<E>>
    where
        E: From<WorldNotFound> + From<WorldInUse> + From<InvalidWorld>,
    {
        let failure = |error| level_failure(self.name.clone(), error);
        let path = self.folder.join("level.dat");
        // Before the lock, which would leave a `session.lock` in a folder that is no world.
        if !path.is_file() {
            return Err(failure(LevelError::Missing));
        }
        let _lock = self.lock().await?;
        let mut root = read_level(&path).await.map_err(failure)?;
        root.get_mut::<_, &mut NbtCompound>("Data")
            .map_err(|_| failure(LevelError::NoData))?
            .insert(
                "LevelName",
                NbtTag::String(new_name.trim_ascii().to_string()),
            );
        write_level(&path, &root).await.map_err(defect)
    }

    /// Does nothing while Minecraft has the world open.
    pub(super) async fn reset_icon(&self) -> Result<(), WorldsError> {
        if let Some(_lock) = try_lock(&self.folder).await? {
            let _ = io::remove_file(self.folder.join("icon.png")).await;
        }
        Ok(())
    }

    pub(super) async fn delete<E: From<WorldInUse>>(
        self,
    ) -> Result<(), Failure<E>> {
        let lock = self.lock().await?;
        remove_locked(&self.folder, lock).await.map_err(defect)
    }

    /// Zips the world into the instance's `backups` folder and returns the zip's size. Once this
    /// returns the zip is on disk, and a backup that failed leaves none.
    pub(super) async fn backup<E: From<WorldInUse>>(
        self,
    ) -> Result<u64, Failure<E>> {
        let lock = self.lock().await?;
        self.zip(lock).await.map_err(defect)
    }

    /// Minecraft's lock on the world, held until the file is dropped.
    async fn lock<E: From<WorldInUse>>(&self) -> Result<File, Failure<E>> {
        let mut lock = try_lock(&self.folder)
            .await
            .map_err(defect)?
            .ok_or_else(|| {
                fail(WorldInUse {
                    world: self.name.clone(),
                })
            })?;
        // As Minecraft writes it. Only once locked: where another program's lock is mandatory, as
        // on Windows, the write would fail as an I/O error, not as a lock held.
        async {
            lock.write_all("☃".as_bytes()).await?;
            crate::util::io::finish(&mut lock).await
        }
        .await
        .map_err(defect)?;
        Ok(lock)
    }

    async fn zip(self, lock: File) -> Result<u64, WorldsError> {
        let Self {
            instance,
            name: world,
            folder: world_dir,
        } = self;
        let backups_dir = instance.join("backups");
        let cancel = CancellationToken::new();
        let _cancel_guard = cancel.clone().drop_guard();

        tokio::task::spawn_blocking(move || -> Result<u64, WorldsError> {
            let _lock = lock;
            stdfs::create_dir_all(&backups_dir)?;
            let name_base = {
                let now = Local::now();
                let formatted_time = now.format("%Y-%m-%d_%H-%M-%S");
                format!("{formatted_time}_{world}")
            };
            let output_path = backups_dir.join(find_available_name(
                &backups_dir,
                &name_base,
                ".zip",
            ));
            let mut temporary = tempfile::NamedTempFile::new_in(&backups_dir)?;
            let mut writer = zip::ZipWriter::new(temporary.as_file_mut());
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated)
                .large_file(true);
            let mut directories = vec![world_dir.clone()];
            let mut buffer = vec![0; 256 * 1024];

            while let Some(directory) = directories.pop() {
                for entry in stdfs::read_dir(&directory)? {
                    if cancel.is_cancelled() {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::Interrupted,
                            "world backup cancelled",
                        )
                        .into());
                    }
                    let entry = entry?;
                    let file_type = entry.file_type()?;
                    if file_type.is_dir() {
                        directories.push(entry.path());
                        continue;
                    }
                    if !file_type.is_file()
                        || entry.file_name() == "session.lock"
                    {
                        continue;
                    }
                    let path = entry.path();
                    let zip_filename = format!(
                        "{world}/{}",
                        path.strip_prefix(&world_dir)
                            .map_err(std::io::Error::other)?
                            .display()
                            .to_string()
                            .replace('\\', "/")
                    );
                    writer.start_file(zip_filename, options)?;
                    let mut source = stdfs::File::open(&path)?;
                    loop {
                        if cancel.is_cancelled() {
                            return Err(std::io::Error::new(
                                std::io::ErrorKind::Interrupted,
                                "world backup cancelled",
                            )
                            .into());
                        }
                        let count =
                            std::io::Read::read(&mut source, &mut buffer)?;
                        if count == 0 {
                            break;
                        }
                        std::io::Write::write_all(
                            &mut writer,
                            &buffer[..count],
                        )?;
                    }
                }
            }

            writer.finish()?;
            temporary.as_file().sync_all()?;
            let size = temporary.as_file().metadata()?.len();
            if cancel.is_cancelled() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::Interrupted,
                    "world backup cancelled",
                )
                .into());
            }
            #[expect(clippy::disallowed_methods, reason = "synced just above")]
            temporary
                .persist_noclobber(&output_path)
                .map_err(|error| error.error)?;
            // The instance's folder too: `backups` may be new.
            if let Err(error) = io::sync_dir(&backups_dir)
                .and_then(|()| io::sync_dir(&instance))
            {
                let _ = stdfs::remove_file(&output_path);
                return Err(error.into());
            }
            Ok(size)
        })
        .await
        .map_err(std::io::Error::from)?
    }
}

fn level_failure<E>(world: String, error: LevelError) -> Failure<E>
where
    E: From<WorldNotFound> + From<InvalidWorld>,
{
    match error {
        LevelError::Missing => fail(WorldNotFound { world }),
        LevelError::Damaged(_) | LevelError::NoData => fail(InvalidWorld {
            world,
            cause: cause(&error),
        }),
        LevelError::Files(error) => defect(error),
    }
}

/// Reads the world in `folder`, open in Minecraft or not.
pub(super) async fn read(
    folder: PathBuf,
) -> Result<SingleplayerWorld, LevelError> {
    let lock = try_lock(&folder).await.map_err(IOError::from)?;
    let root = read_level(&folder.join("level.dat")).await?;
    let data = root
        .get::<_, &NbtCompound>("Data")
        .map_err(|_| LevelError::NoData)?;

    let last_played = data.get::<_, i64>("LastPlayed").unwrap_or(0);
    let icon = folder.join("icon.png");
    let icon = tokio::fs::try_exists(&icon)
        .await
        .unwrap_or(false)
        .then(|| icon.to_string_lossy().into_owned());

    Ok(SingleplayerWorld {
        name: data
            .get::<_, &str>("LevelName")
            .unwrap_or_default()
            .to_string(),
        path: folder
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        last_played: Utc
            .timestamp_millis_opt(last_played)
            .single()
            .map(Into::into),
        icon,
        display_status: DisplayStatus::Normal,
        game_mode: match data.get::<_, i32>("GameType").unwrap_or(0) {
            1 => GameMode::Creative,
            2 => GameMode::Adventure,
            3 => GameMode::Spectator,
            _ => GameMode::Survival,
        },
        hardcore: read_hardcore(data),
        locked: lock.is_none(),
    })
}

async fn read_level(path: &Path) -> Result<NbtCompound, LevelError> {
    if !path.is_file() {
        return Err(LevelError::Missing);
    }
    let bytes = io::read(path).await?;
    let (root, _) = read_nbt(&mut Cursor::new(bytes), Flavor::GzCompressed)?;
    Ok(root)
}

async fn write_level(
    path: &Path,
    root: &NbtCompound,
) -> Result<(), WorldsError> {
    let mut bytes = Vec::new();
    write_nbt(&mut bytes, None, root, Flavor::GzCompressed)?;
    io::write(path, bytes).await?;
    Ok(())
}

fn read_hardcore(data: &NbtCompound) -> bool {
    data.get::<_, &NbtCompound>("difficulty_settings")
        .and_then(|settings| settings.get::<_, i8>("hardcore"))
        .or_else(|_| data.get::<_, i8>("hardcore"))
        .unwrap_or(0)
        != 0
}

/// `None` while Minecraft has the world open.
async fn try_lock(folder: &Path) -> std::io::Result<Option<File>> {
    let file = File::options()
        .create(true)
        .write(true)
        .truncate(false)
        .open(folder.join("session.lock"))
        .await?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(fs4::TryLockError::WouldBlock) => Ok(None),
        Err(fs4::TryLockError::Error(error)) => Err(error),
    }
}

/// Removes everything else first, so the world stays locked until it is gone.
async fn remove_locked(folder: &Path, lock: File) -> Result<(), WorldsError> {
    let lock_path = folder.join("session.lock");
    let mut dir = io::read_dir(folder).await?;
    while let Some(entry) = dir.next_entry().await? {
        let path = entry.path();
        if entry.file_type().await?.is_dir() {
            io::remove_dir_all(path).await?;
            continue;
        }
        if path != lock_path {
            io::remove_file(path).await?;
        }
    }

    drop(lock);
    io::remove_file(lock_path).await?;
    io::remove_dir(folder).await?;
    Ok(())
}

fn find_available_name(dir: &Path, file_name: &str, extension: &str) -> String {
    static RESERVED_WINDOWS_FILENAMES: LazyLock<Regex> = LazyLock::new(|| {
        RegexBuilder::new(r#"^.*\.|(?:COM|CLOCK\$|CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$"#)
            .case_insensitive(true)
            .build()
            .unwrap()
    });
    static COPY_COUNTER_PATTERN: LazyLock<Regex> = LazyLock::new(|| {
        RegexBuilder::new(r#"^(?<name>.*) \((?<count>\d*)\)$"#)
            .case_insensitive(true)
            .unicode(true)
            .build()
            .unwrap()
    });

    let mut file_name = file_name.replace(
        [
            '/', '\n', '\r', '\t', '\0', '\x0c', '`', '?', '*', '\\', '<', '>',
            '|', '"', ':', '.', '/', '"',
        ],
        "_",
    );
    if RESERVED_WINDOWS_FILENAMES.is_match(&file_name) {
        file_name.insert(0, '_');
        file_name.push('_');
    }

    let mut count = 0;
    if let Some(find) = COPY_COUNTER_PATTERN.captures(&file_name) {
        count = find
            .name("count")
            .unwrap()
            .as_str()
            .parse::<i32>()
            .unwrap_or(0);
        let end = find.name("name").unwrap().end();
        drop(find);
        file_name.truncate(end);
    }

    if file_name.len() > 255 - extension.len() {
        file_name.truncate(255 - extension.len());
    }

    let mut current_attempt = file_name.clone();
    loop {
        if count != 0 {
            let with_count = format!(" ({count})");
            if file_name.len() > 255 - with_count.len() {
                current_attempt.truncate(255 - with_count.len());
            }
            current_attempt.push_str(&with_count);
        }

        current_attempt.push_str(extension);

        let result = dir.join(&current_attempt);
        if !result.exists() {
            return current_attempt;
        }

        count += 1;
        current_attempt.replace_range(..current_attempt.len(), &file_name);
    }
}

#[cfg(test)]
mod tests {
    use super::SavedWorld;
    use crate::engine_rpcs::BackupWorldError;
    use rsfx::rpc::Failure;
    use std::fs;
    use std::io::Read;
    use std::path::Path;

    async fn backup(instance: &Path) -> Result<u64, Failure<BackupWorldError>> {
        SavedWorld::find(instance.to_owned(), "World")?
            .backup()
            .await
    }

    #[tokio::test]
    async fn backup_world_preserves_files_and_leaves_only_completed_zip() {
        let instance = tempfile::tempdir().unwrap();
        let world = instance.path().join("saves/World");
        fs::create_dir_all(world.join("region/nested")).unwrap();
        let level_data = b"world level data\0\xff";
        let region_data: Vec<u8> =
            (0..600_000).map(|index| (index % 251) as u8).collect();
        fs::write(world.join("level.dat"), level_data).unwrap();
        fs::write(world.join("region/nested/r.0.0.mca"), &region_data).unwrap();
        fs::write(world.join("session.lock"), b"excluded root lock").unwrap();
        fs::write(world.join("region/session.lock"), b"excluded nested lock")
            .unwrap();

        let size = backup(instance.path()).await.unwrap();

        let backups: Vec<_> = fs::read_dir(instance.path().join("backups"))
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .collect();
        assert_eq!(backups.len(), 1, "unexpected partial backup artifacts");
        assert_eq!(backups[0].extension().unwrap(), "zip");
        assert_eq!(fs::metadata(&backups[0]).unwrap().len(), size);
        let mut archive =
            zip::ZipArchive::new(fs::File::open(&backups[0]).unwrap()).unwrap();
        assert_eq!(archive.len(), 2);
        let mut names: Vec<_> = archive
            .file_names()
            .map(|name| name.unwrap().into_owned())
            .collect();
        names.sort();
        assert_eq!(names, ["World/level.dat", "World/region/nested/r.0.0.mca"]);
        for (name, expected) in [
            ("World/level.dat", level_data.as_slice()),
            ("World/region/nested/r.0.0.mca", region_data.as_slice()),
        ] {
            let mut entry = archive.by_name(name).unwrap();
            assert_eq!(entry.compression(), zip::CompressionMethod::Deflated);
            let mut actual = Vec::new();
            entry.read_to_end(&mut actual).unwrap();
            assert_eq!(actual, expected);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_backup_that_may_not_be_on_disk_fails_and_leaves_no_zip() {
        use std::os::unix::fs::PermissionsExt;

        if nix::unistd::geteuid().is_root() {
            return;
        }
        let instance = tempfile::tempdir().unwrap();
        let world = instance.path().join("saves/World");
        fs::create_dir_all(&world).unwrap();
        fs::write(world.join("level.dat"), b"level").unwrap();
        let backups = instance.path().join("backups");
        fs::create_dir(&backups).unwrap();
        // Files can be made in it, but it cannot be opened to sync it.
        fs::set_permissions(&backups, fs::Permissions::from_mode(0o300))
            .unwrap();

        let result = backup(instance.path()).await;

        fs::set_permissions(&backups, fs::Permissions::from_mode(0o700))
            .unwrap();
        assert!(result.is_err());
        assert_eq!(fs::read_dir(&backups).unwrap().count(), 0);
    }
}
