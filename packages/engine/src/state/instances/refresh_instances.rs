use crate::Engine;
use ::instances::{EditInstance, LauncherFeatureVersion};

pub(crate) async fn refresh_all_instances(state: &Engine) -> crate::Result<()> {
    let instances = ::instances::load_instance_rows(&state.pool).await?;

    for instance in instances {
        let launcher_feature_version = (instance.launcher_feature_version
            < LauncherFeatureVersion::MOST_RECENT)
            .then_some(LauncherFeatureVersion::MOST_RECENT);

        if launcher_feature_version.is_none() {
            continue;
        }

        state
            .instances
            .apply_edit(
                &instance.id,
                EditInstance {
                    install_stage: None,
                    launcher_feature_version,
                    ..EditInstance::default()
                },
            )
            .await?;
    }

    Ok(())
}
