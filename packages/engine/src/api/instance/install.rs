use crate::launcher::profile::ResolvedVersion;
use crate::state::{Engine, InstanceLaunchContext, JavaVersion};
use anyhow::Context;

async fn resolve_launch_version_info(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<(InstanceLaunchContext, ResolvedVersion)> {
    let context =
        crate::state::instances::commands::get_instance_launch_context(
            instance_id,
            &state.pool,
        )
        .await?
        .context(format!(
            "tried to resolve a nonexistent instance {instance_id}"
        ))?;
    let (minecraft, version_index) =
        crate::launcher::resolve_minecraft_manifest(
            &context.applied_content_set.game_version,
            state,
        )
        .await?;
    let version = &minecraft.versions[version_index];
    let loader_version = crate::launcher::get_loader_version_from_profile(
        state,
        &context.applied_content_set.game_version,
        context.applied_content_set.loader,
        context.applied_content_set.loader_version.as_deref(),
        context.instance.kind.side(),
    )
    .await?;
    let version_info = crate::launcher::download::download_version_info(
        state,
        context.instance.kind.side(),
        version,
        loader_version.as_ref(),
        None,
        None,
    )
    .await?;

    Ok((context, version_info))
}

pub async fn get_optimal_jre_key(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<Option<JavaVersion>> {
    let (context, version_info) =
        resolve_launch_version_info(state, instance_id).await?;

    crate::launcher::get_java_version_from_launch_context(
        &context,
        &version_info,
        &state.pool,
    )
    .await
}

pub async fn get_recommended_java_version(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<u32> {
    let (_, version_info) =
        resolve_launch_version_info(state, instance_id).await?;

    Ok(crate::launcher::get_recommended_java_major_version(
        &version_info,
    ))
}
