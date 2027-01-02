use std::io::ErrorKind;

use super::{InstanceError, Instances};
use crate::adapters::sqlite::instance_rows;
use crate::links::Links;
use crate::paths::validate_instance_path;
use crate::{Instance, io};

impl Instances {
    /// Deletes the instance with its files. The engine's `instance::remove` first ends what works on it.
    /// When a file cannot go, or the program ends halfway, the instance stays in the list, so that
    /// deleting it again finishes it. One that is gone already is fine.
    pub async fn remove(&self, instance_id: &str) -> Result<(), InstanceError> {
        // A host pass in flight, such as the App's synced options, writes into the folder this deletes.
        let _host_guard = self.host.removing().await;
        self.locks
            .content(instance_id, async {
                self.store
                    .with_files(async {
                        let _store_lease = self.store.lease().await;
                        // Not before the wait: another delete can finish in it, and a new instance
                        // can then have the same folder.
                        let Some(instance) = instance_rows::get_instance_by_id(
                            instance_id,
                            &self.pool,
                        )
                        .await?
                        else {
                            return Ok(());
                        };
                        validate_instance_path(&instance.path)?;
                        if self.running.is_running(instance_id) {
                            return Err(InstanceError::Running);
                        }
                        self.store.recover(Some(instance_id)).await?;

                        // The row would refuse to leave, but only after the files are gone.
                        Links::new(self.pool.clone())
                            .ensure_no_servers(instance_id)
                            .await?;

                        self.host.unwatch(&instance).await;
                        if let Err(error) = self.remove_files(&instance).await {
                            self.host.watch(&instance).await;
                            return Err(InstanceError::FilesLeft(error));
                        }
                        instance_rows::delete_instance_by_id(
                            &instance.id,
                            &self.pool,
                        )
                        .await?;
                        Ok(())
                    })
                    .await
            })
            .await
    }

    /// Deletes what it can of the instance's folders, and fails when something of them is left.
    async fn remove_files(
        &self,
        instance: &Instance,
    ) -> Result<(), io::IOError> {
        let mut removed = Ok(());
        for folder in [
            self.folders.instances.join(&instance.path),
            self.folders.private(&instance.id),
            self.folders.run(&instance.id),
        ] {
            match io::remove_dir_all(&folder).await {
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                result => removed = removed.and(result),
            }
        }
        removed
    }
}
