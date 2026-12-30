use crate::state::Engine;
use anyhow::Context;
use copal_install::download::Existing;

/// The Java major the instance's Minecraft version runs on.
pub async fn get_recommended_java_version(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<u32> {
    let context =
        crate::state::instances::commands::get_instance_launch_context(
            instance_id,
            &state.pool,
        )
        .await?
        .context(format!(
            "tried to resolve a nonexistent instance {instance_id}"
        ))?;
    let side = context.instance.kind.side();
    let game = state.games.find(&context.applied_content_set, side).await?;
    let info = state.games.info(&game, Existing::Keep).await?;
    Ok(info.java_major())
}
