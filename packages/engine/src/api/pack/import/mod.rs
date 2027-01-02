use std::{
    fmt,
    future::Future,
    path::{Path, PathBuf},
};

use crate::ErrorKind;
use ::instances::io::{self, IOError};
use anyhow::{Context, bail};
use serde::{Deserialize, Serialize};

use crate::{
    Engine,
    install::{InstallPhaseDetails, InstallProgressReporter, copied::Source},
};

pub mod atlauncher;
pub mod curseforge;
pub mod gdlauncher;
pub mod mmc;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum ImportLauncherType {
    MultiMC,
    PrismLauncher,
    ATLauncher,
    GDLauncher,
    Curseforge,
    #[serde(other)]
    Unknown,
}
// impl display
impl fmt::Display for ImportLauncherType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ImportLauncherType::MultiMC => write!(f, "MultiMC"),
            ImportLauncherType::PrismLauncher => write!(f, "PrismLauncher"),
            ImportLauncherType::ATLauncher => write!(f, "ATLauncher"),
            ImportLauncherType::GDLauncher => write!(f, "GDLauncher"),
            ImportLauncherType::Curseforge => write!(f, "Curseforge"),
            ImportLauncherType::Unknown => write!(f, "Unknown"),
        }
    }
}

// Return a list of importable instances from a launcher type and base path, by iterating through the folder and checking
pub async fn get_importable_instances(
    launcher_type: ImportLauncherType,
    base_path: PathBuf,
) -> crate::Result<Vec<String>> {
    // Some launchers have a different folder structure for instances
    let instances_subfolder = match launcher_type {
        ImportLauncherType::GDLauncher | ImportLauncherType::ATLauncher => {
            "instances".to_string()
        }
        ImportLauncherType::Curseforge => "Instances".to_string(),
        ImportLauncherType::MultiMC | ImportLauncherType::PrismLauncher => {
            mmc_instances_subfolder(launcher_type, &base_path).await
        }
        ImportLauncherType::Unknown => {
            let types = [
                ImportLauncherType::MultiMC,
                ImportLauncherType::PrismLauncher,
                ImportLauncherType::ATLauncher,
                ImportLauncherType::GDLauncher,
                ImportLauncherType::Curseforge,
            ];
            for lt in types {
                if let Ok(instances) =
                    Box::pin(get_importable_instances(lt, base_path.clone()))
                        .await
                    && !instances.is_empty()
                {
                    return Ok(instances);
                }
            }
            return Ok(Vec::new());
        }
    };

    let instances_folder = base_path.join(&instances_subfolder);
    let mut instances = Vec::new();
    let mut dir = io::read_dir(&instances_folder).await.context(ErrorKind::InputError(format!(
        "invalid {launcher_type} launcher path, could not find '{instances_subfolder}' subfolder"
    )))?;
    while let Some(entry) = dir
        .next_entry()
        .await
        .map_err(|e| IOError::with_path(e, &instances_folder))?
    {
        let path = entry.path();
        if path.is_dir() {
            // Check instance is valid of this launcher type
            if is_valid_importable_instance(path.clone(), launcher_type).await {
                let name = path.file_name();
                if let Some(name) = name {
                    instances.push(name.to_string_lossy().to_string());
                }
            }
        }
    }
    Ok(instances)
}

async fn mmc_instances_subfolder(
    launcher_type: ImportLauncherType,
    base_path: &Path,
) -> String {
    let config = if launcher_type == ImportLauncherType::MultiMC {
        "multimc.cfg"
    } else {
        "prismlauncher.cfg"
    };
    mmc::get_instances_subpath(base_path.join(config))
        .await
        .unwrap_or_else(|| "instances".to_string())
}

pub(crate) fn import_instance_with_reporter<'a>(
    state: &'a crate::Engine,
    instance_id: &'a str,
    launcher_type: ImportLauncherType,
    base_path: PathBuf,
    instance_folder: String,
    reporter: InstallProgressReporter,
) -> impl Future<Output = crate::Result<()>> + Send + 'a {
    Box::pin(import_instance_inner(
        state,
        instance_id,
        launcher_type,
        base_path,
        instance_folder,
        reporter,
    ))
}

async fn import_instance_inner(
    state: &crate::Engine,
    instance_id: &str,
    launcher_type: ImportLauncherType,
    base_path: PathBuf,
    instance_folder: String,
    reporter: InstallProgressReporter,
) -> crate::Result<()> {
    tracing::debug!("Importing instance from {instance_folder}");
    let details = InstallPhaseDetails::Import {
        launcher_type,
        instance_folder: instance_folder.clone(),
    };
    let res = match launcher_type {
        ImportLauncherType::MultiMC | ImportLauncherType::PrismLauncher => {
            let instance_path = base_path
                .join(mmc_instances_subfolder(launcher_type, &base_path).await)
                .join(instance_folder);
            mmc::import_mmc(
                state,
                base_path,     // path to base mmc folder
                instance_path, // path to the instance's folder
                instance_id,
                reporter.clone(),
                details.clone(),
            )
            .await
        }
        ImportLauncherType::ATLauncher => {
            atlauncher::import_atlauncher(
                state,
                base_path,       // path to atlauncher folder
                instance_folder, // instance folder in atlauncher
                instance_id,
                reporter.clone(),
                details.clone(),
            )
            .await
        }
        ImportLauncherType::GDLauncher => {
            gdlauncher::import_gdlauncher(
                state,
                base_path.join("instances").join(instance_folder), // path to gdlauncher folder
                instance_id,
                reporter.clone(),
                details.clone(),
            )
            .await
        }
        ImportLauncherType::Curseforge => {
            curseforge::import_curseforge(
                state,
                base_path.join("Instances").join(instance_folder), // path to curseforge folder
                instance_id,
                reporter.clone(),
                details.clone(),
            )
            .await
        }
        ImportLauncherType::Unknown => {
            let types = [
                ImportLauncherType::MultiMC,
                ImportLauncherType::PrismLauncher,
                ImportLauncherType::ATLauncher,
                ImportLauncherType::GDLauncher,
                ImportLauncherType::Curseforge,
            ];
            let mut matched = false;
            for lt in types {
                if let Ok(instances) =
                    Box::pin(get_importable_instances(lt, base_path.clone()))
                        .await
                    && instances.contains(&instance_folder)
                {
                    matched = true;
                    Box::pin(import_instance_inner(
                        state,
                        instance_id,
                        lt,
                        base_path,
                        instance_folder,
                        reporter.clone(),
                    ))
                    .await?;
                    break;
                }
            }
            if !matched {
                bail!(ErrorKind::InputError(
                    "could not determine launcher type for the given path"
                        .to_string(),
                ));
            }
            return Ok(());
        }
    };

    if let Err(e) = res {
        tracing::warn!("Import failed: {:?}", e);
        return Err(e);
    }

    tracing::debug!("Completed import.");
    Ok(())
}

/// Returns the default path for the given launcher type
/// None if it can't be found or doesn't exist
pub fn get_default_launcher_path(
    r#type: ImportLauncherType,
) -> Option<PathBuf> {
    let path = match r#type {
        ImportLauncherType::MultiMC => {
            return find_multimc_path();
        }
        ImportLauncherType::PrismLauncher => {
            let native = host_data_dir()?.join("PrismLauncher");
            if native.exists() {
                return Some(native);
            }
            Some(
                dirs::home_dir()?
                    .join(".var")
                    .join("app")
                    .join("org.prismlauncher.PrismLauncher")
                    .join("data")
                    .join("PrismLauncher"),
            )
        }
        ImportLauncherType::ATLauncher => {
            Some(host_data_dir()?.join("ATLauncher"))
        }
        ImportLauncherType::GDLauncher => {
            Some(host_data_dir()?.join("gdlauncher_next"))
        }
        ImportLauncherType::Curseforge => {
            let home = dirs::home_dir()?;
            let primary = home.join("curseforge").join("minecraft");
            if primary.exists() {
                return Some(primary);
            }
            Some(dirs::document_dir()?.join("curseforge").join("minecraft"))
        }
        ImportLauncherType::Unknown => None,
    };
    let path = path?;
    if path.exists() { Some(path) } else { None }
}

fn host_data_dir() -> Option<PathBuf> {
    if std::env::var_os("FLATPAK_ID").is_none() {
        return dirs::data_dir();
    }
    std::env::var_os("HOST_XDG_DATA_HOME")
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .or_else(|| Some(dirs::home_dir()?.join(".local").join("share")))
}

/// Searches common locations for a MultiMC installation.
/// MultiMC stores data in its own application directory (not a standard data dir)
fn find_multimc_path() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    // Linux/macOS: ~/.local/share/multimc is the typical location
    if let Some(data_dir) = host_data_dir() {
        candidates.push(data_dir.join("multimc"));
        candidates.push(data_dir.join("MultiMC"));
    }

    // Windows: check common extraction locations
    #[cfg(target_os = "windows")]
    {
        if let Some(home) = dirs::home_dir() {
            candidates.push(home.join("MultiMC"));
            candidates.push(home.join("Desktop").join("MultiMC"));
            candidates.push(home.join("Downloads").join("MultiMC"));
        }
        candidates.push(PathBuf::from("C:\\MultiMC"));
        if let Some(program_files) =
            std::env::var_os("ProgramFiles").map(PathBuf::from)
        {
            candidates.push(program_files.join("MultiMC"));
        }
        if let Some(program_files_x86) =
            std::env::var_os("ProgramFiles(x86)").map(PathBuf::from)
        {
            candidates.push(program_files_x86.join("MultiMC"));
        }
    }

    // macOS: MultiMC is a .app bundle with data inside MultiMC.app/Data/
    #[cfg(target_os = "macos")]
    {
        candidates.push(PathBuf::from("/Applications/MultiMC.app/Data"));
        if let Some(home) = dirs::home_dir() {
            candidates.push(
                home.join("Applications").join("MultiMC.app").join("Data"),
            );
        }
    }

    candidates
        .into_iter()
        .find(|p| p.join("multimc.cfg").exists())
}

/// Checks if this PathBuf is a valid instance for the given launcher type

#[tracing::instrument]
pub async fn is_valid_importable_instance(
    instance_path: PathBuf,
    r#type: ImportLauncherType,
) -> bool {
    match r#type {
        ImportLauncherType::MultiMC | ImportLauncherType::PrismLauncher => {
            mmc::is_valid_mmc(instance_path).await
        }
        ImportLauncherType::ATLauncher => {
            atlauncher::is_valid_atlauncher(instance_path).await
        }
        ImportLauncherType::GDLauncher => {
            gdlauncher::is_valid_gdlauncher(instance_path).await
        }
        ImportLauncherType::Curseforge => {
            curseforge::is_valid_curseforge(instance_path).await
        }
        ImportLauncherType::Unknown => false,
    }
}

/// Caches an image file in the filesystem into the cache directory, and returns the path to the cached file.

#[tracing::instrument(skip(state))]
pub async fn recache_icon(
    state: &crate::Engine,
    icon_path: PathBuf,
) -> crate::Result<Option<PathBuf>> {
    if tokio::fs::try_exists(&icon_path).await.unwrap_or(false) {
        Ok(Some(state.icons.cache_file(&icon_path).await?))
    } else {
        // could not find icon (for instance, prism default icon, etc)
        Ok(None)
    }
}

/// Fills the instance with what is in the other launcher's folder `dotminecraft`, which is only read,
/// and installs its Minecraft. The worlds come last.
pub(crate) async fn finish_import(
    instance_id: &str,
    dotminecraft: PathBuf,
    state: &Engine,
    reporter: InstallProgressReporter,
    details: InstallPhaseDetails,
) -> crate::Result<()> {
    let source = Source::folder(&dotminecraft).await?;
    let files = source.copy_files(state, instance_id, &reporter, &details);
    Box::pin(files).await?;
    state.games.install_for(instance_id, &reporter).await?;
    let worlds = source.copy_worlds(state, instance_id, &reporter, &details);
    Box::pin(worlds).await
}
