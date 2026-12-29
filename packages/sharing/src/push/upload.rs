use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use rsfx::import;
use shared::Hash;
use sharing_storage::client::StoreClient;

use super::{Object, PushError, PushEvent};
use crate::StoreHost;

import!({ ListedObject, Sha256, VersionList } from "@amberite/contracts/store");

/// Uploads rounds of whatever the Core still lacks until it holds the whole version.
const UPLOAD_ROUNDS: usize = 3;
const UPLOAD_PROGRESS_INTERVAL: Duration = Duration::from_millis(200);

/// What [`store_version`] did.
pub(super) struct Stored {
    /// Each object it sent.
    pub sent: HashSet<Hash>,
    /// The Core told the backend it has the version, so members can install it.
    pub confirmed: bool,
}

/// Stores a version's objects on `core`, sending only those it lacks. Every object of a push is
/// on disk, so one the Core lost since an earlier version is sent again.
pub(super) async fn store_version(
    store: &StoreClient,
    core: &StoreHost,
    ticket: &str,
    root: Hash,
    objects: &[Object],
    on_event: &mut (dyn FnMut(PushEvent<'_>) + Send),
) -> Result<Stored, PushError> {
    let paths = objects
        .iter()
        .map(|object| (Hash(object.object), object.path.clone()))
        .collect::<HashMap<_, _>>();
    let mut sizes = objects
        .iter()
        .map(|object| (Hash(object.object), object.size))
        .collect::<Vec<_>>();
    sizes.sort_unstable_by_key(|(hash, _)| *hash);
    sizes.dedup_by_key(|(hash, _)| *hash);
    let hashes = sizes.iter().map(|(hash, _)| *hash).collect::<Vec<_>>();
    let list = VersionList {
        objects: sizes
            .iter()
            .map(|&(hash, size)| ListedObject {
                hash: hash.into(),
                size,
            })
            .collect(),
    };

    let have = store.have(core, ticket, root, &hashes).await?;
    if have.complete {
        return Ok(Stored {
            sent: HashSet::new(),
            confirmed: have.confirmed == Some(true),
        });
    }
    let mut missing = parsed(&have.missing);
    let requested = missing.iter().copied().collect::<HashSet<_>>();
    let total = sizes
        .iter()
        .filter(|(hash, _)| requested.contains(hash))
        .map(|(_, size)| size)
        .sum();
    let uploaded = Arc::new(AtomicU64::new(0));
    on_event(PushEvent::Progress(0, total));
    for _ in 0..UPLOAD_ROUNDS {
        let sending = missing
            .iter()
            .filter_map(|hash| Some((*hash, paths.get(hash)?.clone())))
            .collect::<Vec<_>>();
        let upload = store.upload(
            core,
            ticket,
            root,
            &list,
            sending,
            Arc::clone(&uploaded),
        );
        tokio::pin!(upload);
        let mut ticker = tokio::time::interval(UPLOAD_PROGRESS_INTERVAL);
        let outcome = loop {
            tokio::select! {
                outcome = &mut upload => break outcome,
                _ = ticker.tick() => on_event(PushEvent::Progress(
                    uploaded.load(Ordering::Relaxed).min(total),
                    total,
                )),
            }
        }?;
        if outcome.complete {
            on_event(PushEvent::Progress(total, total));
            return Ok(Stored {
                sent: requested,
                confirmed: outcome.confirmed == Some(true),
            });
        }
        missing = parsed(&outcome.missing);
    }
    Err(PushError::NotAccepted)
}

/// The objects the Core still lacks. The store only names objects of the list it was sent.
fn parsed(missing: &[Sha256]) -> Vec<Hash> {
    missing
        .iter()
        .filter_map(|hash| Hash::try_from(hash).ok())
        .collect()
}
