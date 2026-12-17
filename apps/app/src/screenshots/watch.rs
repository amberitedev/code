//! Every instance's screenshots as one list.

use futures::Stream;

use super::{InstanceScreenshot, list_all_screenshots};
use crate::state::Desktop;

rsfx::import!({ Screenshot } from "@amberite/contracts/desktop");

/// Every screenshot, now and again after each change to them or to an instance. An error ends
/// the stream.
pub fn watch_screenshots(
    desktop: &Desktop,
) -> impl Stream<Item = engine::Result<Vec<Screenshot>>> + Send + use<> {
    let reader = desktop.clone();
    desktop
        .pool()
        .reactive([engine::keys::SCREENSHOTS], move || {
            let desktop = reader.clone();
            async move {
                let all = list_all_screenshots(&desktop).await?;
                Ok(all.into_iter().map(screenshot).collect())
            }
        })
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
    use std::time::Duration;

    use engine::InstancePayloadType;
    use futures::StreamExt;

    use super::*;
    use crate::hooks::tests::{create, offline_engine};

    #[tokio::test(flavor = "multi_thread")]
    async fn turning_screenshot_syncing_off_reads_the_list_again() {
        let dir = tempfile::tempdir().unwrap();
        let desktop = offline_engine(dir.path()).await;
        create(&desktop).await;
        let mut screenshots = Box::pin(watch_screenshots(&desktop));
        screenshots.next().await.unwrap().unwrap();
        crate::synced_options::set_global_synced_option(
            &desktop,
            engine::data::InstanceSyncedOption::Screenshots,
            false,
            None,
        )
        .await
        .unwrap();
        let again =
            tokio::time::timeout(Duration::from_secs(10), screenshots.next())
                .await
                .expect("the switch reads the screenshots list again");
        assert!(matches!(again, Some(Ok(_))), "{again:?}");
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

        let mut screenshots = Box::pin(watch_screenshots(&desktop));
        let rows = screenshots.next().await.unwrap().unwrap();
        let names: Vec<_> =
            rows.iter().map(|row| row.file_name.as_str()).collect();
        assert_eq!(names, ["a.png"]);

        std::fs::write(folder.join("b.png"), b"png").unwrap();
        engine::emit_instance(
            &desktop,
            &id,
            InstancePayloadType::ScreenshotsUpdated,
        )
        .await
        .unwrap();
        let joined = async {
            loop {
                let rows = screenshots.next().await.unwrap().unwrap();
                if let Some(row) =
                    rows.iter().find(|row| row.file_name == "b.png")
                {
                    return row.clone();
                }
            }
        };
        let row = tokio::time::timeout(Duration::from_secs(10), joined)
            .await
            .expect("the new screenshot joins the list");
        assert_eq!(row.instance_id, id);
    }
}
