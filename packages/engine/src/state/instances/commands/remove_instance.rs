use crate::ErrorKind;
use crate::state::Engine;
use crate::state::instances::adapters::sqlite::instance_rows;
use crate::util::io;
use anyhow::bail;

pub(crate) async fn remove_instance(
    instance_id: &str,
    state: &Engine,
) -> crate::Result<()> {
    let instance = instance_rows::get_instance_by_id(instance_id, &state.pool)
        .await?
        .ok_or(crate::ErrorKind::InputError("unknown instance".to_string()))?;
    // A host pass in flight, such as the App's synced options, writes into the folder this deletes.
    let _host_guard = state.hooks().removing(state).await;
    state
        .instance_locks
        .content(instance_id, async {
            state
                .content_store
                .with_files(async {
                    let _store_lease = state.content_store.lease().await;
                    if crate::state::instance_has_running_process(
                        instance_id,
                        state,
                    )
                    .await?
                    {
                        bail!(ErrorKind::InputError(
                            "stop this instance before removing it".to_string(),
                        ));
                    }
                    state.content_store.recover(Some(instance_id)).await?;

                    let row = instance_rows::delete_instance_by_id(
                        &instance.id,
                        &state.pool,
                    );
                    let files = async {
                        super::super::watcher::unwatch_instance_folder(
                            &instance,
                            &state.file_watcher,
                            &state.directories,
                        )
                        .await;
                        let path = state
                            .directories
                            .instances_dir()
                            .join(&instance.path);
                        let private = state
                            .directories
                            .instance_private_dir(&instance.id);
                        let mut removed = Ok(());
                        for path in [path, private] {
                            if path.exists() {
                                removed = removed
                                    .and(io::remove_dir_all(&path).await);
                            }
                        }
                        Ok::<_, crate::Error>(removed?)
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::access::BoxFuture;
    use crate::state::tests::{
        add_instance, add_server, config, engine, link_dir,
    };
    use crate::state::{EngineConfig, InstanceHooks};
    use std::sync::Arc;
    use tokio::sync::Notify;

    /// Says when a removal enters `removing`, and holds it there until released.
    #[derive(Default)]
    struct Gate {
        entered: Notify,
        released: Notify,
    }

    impl InstanceHooks for Gate {
        fn removing<'a>(
            &'a self,
            _engine: &'a Engine,
        ) -> BoxFuture<'a, Box<dyn Send + 'a>> {
            Box::pin(async {
                self.entered.notify_one();
                self.released.notified().await;
                Box::new(()) as Box<dyn Send>
            })
        }
    }

    #[tokio::test]
    async fn the_folders_stay_until_the_removing_hook_lets_go() {
        let dir = tempfile::tempdir().unwrap();
        let gate = Arc::new(Gate::default());
        let engine = Engine::new(EngineConfig {
            hooks: Some(gate.clone()),
            ..config(dir.path().to_path_buf()).await
        })
        .await
        .unwrap();
        add_instance(&engine, "local:a", "A").await;
        let folder = engine.directories.instances_dir().join("A");
        std::fs::create_dir_all(&folder).unwrap();
        let private = engine.directories.instance_private_dir("local:a");
        std::fs::create_dir_all(&private).unwrap();
        // The sandbox links folders of the person into a game's home, such as Documents.
        let outside = tempfile::tempdir().unwrap();
        let document = outside.path().join("file.txt");
        std::fs::write(&document, "mine").unwrap();
        link_dir(outside.path(), &private.join("Documents"));

        let removal = tokio::spawn({
            let engine = Arc::clone(&engine);
            async move { remove_instance("local:a", &engine).await }
        });
        gate.entered.notified().await;
        assert!(folder.exists());
        gate.released.notify_one();
        removal.await.unwrap().unwrap();
        assert!(!folder.exists());
        assert!(!private.exists());
        assert_eq!(std::fs::read_to_string(document).unwrap(), "mine");
    }

    #[tokio::test]
    async fn a_server_is_listed_until_its_files_are_gone() {
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path().to_path_buf()).await;
        add_server(&engine, "a", "A", 25565).await;
        let folder = engine.directories.instances_dir().join("A");
        // A file in the folder's place cannot be removed as one.
        std::fs::write(&folder, "").unwrap();
        let listed = async || {
            instance_rows::get_instance_by_id("a", &engine.pool)
                .await
                .unwrap()
                .is_some()
        };

        remove_instance("a", &engine).await.unwrap_err();
        assert!(listed().await);

        std::fs::remove_file(&folder).unwrap();
        remove_instance("a", &engine).await.unwrap();
        assert!(!listed().await);
    }
}
