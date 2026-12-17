//! What the engine tells its host and its screens. Live data never rides the event bus: a list
//! that lives in the database re-reads on its [`keys`], and what lives only in memory is a
//! `SubscriptionRef` (loading bars) or a `PubSub` (warnings, game log lines). The bus is left for
//! the host's follow-ups, such as Discord status and synced options, and its REST sockets.
use rsfx::{PubSub, SubscriptionRef};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use tokio::sync::broadcast;
use uuid::Uuid;

pub mod emit;

const EVENT_CAPACITY: usize = 4096;

/// Game log lines a slow reader may fall behind by before it loses the oldest.
const LOG_CAPACITY: usize = 4096;

const WARNING_CAPACITY: usize = 64;

/// The Reactivity keys the engine's lists read on. A write invalidates the keys of what it
/// changed, through [`emit`].
pub mod keys {
    /// The instance list.
    pub const INSTANCES: &str = "instances";
    /// Every instance's screenshots, as the App lists them.
    pub const SCREENSHOTS: &str = "screenshots";

    /// One instance's row.
    pub fn instance(id: &str) -> String {
        format!("instance:{id}")
    }

    /// The files in one instance's folder.
    pub fn files(id: &str) -> String {
        format!("files:{id}")
    }

    /// One instance's worlds and servers.
    pub fn worlds(id: &str) -> String {
        format!("worlds:{id}")
    }
}

/// Where an engine sends what it does. The host creates it before the engine starts, so its
/// startup reaches the host; with no subscriber, events are dropped.
#[derive(Clone)]
pub struct EventSink {
    tx: broadcast::Sender<Event>,
    loading: Arc<Mutex<BTreeMap<Uuid, LoadingBar>>>,
    loading_bars: SubscriptionRef<Vec<LoadingBar>>,
    warnings: PubSub<String>,
    logs: PubSub<LogPayload>,
}

impl EventSink {
    pub fn new() -> Self {
        Self {
            tx: broadcast::Sender::new(EVENT_CAPACITY),
            loading: Arc::default(),
            loading_bars: SubscriptionRef::new(Vec::new()),
            warnings: PubSub::sliding(WARNING_CAPACITY),
            logs: PubSub::sliding(LOG_CAPACITY),
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Event> {
        self.tx.subscribe()
    }

    pub(crate) fn send(&self, event: Event) {
        let _ = self.tx.send(event);
    }

    /// The loading bars now, then after each change worth showing.
    pub fn loading_bars(&self) -> &SubscriptionRef<Vec<LoadingBar>> {
        &self.loading_bars
    }

    /// Each warning raised for a person to see.
    pub fn warnings(&self) -> &PubSub<String> {
        &self.warnings
    }

    /// Each line a game logs.
    pub fn logs(&self) -> &PubSub<LogPayload> {
        &self.logs
    }

    fn publish_loading(&self, bars: &BTreeMap<Uuid, LoadingBar>) {
        self.loading_bars.set(bars.values().cloned().collect());
    }
}

impl Default for EventSink {
    fn default() -> Self {
        Self::new()
    }
}

impl std::fmt::Debug for EventSink {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EventSink").finish_non_exhaustive()
    }
}

#[derive(Clone, Serialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(tag = "type", content = "payload", rename_all = "snake_case")]
#[cfg_attr(
    feature = "export-ts",
    ts(
        rename = "EngineEvent",
        tag = "type",
        content = "payload",
        rename_all = "snake_case"
    )
)]
pub enum Event {
    Process(ProcessPayload),
    Instance(InstancePayload),
    /// Something in an instance's watched files changed on disk, once per batch of the watcher and
    /// again once the content index caught up. No paths, so it stays one small event.
    FilesChanged {
        instance_id: String,
    },
    /// Files in an instance changed, as paths relative to its folder: content files once the
    /// engine has indexed them, anything else as the top-level entry holding it. In-process only:
    /// socket loops drop it.
    #[serde(skip)]
    PathsChanged {
        instance_id: String,
        paths: Vec<String>,
    },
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
pub struct LoadingBarId(Uuid, EventSink);

/// The bar is done once its id drops.
impl Drop for LoadingBarId {
    fn drop(&mut self) {
        let Self(loader_uuid, events) = self;
        let mut bars = events
            .loading
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        if let Some(bar) = bars.remove(loader_uuid) {
            events.publish_loading(&bars);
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

#[derive(Serialize, Deserialize, Clone)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct ProcessPayload {
    pub instance_id: String,
    pub uuid: String,
    pub event: ProcessPayloadType,
    /// On `Finished`: the game exited with a failure without being stopped.
    pub crashed: bool,
    pub message: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum ProcessPayloadType {
    Launched,
    Finished,
}

#[derive(Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct InstancePayload {
    pub instance_id: String,
    #[serde(flatten)]
    #[cfg_attr(feature = "export-ts", ts(flatten))]
    pub event: InstancePayloadType,
}

#[derive(Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(tag = "event", rename_all = "snake_case")]
#[cfg_attr(feature = "export-ts", ts(tag = "event", rename_all = "snake_case"))]
pub enum InstancePayloadType {
    Created,
    Synced,
    ServersUpdated,
    ScreenshotsUpdated,
    WorldUpdated {
        world: String,
    },
    ServerJoined {
        host: String,
        port: u16,
        timestamp: String,
    },
    Edited,
    ContentInstallFinished {
        project_ids: Vec<String>,
    },
    ContentInstallFailed {
        project_ids: Vec<String>,
        message: String,
    },
    Removed,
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
        #[serde(flatten)]
        #[cfg_attr(feature = "export-ts", ts(flatten))]
        pub event: LogEvent,
    }
}

#[derive(Debug, thiserror::Error)]
pub enum EventError {
    #[error("Non-existent loading bar of key: {0}")]
    NoLoadingBar(Uuid),
}

#[cfg(test)]
mod tests {
    use super::emit::{emit_loading, init_loading};
    use super::*;

    #[tokio::test]
    async fn a_loading_bar_shows_until_its_id_drops() {
        let events = EventSink::new();
        let bar = init_loading(
            &events,
            LoadingBarType::LegacyDataMigration,
            1.0,
            "Loading",
        )
        .await
        .unwrap();
        emit_loading(&bar, 0.5, None).unwrap();
        assert_eq!(events.loading_bars().get()[0].current, 0.5);
        drop(bar);
        assert!(events.loading_bars().get().is_empty());
    }
}
