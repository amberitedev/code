//! One connection per program, shared by everyone here who talks to it.

use std::{
    convert::Infallible,
    io,
    ops::Deref,
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
    time::{Duration, Instant},
};

use rsfx::{RcMap, Scope, rc_map};
use tokio::{
    io::{AsyncRead, AsyncWrite, ReadBuf},
    runtime::Handle,
    sync::{Mutex, OwnedMutexGuard, SetOnce},
};

use crate::{
    Answer, Connection, DialError, Dialer, IntroduceError, Introducer, PeerId,
    Stream,
};

/// How [`Connections`] keeps what it dialed.
#[derive(Debug, Clone, Copy)]
pub struct Keep {
    /// How long a connection nobody uses stays open.
    pub idle: Duration,
    /// How long a program that could not be reached is left alone, so calls to one that is off
    /// fail at once instead of each waiting for it. At most `idle`.
    pub rest: Duration,
}

/// Connections by who is on the other end. The first use of one is introduced and dialed, and
/// everyone else shares it. It closes once nobody has used it for a while, and one that broke is
/// dialed again by its next use.
pub struct Connections<I> {
    slots: RcMap<PeerId, Slot, Infallible>,
    /// Set once the owner closes, which ends every dial that runs.
    closed: Arc<SetOnce<()>>,
    dialer: Arc<Dialer>,
    introducer: I,
    rest: Duration,
}

/// What there is of one program, locked while it is dialed so that everyone waits for one dial.
type Slot = Arc<Mutex<State>>;

#[derive(Default)]
struct State {
    /// The last connection, which may have ended.
    connection: Option<Arc<Connection>>,
    failed: Option<(DialError, Instant)>,
}

impl State {
    fn open(&self) -> Option<Arc<Connection>> {
        self.connection.clone().filter(|it| it.is_open())
    }
}

impl<I: Introducer> Connections<I> {
    /// Connections that `owner` closes, dialed from `dialer` to where `introducer` says.
    pub fn make(
        owner: &Scope,
        dialer: Arc<Dialer>,
        introducer: I,
        keep: Keep,
    ) -> Self {
        let slot = |_, scope: Scope| async move {
            let slot = Slot::default();
            let closing = Arc::clone(&slot);
            scope.add_finalizer(async move {
                if let Some(connection) = &closing.lock().await.connection {
                    connection.close();
                }
            });
            Ok(slot)
        };
        let options = rc_map::Options::new().idle_time_to_live(keep.idle);
        let slots = RcMap::make(owner, slot, options);
        // Added last, so it runs first: closing a slot waits for the dial that holds it.
        let closed = Arc::new(SetOnce::new());
        let closing = Arc::clone(&closed);
        owner.add_finalizer(async move {
            let _ = closing.set(());
        });
        Self {
            slots,
            closed,
            dialer,
            introducer,
            rest: keep.rest,
        }
    }

    /// `work`, unless the owner closes first.
    async fn while_open<T>(
        &self,
        work: impl Future<Output = Result<T, DialError>>,
    ) -> Result<T, DialError> {
        tokio::select! {
            biased;
            _ = self.closed.wait() => Err(DialError::Closed),
            done = work => done,
        }
    }

    async fn slot(
        &self,
        peer: PeerId,
    ) -> Result<(OwnedMutexGuard<State>, Hold), DialError> {
        let hold = Hold::new();
        let slot = self.slots.get(peer, &hold.scope).await;
        // A slot is made without fail, so only a closed owner has none.
        let state = slot.map_err(|_| DialError::Closed)?.lock_owned().await;
        // The owner may have closed the slot while this waited for it.
        if self.closed.initialized() {
            return Err(DialError::Closed);
        }
        Ok((state, hold))
    }

    /// The connection to `peer`, held until the lease is dropped. With none open, `peer` is
    /// introduced and dialed, unless that failed a moment ago.
    pub async fn get(&self, peer: PeerId) -> Result<Lease, DialError> {
        self.while_open(self.get_open(peer)).await
    }

    async fn get_open(&self, peer: PeerId) -> Result<Lease, DialError> {
        let (mut state, hold) = self.slot(peer).await?;
        if let Some(connection) = state.open() {
            return Ok(Lease::new(connection, hold));
        }
        if let Some((error, at)) = &state.failed
            && at.elapsed() < self.rest
        {
            return Err(error.clone());
        }
        let dialed = match self.introducer.introduce(peer).await {
            Ok(answer) => self.reach(&mut state, peer, answer).await,
            // Nothing was tried, so there is nobody to leave alone.
            Err(error @ IntroduceError::NotIntroduced) => {
                return Err(error.into());
            }
            Err(error) => Err(error.into()),
        };
        state.failed = dialed
            .as_ref()
            .err()
            .map(|error| (error.clone(), Instant::now()));
        dialed.map(|connection| Lease::new(connection, hold))
    }

    /// [`get`](Self::get) for a `peer` that was introduced just now: with no connection open it is
    /// dialed where `answer` says, whatever failed before.
    pub async fn dial(
        &self,
        peer: PeerId,
        answer: Answer,
    ) -> Result<Lease, DialError> {
        self.while_open(async {
            let (mut state, hold) = self.slot(peer).await?;
            let connection = match state.open() {
                Some(connection) => connection,
                None => self.reach(&mut state, peer, answer).await?,
            };
            Ok(Lease::new(connection, hold))
        })
        .await
    }

    async fn reach(
        &self,
        state: &mut State,
        peer: PeerId,
        answer: Answer,
    ) -> Result<Arc<Connection>, DialError> {
        let connection = self
            .dialer
            .dial(peer, &answer.candidates, answer.within)
            .await?;
        let connection = Arc::new(connection);
        state.connection = Some(Arc::clone(&connection));
        state.failed = None;
        Ok(connection)
    }

    /// A new stream to `peer`, which keeps its connection in use for as long as it is open.
    pub async fn open(&self, peer: PeerId) -> Result<LeasedStream, DialError> {
        let lease = self.get(peer).await?;
        // This fails only when the connection ended since, and then there is another to get.
        let (stream, lease) = match lease.open().await {
            Ok(stream) => (stream, lease),
            Err(_) => {
                let lease = self.get(peer).await?;
                (lease.open().await?, lease)
            }
        };
        Ok(LeasedStream {
            stream,
            _lease: lease,
        })
    }
}

/// Holds a slot. A scope closes only when told to, so dropping this tells it, from whichever
/// thread that happens on.
struct Hold {
    scope: Scope,
    runtime: Handle,
}

impl Hold {
    fn new() -> Self {
        Self {
            scope: Scope::new(),
            runtime: Handle::current(),
        }
    }
}

impl Drop for Hold {
    fn drop(&mut self) {
        let scope = self.scope.clone();
        self.runtime.spawn(async move { scope.close().await });
    }
}

/// A connection in use.
pub struct Lease {
    connection: Arc<Connection>,
    _hold: Hold,
}

impl Lease {
    fn new(connection: Arc<Connection>, hold: Hold) -> Self {
        Self {
            connection,
            _hold: hold,
        }
    }
}

impl Deref for Lease {
    type Target = Connection;

    fn deref(&self) -> &Connection {
        &self.connection
    }
}

/// A stream, and the lease on the connection it is part of.
pub struct LeasedStream {
    stream: Stream,
    _lease: Lease,
}

impl AsyncRead for LeasedStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_read(cx, buffer)
    }
}

impl AsyncWrite for LeasedStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.stream).poll_write(cx, bytes)
    }

    fn poll_flush(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_flush(cx)
    }

    fn poll_shutdown(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(cx)
    }
}
