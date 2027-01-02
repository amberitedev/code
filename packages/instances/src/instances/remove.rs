use super::{InstanceError, Instances};
use crate::RecordError;
use crate::adapters::sqlite::instance_rows;
use crate::io;

impl Instances {
    /// Deletes the instance with its files. The engine's `instance::remove` first ends what works on it.
    pub async fn remove(&self, instance_id: &str) -> Result<(), InstanceError> {
        let instance =
            instance_rows::get_instance_by_id(instance_id, &self.pool)
                .await?
                .ok_or(RecordError::NoInstance)?;
        // A host pass in flight, such as the App's synced options, writes into the folder this deletes.
        let _host_guard = self.host.removing().await;
        self.locks
            .content(instance_id, async {
                self.store
                    .with_files(async {
                        let _store_lease = self.store.lease().await;
                        if self.running.is_running(instance_id) {
                            return Err(InstanceError::Running);
                        }
                        self.store.recover(Some(instance_id)).await?;

                        let row = instance_rows::delete_instance_by_id(
                            &instance.id,
                            &self.pool,
                        );
                        let files = async {
                            self.host.unwatch(&instance).await;
                            let path =
                                self.folders.instances.join(&instance.path);
                            let private = self.folders.private(&instance.id);
                            let run = self.folders.run(&instance.id);
                            // One that stays does no harm.
                            let blocked =
                                self.folders.blocked_file(&instance.id);
                            let _ = io::remove_file(blocked).await;
                            let mut removed = Ok(());
                            for path in [path, private, run] {
                                if path.exists() {
                                    removed = removed
                                        .and(io::remove_dir_all(&path).await);
                                }
                            }
                            removed
                        };
                        // A player's instance can have servers, which its row then refuses to leave.
                        // A server's row stays until its files are gone, so the Core can try again.
                        if instance.kind.is_server() {
                            files.await?;
                            row.await?;
                        } else {
                            row.await?;
                            files.await?;
                        }

                        Ok(())
                    })
                    .await
            })
            .await
    }
}
