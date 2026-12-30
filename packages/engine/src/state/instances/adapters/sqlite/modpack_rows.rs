use rsfx::sql_sqlite::SqliteClient;
use serde::{Deserialize, Serialize};
use shared::Side;

/// What a modpack version holds. It is never deleted: once Modrinth drops the version, nothing else
/// knows which files of an instance are the pack's.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub(crate) struct ModpackFiles {
    pub file_hashes: Vec<String>,
    pub project_ids: Vec<String>,
    /// What the pack writes into a client. A server can follow the same version.
    pub client_paths: Vec<String>,
    pub server_paths: Vec<String>,
}

impl ModpackFiles {
    pub fn paths_on(self, side: Side) -> Vec<String> {
        match side {
            Side::Client => self.client_paths,
            Side::Server => self.server_paths,
        }
    }
}

pub(crate) async fn get_modpack_files(
    version_id: &str,
    pool: &SqliteClient,
) -> crate::Result<Option<ModpackFiles>> {
    let files: Option<String> = sqlx::query_scalar(
        "SELECT files FROM modpack_files WHERE version_id = ?",
    )
    .bind(version_id)
    .fetch_optional(pool)
    .await?;
    Ok(files
        .map(|files| serde_json::from_str(&files))
        .transpose()?)
}

pub(crate) async fn save_modpack_files(
    version_id: &str,
    files: &ModpackFiles,
    pool: &SqliteClient,
) -> crate::Result<()> {
    sqlx::query(
        "INSERT INTO modpack_files (version_id, files) VALUES (?, ?)
        ON CONFLICT (version_id) DO UPDATE SET files = excluded.files",
    )
    .bind(version_id)
    .bind(serde_json::to_string(files)?)
    .execute(pool)
    .await?;
    Ok(())
}
