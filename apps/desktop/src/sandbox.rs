//! Asks once whether sandboxed games may connect to other programs on this computer.

use engine::Engine;
use rsfx::persistence::KeyValueStore;
use tokio::sync::Mutex;

const ASKED: &str = "sandbox-asked-for-this-computer";

/// Two games started together ask once. The second starts without waiting for the answer.
static ASKING: Mutex<()> = Mutex::const_new(());

/// Windows needs an administrator for it, so the first sandboxed game asks. After a no, games start
/// without it, and only the settings ask again.
pub async fn ask_for_this_computer(engine: &Engine) {
    let result = async {
        if !engine::settings::this_computer_needs_allowing(engine)? {
            return Ok(());
        }
        let store = store(engine).await?;
        let refused =
            ask_once(&store, || engine::settings::allow_this_computer(engine))
                .await?;
        if let Some(refused) = refused {
            tracing::warn!(
                "Sandboxed games can't reach this computer: {refused:#}"
            );
            engine::emit_warning(
                &engine.feeds,
                "Minecraft can't connect to other programs on this PC, such as OBS, because Windows did not allow it. You can still allow it in the settings, under Sandboxing.",
            )
            .await?;
        }
        engine::Result::Ok(())
    };
    if let Err(error) = result.await {
        tracing::warn!("Failed to ask for this computer: {error:#}");
    }
}

/// Asks from the settings, whatever the answer was before. A no counts for the games too.
pub async fn allow_this_computer(engine: &Engine) -> engine::Result<()> {
    store(engine).await?.set(ASKED, "true").await?;
    engine::settings::allow_this_computer(engine).await
}

async fn store(engine: &Engine) -> engine::Result<KeyValueStore> {
    Ok(KeyValueStore::sql(engine.pool().clone(), None).await?)
}

/// Asks unless it did before, and returns why the answer was no.
async fn ask_once<F>(
    store: &KeyValueStore,
    ask: impl FnOnce() -> F,
) -> engine::Result<Option<engine::Error>>
where
    F: Future<Output = engine::Result<()>>,
{
    {
        let _asking = ASKING.lock().await;
        if store.has(ASKED).await? {
            return Ok(None);
        }
        // First, so a prompt that ends the App is not shown at each start.
        store.set(ASKED, "true").await?;
    }
    Ok(ask().await.err())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_no_is_told_once_and_not_asked_again() {
        let store = KeyValueStore::memory();
        let no =
            async || Err(engine::ErrorKind::LauncherError("no".into()).into());
        assert!(ask_once(&store, no).await.unwrap().is_some());

        let again = async || panic!("asked again");
        assert!(ask_once(&store, again).await.unwrap().is_none());
    }
}
