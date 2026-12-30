use crate::Engine;
use crate::state::LauncherFeatureVersion;

use crate::instances::EditInstance;

pub(crate) async fn refresh_all_instances(state: &Engine) -> crate::Result<()> {
    let instances = crate::state::instances::adapters::sqlite::instance_rows::list_instances(
		&state.pool,
	)
	.await?;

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
