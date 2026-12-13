//! Every instance's screenshots as one live list.

use engine::{Event, InstancePayload, InstancePayloadType};
use futures::Stream;
use rsfx::MapChange;

use super::{InstanceScreenshot, list_all_screenshots};
use crate::state::Desktop;

rsfx::import!({ Screenshot } from "@amberite/contracts/desktop");

/// Every screenshot, live, shared by all readers and read again when one may have changed.
pub async fn watch_screenshots(
    desktop: &Desktop,
) -> engine::Result<
    impl Stream<Item = MapChange<Screenshot, String>> + Send + use<>,
> {
    let changed = desktop.events.signals(|event| {
        matches!(
            event,
            Event::Instance(InstancePayload {
                event: InstancePayloadType::ScreenshotsUpdated
                    | InstancePayloadType::Created
                    | InstancePayloadType::Edited
                    | InstancePayloadType::Removed,
                ..
            })
        )
    });
    let read = {
        let desktop = desktop.clone();
        move || {
            let desktop = desktop.clone();
            async move {
                let all = list_all_screenshots(&desktop).await?;
                Ok(Some(all.into_iter().map(screenshot).collect()))
            }
        }
    };
    desktop
        .live_screenshots()
        .watch("", |row: &Screenshot| row.id.clone(), read, changed)
        .await
}

fn screenshot(screenshot: InstanceScreenshot) -> Screenshot {
    Screenshot {
        id: screenshot.id,
        instance_id: screenshot.instance_id,
        instance_name: screenshot.instance_name,
        file_name: screenshot.file_name,
        created_at: screenshot.created_at.into(),
        modified_at: screenshot.modified_at,
        group_id: screenshot.group_id,
        path: screenshot.path.to_string_lossy().into_owned(),
    }
}

#[cfg(test)]
mod tests {
    use futures::StreamExt;

    use super::*;
    use crate::hooks::tests::{create, offline_engine};

    #[tokio::test(flavor = "multi_thread")]
    async fn turning_screenshot_syncing_off_signals_the_list() {
        let dir = tempfile::tempdir().unwrap();
        let desktop = offline_engine(dir.path()).await;
        let id = create(&desktop).await.instance.id;
        let mut events = desktop.events.subscribe();
        crate::synced_options::set_global_synced_option(
            &desktop,
            engine::data::InstanceSyncedOption::Screenshots,
            false,
            None,
        )
        .await
        .unwrap();
        let signalled = async {
            loop {
                if let Event::Instance(InstancePayload {
                    instance_id,
                    event: InstancePayloadType::ScreenshotsUpdated,
                }) = events.recv().await.unwrap()
                    && instance_id == id
                {
                    break;
                }
            }
        };
        tokio::time::timeout(std::time::Duration::from_secs(10), signalled)
            .await
            .expect("the switch signals the screenshots list");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_new_screenshot_joins_the_list_once_signalled() {
        let dir = tempfile::tempdir().unwrap();
        let desktop = offline_engine(dir.path()).await;
        let id = create(&desktop).await.instance.id;
        let folder = engine::instance::get_full_path(&desktop, &id)
            .await
            .unwrap()
            .join("screenshots");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("a.png"), b"png").unwrap();

        let mut screenshots =
            Box::pin(watch_screenshots(&desktop).await.unwrap());
        let Some(MapChange::Snapshot { rows }) = screenshots.next().await
        else {
            panic!("the list opens with every row");
        };
        let names: Vec<_> =
            rows.iter().map(|row| row.file_name.as_str()).collect();
        assert_eq!(names, ["a.png"]);

        std::fs::write(folder.join("b.png"), b"png").unwrap();
        engine::emit_instance(
            &desktop.events,
            &id,
            InstancePayloadType::ScreenshotsUpdated,
        )
        .await
        .unwrap();
        let Some(MapChange::Upsert { row }) = screenshots.next().await else {
            panic!("the new screenshot arrives as a row");
        };
        assert_eq!(row.file_name, "b.png");
        assert_eq!(row.instance_id, id);
    }
}
