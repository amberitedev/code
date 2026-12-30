use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::Duration,
};

use connect::{
    Answer, IntroduceError, Introducer, PeerId, ip::is_private, on_own_network,
};

/// How long a Core on this computer or its network may take to answer before the backend is
/// asked for an introduction.
const LOCAL_ANSWER: Duration = Duration::from_millis(2500);

/// The Cores on this computer or its networks, which let everyone there in, so they are dialed
/// with no introduction. Any other needs one, which is the WebView's to ask for: it holds the
/// account session.
#[derive(Clone, Default)]
pub struct Nearby(Arc<Mutex<HashMap<PeerId, Place>>>);

/// Where a Core might be found with nobody's help.
#[derive(Clone, Copy, Default)]
struct Place {
    own: Option<SocketAddr>,
    last: Option<SocketAddr>,
}

impl Nearby {
    /// `core`'s own address, which may be on another network than this computer's.
    pub fn found(&self, core: PeerId, address: Option<SocketAddr>) {
        self.0
            .lock()
            .expect("not poisoned")
            .entry(core)
            .or_default()
            .own = address;
    }

    /// Where `core` answered.
    pub fn reached(&self, core: PeerId, address: SocketAddr) {
        self.0
            .lock()
            .expect("not poisoned")
            .entry(core)
            .or_default()
            .last = Some(address);
    }
}

impl Introducer for Nearby {
    async fn introduce(&self, core: PeerId) -> Result<Answer, IntroduceError> {
        let places = self.0.lock().expect("not poisoned").get(&core).copied();
        let Place { own, last } = places.unwrap_or_default();
        let mut candidates = Vec::new();
        // A Core lets nobody in from a public address without an introduction.
        if let Some(own) = own.filter(|own| is_private(own.ip())) {
            // Listing the networks may wait for a router.
            let here =
                tokio::task::spawn_blocking(move || on_own_network(own.ip()));
            if here.await.unwrap_or(false) {
                candidates.push(own);
            }
        }
        if let Some(last) = last
            && is_private(last.ip())
            // Loopback is dialed alone, from a socket no firewall asks about.
            && candidates.iter().all(|own| {
                *own != last
                    && own.ip().is_loopback() == last.ip().is_loopback()
            })
        {
            candidates.push(last);
        }
        if candidates.is_empty() {
            return Err(IntroduceError::NotIntroduced);
        }
        Ok(Answer {
            candidates,
            within: LOCAL_ANSWER,
        })
    }
}
