use crate::content_store::adapters::filesystem;
use crate::content_store::adapters::sqlite as catalog;
use crate::content_store::{ContentStore, StoreError};

impl ContentStore {
    pub async fn recover_abandoned(
        &self,
        install_backups: &std::path::Path,
    ) -> Result<(), StoreError> {
        for owner in catalog::retained_owners(&self.pool, "rollback").await? {
            if uuid::Uuid::parse_str(&owner).is_ok()
                && !filesystem::path_exists(&install_backups.join(&owner))
                    .await?
            {
                self.release("rollback", &owner).await?;
            }
        }
        Ok(())
    }
}
