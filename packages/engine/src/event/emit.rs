use super::{EventSink, LoadingBarId, keys};
use crate::event::{
    Event, EventError, InstancePayload, InstancePayloadType, LoadingBar,
    LoadingBarType, ProcessPayload, ProcessPayloadType,
};
use crate::state::Engine;
use futures::prelude::*;
use uuid::Uuid;

/*
   Loading bars, warnings and the changes the engine announces. A change invalidates the
   Reactivity keys of the lists it touches and tells the host on the event bus.

   For emit_loading() specifically, we need to initialize the loading bar with init_loading() first and pass the received loader in

   For example:
   pub async fn loading_function(events: &EventSink) -> crate::Result<()> {
       let loading_bar = init_loading(events, LoadingBarType::StateInit, 100.0, "Loading something long...").await?;
       for i in 0..100 {
           emit_loading(&loading_bar, 1.0, None)?;
           tokio::time::sleep(Duration::from_millis(100)).await;
       }
   }
*/

/// Initialize a loading bar for use in emit_loading
/// This will generate a LoadingBarId, which is used to refer to the loading bar uniquely.
/// total is the total amount of work to be done- all emissions will be considered a fraction of this value (should be 1 or 100 for simplicity)
/// title is the title of the loading bar
pub async fn init_loading(
    events: &EventSink,
    bar_type: LoadingBarType,
    total: f64,
    title: &str,
) -> crate::Result<LoadingBarId> {
    let key = LoadingBarId(Uuid::new_v4(), events.clone());
    let mut bars = lock(events);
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
    events.publish_loading(&bars);
    drop(bars);
    Ok(key)
}

fn lock(
    events: &EventSink,
) -> std::sync::MutexGuard<'_, std::collections::BTreeMap<Uuid, LoadingBar>> {
    events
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
    let LoadingBarId(uuid, events) = key;
    let mut bars = lock(events);
    let Some(bar) = bars.get_mut(uuid) else {
        return Err(EventError::NoLoadingBar(*uuid).into());
    };
    bar.current += increment_frac;
    let fraction = bar.current / bar.total;
    if f64::abs(fraction - bar.last_sent) > 0.005 {
        bar.last_sent = fraction;
        if let Some(message) = message {
            message.clone_into(&mut bar.message);
        }
        events.publish_loading(&bars);
    }
    Ok(())
}

/// Raises a warning for a person to see.
pub async fn emit_warning(
    events: &EventSink,
    message: &str,
) -> crate::Result<()> {
    events.warnings.publish(message.to_string()).await;
    tracing::warn!("{}", message);
    Ok(())
}

/// A game started or exited, which changes its instance's play times.
pub async fn emit_process(
    engine: &Engine,
    instance_id: &str,
    uuid: Uuid,
    event: ProcessPayloadType,
    crashed: bool,
    message: &str,
) -> crate::Result<()> {
    engine.pool.reactivity().invalidate([keys::INSTANCES]);
    engine.events.send(Event::Process(ProcessPayload {
        instance_id: instance_id.to_string(),
        uuid: uuid.to_string(),
        event,
        crashed,
        message: message.to_string(),
    }));
    Ok(())
}

/// Something about an instance changed: the lists that show it read again, and the host hears.
pub async fn emit_instance(
    engine: &Engine,
    instance_id: &str,
    event: InstancePayloadType,
) -> crate::Result<()> {
    let row = [keys::INSTANCES.to_owned(), keys::instance(instance_id)];
    let reactivity = engine.pool.reactivity();
    match &event {
        InstancePayloadType::Created
        | InstancePayloadType::Edited
        | InstancePayloadType::Removed => {
            reactivity.invalidate(row);
            reactivity.invalidate([keys::SCREENSHOTS]);
        }
        InstancePayloadType::Synced => reactivity.invalidate(row),
        InstancePayloadType::ContentInstallFinished { .. }
        | InstancePayloadType::ContentInstallFailed { .. } => {
            reactivity.invalidate([keys::instance(instance_id)])
        }
        InstancePayloadType::ServersUpdated
        | InstancePayloadType::WorldUpdated { .. }
        | InstancePayloadType::ServerJoined { .. } => {
            reactivity.invalidate([keys::worlds(instance_id)])
        }
        InstancePayloadType::ScreenshotsUpdated => {
            reactivity.invalidate([keys::SCREENSHOTS])
        }
    }
    engine.events.send(Event::Instance(InstancePayload {
        instance_id: instance_id.to_string(),
        event,
    }));
    Ok(())
}

/// A game in `instance_id` joined a server, which the host has recorded by now.
pub(crate) async fn emit_server_joined(
    engine: &Engine,
    instance_id: &str,
    host: &str,
    port: u16,
    timestamp: chrono::DateTime<chrono::Utc>,
) {
    let _ = emit_instance(
        engine,
        instance_id,
        InstancePayloadType::ServerJoined {
            host: host.to_string(),
            port,
            timestamp: timestamp.to_rfc3339(),
        },
    )
    .await;
}

/// Files in `instance_id` changed, as paths relative to its folder.
pub(crate) fn emit_paths_changed(
    engine: &Engine,
    instance_id: &str,
    paths: Vec<String>,
) {
    engine
        .pool
        .reactivity()
        .invalidate([keys::files(instance_id)]);
    engine.events.send(Event::PathsChanged {
        instance_id: instance_id.to_owned(),
        paths,
    });
}

/// Something in `instance_id`'s watched files changed on disk.
pub(crate) fn emit_files_changed(engine: &Engine, instance_id: &str) {
    engine
        .pool
        .reactivity()
        .invalidate([keys::files(instance_id)]);
    engine.events.send(Event::FilesChanged {
        instance_id: instance_id.to_owned(),
    });
}

/// An instance's play time was saved or submitted. Only the instance list shows it: an `Edited`
/// would make the App reconcile synced options once a minute while a game runs.
pub(crate) fn emit_play_time(engine: &Engine) {
    engine.pool.reactivity().invalidate([keys::INSTANCES]);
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
                                $crate::event::emit::emit_loading(key, increment, message)?;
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

// A drop in replacement to try_for_each_concurrent that emits loading events as it goes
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
