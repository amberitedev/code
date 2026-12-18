//! What an engine streams beside its lists: its loading bars, as a `SubscriptionRef` of the bars
//! now, and warnings, game log lines and changed paths, each a `PubSub` of messages. The host
//! makes the feeds before the engine starts; a `PubSub` reader sees only what is published after
//! it subscribes, so one that must see the engine's startup subscribes before it starts.
use futures::prelude::*;
use rsfx::{PubSub, SubscriptionRef};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

/// Game log lines a slow reader may fall behind by before it loses the oldest.
const LOG_CAPACITY: usize = 4096;

const WARNING_CAPACITY: usize = 64;

#[derive(Clone)]
pub struct Feeds {
    loading: Arc<Mutex<BTreeMap<Uuid, LoadingBar>>>,
    loading_bars: SubscriptionRef<Vec<LoadingBar>>,
    warnings: PubSub<String>,
    logs: PubSub<LogPayload>,
    paths: PubSub<ChangedPaths>,
}

impl Feeds {
    pub fn new() -> Self {
        Self {
            loading: Arc::default(),
            loading_bars: SubscriptionRef::new(Vec::new()),
            warnings: PubSub::sliding(WARNING_CAPACITY),
            logs: PubSub::sliding(LOG_CAPACITY),
            // Each message is a file the host must catch up with, so none is dropped.
            paths: PubSub::unbounded(),
        }
    }

    /// The loading bars now, then after each change worth showing.
    pub fn loading_bars(&self) -> &SubscriptionRef<Vec<LoadingBar>> {
        &self.loading_bars
    }

    /// Each warning raised for a person to see.
    pub fn warnings(&self) -> &PubSub<String> {
        &self.warnings
    }

    /// Each line a game logs. A reader that opens late reads the game's buffer first.
    pub fn logs(&self) -> &PubSub<LogPayload> {
        &self.logs
    }

    /// Files in an instance that changed, as paths relative to its folder: content files once the
    /// engine has indexed them, anything else as the top-level entry holding it.
    pub fn paths(&self) -> &PubSub<ChangedPaths> {
        &self.paths
    }

    fn publish_loading(&self, bars: &BTreeMap<Uuid, LoadingBar>) {
        self.loading_bars.set(bars.values().cloned().collect());
    }
}

impl Default for Feeds {
    fn default() -> Self {
        Self::new()
    }
}

impl std::fmt::Debug for Feeds {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Feeds").finish_non_exhaustive()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChangedPaths {
    pub instance_id: String,
    pub paths: Vec<String>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct LoadingBar {
    pub loading_bar_uuid: Uuid,
    pub message: String,
    pub total: f64,
    pub current: f64,
    #[serde(skip)]
    pub last_sent: f64,
    pub bar_type: LoadingBarType,
}

#[derive(Debug)]
pub struct LoadingBarId(Uuid, Feeds);

/// The bar is done once its id drops.
impl Drop for LoadingBarId {
    fn drop(&mut self) {
        let Self(loader_uuid, feeds) = self;
        let mut bars = feeds
            .loading
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        if let Some(bar) = bars.remove(loader_uuid) {
            feeds.publish_loading(&bars);
            tracing::trace!(
                "Exited at {} for loading bar: {:?}",
                bar.current / bar.total,
                loader_uuid
            );
        }
    }
}

#[derive(Clone, Debug, Hash, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(tag = "type")]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "export-ts", ts(tag = "type", rename_all = "snake_case"))]
pub enum LoadingBarType {
    LegacyDataMigration,
    DirectoryMove {
        old: String,
        new: String,
    },
    JavaDownload {
        version: u32,
    },
    PackFileDownload {
        instance_id: String,
        pack_name: String,
        icon: Option<String>,
        pack_version: String,
    },
    PackDownload {
        instance_id: String,
        pack_name: String,
        icon: Option<String>,
        pack_id: Option<String>,
        pack_version: Option<String>,
    },
    PackImport {
        pack_name: String,
    },
    MinecraftDownload {
        instance_id: String,
        instance_name: String,
    },
    ZipExtract {
        instance_id: String,
        instance_name: String,
    },
    PackExport {
        instance_id: String,
        instance_name: String,
    },
    SharedInstancePublish {
        instance_id: String,
        instance_name: String,
    },
    ConfigChange {
        new_path: String,
    },
    CopyInstance {
        import_location: String,
        instance_name: String,
    },
    LauncherUpdate {
        version: String,
        current_version: String,
    },
}

pub use self::log_types::*;

mod log_types {
    use crate::state::Log4jEvent;
    use serde::{Deserialize, Serialize};

    #[derive(Clone, Serialize, Deserialize)]
    #[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
    #[serde(tag = "type", rename_all = "snake_case")]
    #[cfg_attr(
        feature = "export-ts",
        ts(tag = "type", rename_all = "snake_case")
    )]
    pub enum LogEvent {
        Log4j(Log4jEvent),
        Legacy { message: String },
    }

    #[derive(Clone, Serialize, Deserialize)]
    #[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
    pub struct LogPayload {
        pub instance_id: String,
        /// The game's log buffer numbers its messages, so a reader that read the buffer skips the
        /// ones it held. In-process only; 0 for a line no buffer holds.
        #[serde(skip)]
        #[cfg_attr(feature = "export-ts", ts(skip))]
        pub seq: u64,
        #[serde(flatten)]
        #[cfg_attr(feature = "export-ts", ts(flatten))]
        pub event: LogEvent,
    }
}

#[derive(Debug, thiserror::Error)]
pub enum LoadingError {
    #[error("Non-existent loading bar of key: {0}")]
    NoLoadingBar(Uuid),
}

/// Initialize a loading bar for use in emit_loading
/// This will generate a LoadingBarId, which is used to refer to the loading bar uniquely.
/// total is the total amount of work to be done- all emissions will be considered a fraction of this value (should be 1 or 100 for simplicity)
/// title is the title of the loading bar
pub async fn init_loading(
    feeds: &Feeds,
    bar_type: LoadingBarType,
    total: f64,
    title: &str,
) -> crate::Result<LoadingBarId> {
    let key = LoadingBarId(Uuid::new_v4(), feeds.clone());
    let mut bars = lock(feeds);
    bars.insert(
        key.0,
        LoadingBar {
            loading_bar_uuid: key.0,
            message: title.to_string(),
            total,
            current: 0.0,
            last_sent: 0.0,
            bar_type,
        },
    );
    feeds.publish_loading(&bars);
    drop(bars);
    Ok(key)
}

fn lock(
    feeds: &Feeds,
) -> std::sync::MutexGuard<'_, std::collections::BTreeMap<Uuid, LoadingBar>> {
    feeds
        .loading
        .lock()
        .unwrap_or_else(|poison| poison.into_inner())
}

/// Moves a loading bar `increment_frac` of its total along, with `message` in place of its own.
/// Its watchers hear of it once it has moved half a percent since they last did.
#[tracing::instrument(level = "debug")]
pub fn emit_loading(
    key: &LoadingBarId,
    increment_frac: f64,
    message: Option<&str>,
) -> crate::Result<()> {
    let LoadingBarId(uuid, feeds) = key;
    let mut bars = lock(feeds);
    let Some(bar) = bars.get_mut(uuid) else {
        return Err(LoadingError::NoLoadingBar(*uuid).into());
    };
    bar.current += increment_frac;
    let fraction = bar.current / bar.total;
    if f64::abs(fraction - bar.last_sent) > 0.005 {
        bar.last_sent = fraction;
        if let Some(message) = message {
            message.clone_into(&mut bar.message);
        }
        feeds.publish_loading(&bars);
    }
    Ok(())
}

/// Raises a warning for a person to see.
pub async fn emit_warning(feeds: &Feeds, message: &str) -> crate::Result<()> {
    feeds.warnings.publish(message.to_string()).await;
    tracing::warn!("{}", message);
    Ok(())
}

// loading_join! macro
// loading_join!(key: Option<&LoadingBarId>, total: f64, message: Option<&str>; task1, task2, task3...)
// This will submit a loading event with the given message for each task as they complete
// task1, task2, task3 are async tasks that you want to to join on await on
// Key is the key to use for which loading bar to submit these results to- a LoadingBarId. If None, it does nothing
// Total is the total amount of progress that the loading bar should take up by all futures in this (will be split evenly amongst them).
// If message is Some(t) you will overwrite this loading bar's message with a custom one
// For example, if you want the tasks to range as 0.1, 0.2, 0.3 (of the progress bar), you would do:
// loading_join!(loading_bar, 0.1; task1, task2, task3)
// This will await on each of the tasks, and as each completes, it will emit a loading event for 0.033, 0.066, 0.099, etc
// This should function as a drop-in replacement for tokio::try_join_all! in most cases- except the function *itself* calls ? rather than needing it.
#[macro_export]
macro_rules! count {
    () => (0usize);
    ( $x:tt $($xs:tt)* ) => (1usize + $crate::count!($($xs)*));
}
#[macro_export]
macro_rules! loading_join {
    ($key:expr, $total:expr, $message:expr; $($task:expr $(,)?)+) => {
        {
            let key = $key;
            let message : Option<&str> = $message;

            let num_futures = $crate::count!($($task)*);
            let increment = $total / num_futures as f64;

            paste::paste! {
                $( let [ <unique_name $task>] = {
                    {
                        let key = key.clone();
                        let message = message.clone();
                        async move {
                            let res = $task.await;
                            if let Some(key) = key {
                                $crate::feeds::emit_loading(key, increment, message)?;
                            }
                            res
                        }
                    }
                };)+
            }

            paste::paste! {
                tokio::try_join! (
                    $( [ <unique_name $task>] ),+
                )
            }
        }
    };

}

// A drop in replacement to try_for_each_concurrent that moves its loading bar as it goes
// Key is the key to use for which loading bar- a LoadingBarId. If None, does nothing
// Total is the total amount of progress that the loading bar should take up by all futures in this (will be split evenly amongst them).
// If message is Some(t) you will overwrite this loading bar's message with a custom one
// num_futs is the number of futures that will be run, which is needed as we allow Iterator to be passed in, which doesn't have a size
#[tracing::instrument(skip(stream, f))]

pub async fn loading_try_for_each_concurrent<I, F, Fut, T>(
    stream: I,
    limit: Option<usize>,
    key: Option<&LoadingBarId>,
    total: f64,
    num_futs: usize, // num is in here as we allow Iterator to be passed in, which doesn't have a size
    message: Option<&str>,
    f: F,
) -> crate::Result<()>
where
    I: futures::TryStreamExt<Error = crate::Error> + TryStream<Ok = T>,
    F: FnMut(T) -> Fut + Send,
    Fut: Future<Output = crate::Result<()>> + Send,
    T: Send,
{
    let mut f = f;
    // An install lets the files it started finish, instead of dropping them, when one fails.
    if crate::install::control::CURRENT_INSTALL
        .try_with(|_| ())
        .is_ok()
    {
        let mut operations = futures::stream::FuturesUnordered::new();
        futures::pin_mut!(stream);
        let limit = limit.filter(|limit| *limit > 0).unwrap_or(usize::MAX);
        let mut stream_done = false;
        let mut error = None;
        while !stream_done || !operations.is_empty() {
            tokio::select! {
                biased;
                Some(result) = operations.next(), if !operations.is_empty() => {
                    if let Err(next_error) = result {
                        error.get_or_insert(next_error);
                        stream_done = true;
                    }
                }
                item = futures::future::poll_fn(|cx| stream.as_mut().try_poll_next(cx)),
                    if !stream_done && operations.len() < limit => {
                    match item {
                        Some(Ok(item)) => {
                            let operation = f(item);
                            operations.push(async move {
                                operation.await?;
                                if let Some(key) = key {
                                    emit_loading(key, total / (num_futs as f64), message)?;
                                }
                                Ok::<(), crate::Error>(())
                            });
                        }
                        None => stream_done = true,
                        Some(Err(next_error)) => {
                            error.get_or_insert(next_error);
                            stream_done = true;
                        }
                    }
                }
            }
        }
        return error.map_or(Ok(()), Err);
    }
    stream
        .try_for_each_concurrent(limit, |item| {
            let f = f(item);
            async move {
                f.await?;
                if let Some(key) = key {
                    emit_loading(key, total / (num_futs as f64), message)?;
                }
                Ok(())
            }
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_loading_bar_shows_until_its_id_drops() {
        let feeds = Feeds::new();
        let bar = init_loading(
            &feeds,
            LoadingBarType::LegacyDataMigration,
            1.0,
            "Loading",
        )
        .await
        .unwrap();
        emit_loading(&bar, 0.5, None).unwrap();
        assert_eq!(feeds.loading_bars().get()[0].current, 0.5);
        drop(bar);
        assert!(feeds.loading_bars().get().is_empty());
    }
}
