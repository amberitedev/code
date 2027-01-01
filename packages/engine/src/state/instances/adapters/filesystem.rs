use crate::instances::content::{ContentError, FileStamp};
use crate::state::ProjectType;
use crate::util::io::{self, IOError};
use ::instances::addon_files::is_scannable_project_file;
use std::path::Path;

#[derive(Clone, Debug)]
pub struct ScannedContentFile {
    pub relative_path: String,
    pub file_name: String,
    pub enabled: bool,
    pub size: u64,
    pub stamp: FileStamp,
    pub is_symlink: bool,
    pub has_linked_parent: bool,
}

pub fn scan_content_files(
    instances_dir: &Path,
    instance_path: &str,
) -> Result<Vec<ScannedContentFile>, ContentError> {
    crate::state::content_store::validate_instance_path(instance_path)?;
    let instance_full_path = instances_dir.join(instance_path);
    let instance_dir = io::canonicalize(instance_full_path)?;
    let linked_instance =
        instance_dir != io::canonicalize(instances_dir)?.join(instance_path);
    let mut files = Vec::new();

    for project_type in ProjectType::iterator() {
        let folder = project_type.get_folder();
        let folder_path = instance_dir.join(folder);
        let has_linked_parent = linked_instance
            || std::fs::symlink_metadata(&folder_path)
                .is_ok_and(|metadata| metadata.file_type().is_symlink());

        if !folder_path.exists() {
            continue;
        }

        for entry in std::fs::read_dir(&folder_path)
            .map_err(|err| IOError::with_path(err, &folder_path))?
        {
            let path = entry.map_err(IOError::from)?.path();
            if !path.is_file() {
                continue;
            }

            let Some(file_name) =
                path.file_name().and_then(|value| value.to_str())
            else {
                continue;
            };

            if !is_scannable_project_file(project_type, file_name) {
                continue;
            }

            let metadata = path.metadata().map_err(IOError::from)?;
            let size = metadata.len();
            let relative_path = format!("{folder}/{file_name}");
            let stamp = FileStamp::new(
                format!("{instance_path}/{relative_path}"),
                &metadata,
            )
            .map_err(IOError::from)?;

            files.push(ScannedContentFile {
                has_linked_parent,
                relative_path,
                file_name: file_name.to_string(),
                enabled: !file_name.ends_with(".disabled"),
                size,
                stamp,
                is_symlink: path
                    .symlink_metadata()
                    .map_err(IOError::from)?
                    .file_type()
                    .is_symlink(),
            });
        }
    }

    Ok(files)
}
