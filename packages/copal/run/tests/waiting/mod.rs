//! Minecraft is another program and announces nothing, so tests of it can only look again.

use std::time::Duration;

use rsfx::clock;

/// Looks until it is `done`, and tells whether that was within `limit`.
pub async fn until(
    limit: Duration,
    mut done: impl AsyncFnMut() -> bool,
) -> bool {
    let waiting = async {
        while !done().await {
            clock::sleep(Duration::from_millis(100)).await;
        }
    };
    clock::timeout(limit, waiting).await.is_ok()
}
