//! Programs on loopback: who gets through to a listener, what each side learns, and when one is
//! dialed again.

use std::{
    net::{Ipv4Addr, SocketAddr, SocketAddrV4},
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use futures::{
    StreamExt,
    channel::{mpsc, oneshot},
};
use rsfx::Scope;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::{
    Answer, Connections, DialError, Dialer, Endpoint, Gate, Identity,
    IntroduceError, Introducer, Introduction, Keep, Offer, PeerId, Protocol,
};

const PROTOCOL: Protocol = Protocol {
    alpn: b"test/1",
    server_name: "peer",
    reset_label: b"test reset",
};

const LOOPBACK: SocketAddr =
    SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0));
/// Long enough for a handshake on loopback, which takes milliseconds.
const SOON: Duration = Duration::from_secs(5);

fn listener(gate: Gate) -> (Endpoint, SocketAddr) {
    let endpoint =
        Endpoint::listener(LOOPBACK, identity(), PROTOCOL, gate).unwrap();
    let address = endpoint.local_addr().unwrap();
    (endpoint, address)
}

fn dialer() -> Endpoint {
    Endpoint::dialer(LOOPBACK, identity(), PROTOCOL).unwrap()
}

fn identity() -> Identity {
    Identity::generate(PROTOCOL.server_name).unwrap()
}

#[tokio::test]
async fn only_an_introduced_dialer_reaches_a_listener() {
    let (core, address) = listener(Gate::Introduced);
    let app = dialer();
    let neighbour = dialer();

    let core_id = core.id();

    core.expect(app.id(), &app.candidates(&[]).await);
    let serving = tokio::spawn(async move {
        // Only the introduced dialer is kept.
        let connection = loop {
            let incoming = core.accept().await.unwrap();
            if let Ok(connection) = incoming.accept().await {
                break connection;
            }
        };
        let mut stream = connection.accept().await.unwrap();
        let mut heard = [0; 5];
        stream.read_exact(&mut heard).await.unwrap();
        stream.write_all(b"world").await.unwrap();
        // Kept open: dropping a connection closes it before what was written has left.
        (connection, heard)
    });
    // Another program at the same address, as behind the same carrier's router, is turned away
    // once it shows its certificate.
    let neighbouring = neighbour.dial(core_id, &[address], SOON).await;
    let refused = match neighbouring {
        Ok(connection) => tokio::time::timeout(SOON, connection.accept())
            .await
            .is_ok_and(|stream| stream.is_none()),
        Err(_) => true,
    };
    assert!(refused, "a dialer nobody introduced got in");

    let connection = app.dial(core_id, &[address], SOON).await.unwrap();
    let mut stream = connection.open().await.unwrap();
    stream.write_all(b"hello").await.unwrap();
    let mut answer = [0; 5];
    stream.read_exact(&mut answer).await.unwrap();
    assert_eq!(&answer, b"world");

    let (served, heard) = serving.await.unwrap();
    assert_eq!(served.peer(), app.id(), "the listener learns who dialed");
    assert_eq!(&heard, b"hello");
}

#[tokio::test]
async fn a_dialer_trusts_only_the_certificate_it_was_told() {
    let (core, address) = listener(Gate::IntroducedOrLocal);
    let app = dialer();
    tokio::spawn(async move {
        while let Some(incoming) = core.accept().await {
            let _ = incoming.accept().await;
        }
    });
    let another = identity().id();
    let wrong = app.dial(another, &[address], SOON).await;
    // Told apart from a program that is off: something is there, and it is another.
    assert!(matches!(wrong, Err(DialError::WrongPeer)));
}

#[tokio::test]
async fn the_first_candidate_to_answer_wins() {
    let (core, address) = listener(Gate::IntroducedOrLocal);
    let core_id = core.id();
    let app = dialer();
    tokio::spawn(async move {
        while let Some(incoming) = core.accept().await {
            tokio::spawn(incoming.accept());
        }
    });
    // Nothing listens on the first.
    let dead = SocketAddr::new(Ipv4Addr::LOCALHOST.into(), 9);
    let connection = app.dial(core_id, &[dead, address], SOON).await.unwrap();
    assert_eq!(connection.remote(), address);
}

/// Introduces everyone to one listener, over a channel a host's backend would stand for.
struct Backend {
    /// Not the dialer's own offer, which binds beyond loopback.
    me: Offer,
    listener: mpsc::UnboundedSender<Introduction>,
}

impl Introducer for Backend {
    async fn introduce(&self, _to: PeerId) -> Result<Answer, IntroduceError> {
        let (answer, told) = oneshot::channel();
        self.listener
            .unbounded_send(Introduction {
                dialer: self.me.clone(),
                answer,
            })
            .map_err(|error| IntroduceError::Failed(error.to_string()))?;
        let candidates = told
            .await
            .map_err(|error| IntroduceError::Failed(error.to_string()))?;
        Ok(Answer {
            candidates,
            within: SOON,
        })
    }
}

fn connections<I: Introducer>(
    identity: Identity,
    introducer: I,
    keep: Keep,
) -> Connections<I> {
    owned(&Scope::new(), identity, introducer, keep)
}

fn owned<I: Introducer>(
    owner: &Scope,
    identity: Identity,
    introducer: I,
    keep: Keep,
) -> Connections<I> {
    Connections::make(
        owner,
        Arc::new(Dialer::new(identity, PROTOCOL)),
        introducer,
        keep,
    )
}

/// Nothing closes for want of use.
fn resting(rest: Duration) -> Keep {
    Keep {
        idle: Duration::MAX,
        rest,
    }
}

#[tokio::test]
async fn an_introduction_lets_both_sides_find_each_other() {
    let (listener, _) = listener(Gate::Introduced);
    let listener = Arc::new(listener);
    let (sender, introductions) = mpsc::unbounded();
    tokio::spawn({
        let listener = Arc::clone(&listener);
        async move { listener.follow(introductions, Vec::new).await }
    });
    let id = listener.id();
    let serving = tokio::spawn(async move {
        listener.accept().await.unwrap().accept().await.unwrap()
    });
    let me = identity();
    let backend = Backend {
        me: Offer {
            id: me.id(),
            candidates: vec![SocketAddr::new(LOOPBACK.ip(), 9)],
        },
        listener: sender,
    };
    let connections = connections(me, backend, resting(SOON));
    let connection = connections.get(id).await.unwrap();
    assert_eq!(connection.peer(), id);
    assert!(serving.await.unwrap().is_open());
}

/// Says the same place every time, and counts how often it was asked.
struct Counting {
    at: Vec<SocketAddr>,
    asked: Arc<AtomicUsize>,
}

impl Introducer for Counting {
    async fn introduce(&self, _to: PeerId) -> Result<Answer, IntroduceError> {
        self.asked.fetch_add(1, Ordering::Relaxed);
        Ok(Answer {
            candidates: self.at.clone(),
            within: SOON,
        })
    }
}

#[tokio::test]
async fn a_program_is_dialed_once_until_its_connection_ends() {
    let (listener, address) = listener(Gate::IntroducedOrLocal);
    let id = listener.id();
    tokio::spawn(async move {
        while let Some(incoming) = listener.accept().await {
            tokio::spawn(async move {
                let connection = incoming.accept().await.unwrap();
                while connection.accept().await.is_some() {}
            });
        }
    });
    let asked = Arc::default();
    let connections = connections(
        identity(),
        Counting {
            at: vec![address],
            asked: Arc::clone(&asked),
        },
        resting(SOON),
    );

    let (first, second) =
        tokio::join!(connections.get(id), connections.open(id));
    let first = first.unwrap();
    assert!(second.is_ok());
    assert_eq!(asked.load(Ordering::Relaxed), 1);

    first.close();
    let (again, also) = tokio::join!(connections.get(id), connections.get(id));
    assert!(again.unwrap().is_open() && also.is_ok());
    assert_eq!(asked.load(Ordering::Relaxed), 2);
}

#[tokio::test]
async fn a_program_that_did_not_answer_is_left_alone_until_introduced_again() {
    let (listener, address) = listener(Gate::IntroducedOrLocal);
    let id = listener.id();
    tokio::spawn(async move {
        let connection = listener.accept().await.unwrap().accept().await;
        while connection.as_ref().unwrap().accept().await.is_some() {}
    });
    let asked = Arc::default();
    let connections = connections(
        identity(),
        Counting {
            // Nowhere to dial fails at once.
            at: Vec::new(),
            asked: Arc::clone(&asked),
        },
        resting(Duration::MAX),
    );
    for _ in 0..2 {
        let failed = connections.get(id).await;
        assert!(matches!(failed, Err(DialError::NoPath)));
    }
    assert_eq!(asked.load(Ordering::Relaxed), 1);

    let introduced = Answer {
        candidates: vec![address],
        within: SOON,
    };
    assert!(connections.dial(id, introduced).await.is_ok());
    assert!(connections.get(id).await.is_ok());
    assert_eq!(asked.load(Ordering::Relaxed), 1);
}

#[tokio::test]
async fn a_silent_stream_keeps_its_connection_open() {
    let (listener, address) = listener(Gate::IntroducedOrLocal);
    let id = listener.id();
    let served = tokio::spawn(async move {
        let connection =
            listener.accept().await.unwrap().accept().await.unwrap();
        while let Some(mut stream) = connection.accept().await {
            // The silent stream arrives with the first that says something.
            tokio::spawn(async move {
                let byte = stream.read_u8().await?;
                stream.write_u8(byte).await
            });
        }
    });
    let asked = Arc::default();
    let connections = connections(
        identity(),
        Counting {
            at: vec![address],
            asked: Arc::clone(&asked),
        },
        // Closes as soon as nothing uses it.
        Keep {
            idle: Duration::ZERO,
            rest: Duration::ZERO,
        },
    );

    let silent = connections.open(id).await.unwrap();
    for _ in 0..2 {
        let mut stream = connections.open(id).await.unwrap();
        stream.write_u8(7).await.unwrap();
        assert_eq!(stream.read_u8().await.unwrap(), 7);
    }
    assert!(connections.get(id).await.is_ok());
    assert_eq!(asked.load(Ordering::Relaxed), 1);

    drop(silent);
    served.await.unwrap();
}

#[tokio::test]
async fn closing_ends_a_dial_that_runs() {
    let (sender, mut introductions) = mpsc::unbounded();
    let me = identity();
    let backend = Backend {
        me: Offer {
            id: me.id(),
            candidates: Vec::new(),
        },
        listener: sender,
    };
    let owner = Scope::new();
    let connections = owned(&owner, me, backend, resting(SOON));
    let id = identity().id();
    // Nobody answers this introduction.
    let (dialed, _unanswered) = tokio::join!(connections.get(id), async {
        let introduction = introductions.next().await;
        owner.close().await;
        introduction
    });
    assert!(matches!(dialed, Err(DialError::Closed)));
    let after = connections.get(id).await;
    assert!(matches!(after, Err(DialError::Closed)));
}
