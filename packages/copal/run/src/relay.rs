//! Brings players to a server in a Windows sandbox. On the same computer only another sandbox can
//! connect to one, so our program has the connection with the player, and the server opens a
//! [`Pipe`](crate::Pipe) for each. `Relay.java` is the other end.

use std::{
    collections::HashMap,
    convert::Infallible,
    io::{self, ErrorKind},
    net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4},
    sync::{Arc, Mutex},
    time::Duration,
};

use futures::{StreamExt, stream::FuturesUnordered};
use hmac::{Hmac, KeyInit, Mac};
use rsfx::clock;
use sha2::Sha256;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, copy, split},
    net::UdpSocket,
    sync::mpsc,
    time::Instant,
};

use crate::{
    RemoteError,
    dial::Meeting,
    remote::{Remote, Through},
    server::held,
};

/// Each takes the server two threads. Anybody can connect, so there is an end to it.
const MOST_AT_ONCE: usize = 1000;
/// Of those, so that no single person takes them all. A whole school can have one address.
const MOST_FROM_ONE: usize = 50;
const OPENS_WITHIN: Duration = Duration::from_secs(10);
/// How long a player may read nothing. Minecraft gives up on one after as long.
const STUCK_FOR: Duration = Duration::from_secs(30);
const COPY_BYTES: usize = 8 * 1024;
/// UDP has no end, so this is when somebody is gone.
const SILENT_FOR: Duration = Duration::from_mins(1);
/// As much as one UDP packet can hold.
const PACKET_BYTES: usize = 65535;
const PACKETS_WAITING: usize = 64;
/// Windows says it when a packet of ours got lost on the way. Rust has no name for it.
const WSAENETRESET: i32 = 10052;

pub struct Relay {
    pub remote: Arc<Remote>,
    pub sandbox: String,
    pub token: String,
    pub minecraft: SocketAddrV4,
}

/// Somebody who sends us UDP packets.
struct Talker {
    packets: mpsc::Sender<Vec<u8>>,
    from: Ipv4Addr,
    came: Instant,
    /// Said more than one thing. A packet with a false address is mostly the only one.
    stays: bool,
}

impl Relay {
    /// Until either of them ends it.
    pub async fn tcp(
        &self,
        player: impl AsyncRead + AsyncWrite,
        from: Ipv4Addr,
    ) -> Result<(), RemoteError> {
        let inside = self.open(Through::Tcp, from).await?;
        let (mut from_server, mut to_server) = split(inside);
        let (mut from_player, mut to_player) = split(player);
        tokio::select! {
            left = copy(&mut from_player, &mut to_server) => {
                left?;
            }
            passed = pass_on(&mut from_server, &mut to_player) => {
                passed?;
                to_player.shutdown().await?;
            }
        }
        Ok(())
    }

    pub async fn udp(
        &self,
        public: &UdpSocket,
        key: &[u8],
    ) -> Result<Infallible, RemoteError> {
        let mut packet = vec![0; PACKET_BYTES];
        let mut known: HashMap<SocketAddr, Talker> = HashMap::new();
        let mut talking = FuturesUnordered::new();
        loop {
            tokio::select! {
                received = public.recv_from(&mut packet) => {
                    let (length, real) = match received {
                        Ok(received) => received,
                        // Windows says this when somebody we sent something to is gone.
                        Err(error)
                            if error.kind() == ErrorKind::ConnectionReset
                                || error.raw_os_error() == Some(WSAENETRESET) =>
                        {
                            continue;
                        }
                        Err(error) => return Err(error.into()),
                    };
                    let packet = packet[..length].to_vec();
                    if let Some(talker) = known.get_mut(&real) {
                        talker.stays = true;
                        // One that does not fit is lost, as on any network.
                        let _ = talker.packets.try_send(packet);
                        continue;
                    }
                    if talking.len() >= MOST_AT_ONCE {
                        // Whoever has only said one thing makes room, for the next packet. The oldest,
                        // as somebody new had no time yet to say more.
                        if known.len() >= MOST_AT_ONCE {
                            let quiet = known
                                .iter()
                                .filter(|(_, one)| !one.stays)
                                .min_by_key(|(_, one)| one.came);
                            if let Some(quiet) = quiet.map(|(real, _)| *real) {
                                known.remove(&quiet);
                            }
                        }
                        continue;
                    }
                    let from = made_up(key, real.ip());
                    if !shares_address(real.ip())
                        && is_crowded(known.values().map(|one| &one.from), from)
                    {
                        continue;
                    }
                    let (packets, said) = mpsc::channel(PACKETS_WAITING);
                    let _ = packets.try_send(packet);
                    known.insert(real, Talker { packets, from, came: Instant::now(), stays: false });
                    talking.push(async move {
                        if let Ok(inside) = self.open(Through::Udp, from).await {
                            let hear = |packet: Vec<u8>| async move {
                                let _ = public.send_to(&packet, real).await;
                            };
                            let _ = talk(inside, said, hear).await;
                        }
                        real
                    });
                }
                Some(gone) = talking.next(), if !talking.is_empty() => {
                    // Somebody who made room can be back already.
                    if known.get(&gone).is_some_and(|one| one.packets.is_closed()) {
                        known.remove(&gone);
                    }
                }
                () = self.remote.gone() => return Err(RemoteError::Disconnected),
            }
        }
    }

    /// A connection to Minecraft in the server, as if it came from the address we made up.
    async fn open(
        &self,
        through: Through,
        from: Ipv4Addr,
    ) -> Result<impl AsyncRead + AsyncWrite + use<>, RemoteError> {
        let meeting = Meeting::new(&self.sandbox)?;
        let opens = async {
            self.remote
                .open(through, &meeting.random, from, self.minecraft)
                .await?;
            Ok(meeting.with(&self.token).await?)
        };
        clock::timeout(OPENS_WITHIN, opens)
            .await
            .map_err(|_| RemoteError::TimedOut)?
    }
}

/// The addresses of everybody who is in, once for each of their connections.
pub type Here = Mutex<Vec<Ipv4Addr>>;

/// One of those connections, for as long as this is there.
pub struct Place<'a> {
    here: &'a Here,
    from: Ipv4Addr,
}

impl<'a> Place<'a> {
    /// `from` is what was made up for `real`.
    pub fn take(here: &'a Here, real: IpAddr, from: Ipv4Addr) -> Option<Self> {
        let mut taken = held(here);
        if taken.len() >= MOST_AT_ONCE
            || (!shares_address(real) && is_crowded(&*taken, from))
        {
            return None;
        }
        taken.push(from);
        Some(Self { here, from })
    }
}

impl Drop for Place<'_> {
    fn drop(&mut self) {
        let mut taken = held(self.here);
        if let Some(at) = taken.iter().position(|one| *one == self.from) {
            taken.swap_remove(at);
        }
    }
}

/// A tunnel on this computer brings everybody in from the same address.
fn shares_address(real: IpAddr) -> bool {
    real.to_canonical().is_loopback()
}

fn is_crowded<'a>(
    here: impl IntoIterator<Item = &'a Ipv4Addr>,
    from: Ipv4Addr,
) -> bool {
    here.into_iter().filter(|one| **one == from).count() >= MOST_FROM_ONE
}

/// Somebody who stopped reading would keep two threads of the server, also when Minecraft hung up.
async fn pass_on(
    mut from: impl AsyncRead + Unpin,
    mut to: impl AsyncWrite + Unpin,
) -> io::Result<()> {
    let mut bytes = vec![0; COPY_BYTES];
    loop {
        // A pipe that the server closed can be an error too.
        let Ok(length @ 1..) = from.read(&mut bytes).await else {
            return Ok(());
        };
        clock::timeout(STUCK_FOR, async {
            to.write_all(&bytes[..length]).await?;
            to.flush().await
        })
        .await
        .map_err(io::Error::other)??;
    }
}

/// Passes packets on both ways, each after its length, until nobody says anything any more. With an
/// `AsyncFn(&[u8])` the compiler would not let a program spawn this.
async fn talk<F: Future<Output = ()>>(
    inside: impl AsyncRead + AsyncWrite,
    mut said: mpsc::Receiver<Vec<u8>>,
    hear: impl Fn(Vec<u8>) -> F,
) -> io::Result<()> {
    let (mut from_server, mut to_server) = split(inside);
    let says = async {
        while let Ok(Some(packet)) =
            clock::timeout(SILENT_FOR, said.recv()).await
        {
            let length =
                u16::try_from(packet.len()).map_err(io::Error::other)?;
            to_server
                .write_all(&[&length.to_be_bytes(), &packet[..]].concat())
                .await?;
        }
        Ok(())
    };
    let hears = async {
        loop {
            let length = usize::from(from_server.read_u16().await?);
            let mut packet = vec![0; length];
            from_server.read_exact(&mut packet).await?;
            hear(packet).await;
        }
    };
    tokio::select! {
        ended = says => ended,
        ended = hears => ended,
    }
}

/// The same for the same person each time, as long as `key` is the same. The first 64 bits of an IPv6
/// address are those of a home, and a computer changes the rest by itself. Programs use 127.0.x.y.
pub fn made_up(key: &[u8], real: IpAddr) -> Ipv4Addr {
    let mut mac =
        Hmac::<Sha256>::new_from_slice(key).expect("any length will do");
    match real.to_canonical() {
        IpAddr::V4(real) => mac.update(&real.octets()),
        IpAddr::V6(real) => mac.update(&real.octets()[..8]),
    }
    let mac = mac.finalize().into_bytes();
    Ipv4Addr::new(127, 1 + mac[0] % 255, mac[1], 1 + mac[2] % 254)
}

#[cfg(test)]
mod tests {
    use tokio::io::duplex;

    use super::*;

    #[test]
    fn a_person_keeps_the_same_made_up_address() {
        let from = |key: &[u8], real: &str| made_up(key, real.parse().unwrap());
        let one = from(b"key", "203.0.113.5");
        // Written down, because a ban has to hold in the next version too.
        assert_eq!(one.to_string(), "127.242.165.137");
        assert_eq!(one, from(b"key", "::ffff:203.0.113.5"));
        assert_ne!(one, from(b"key", "203.0.113.6"));
        assert_ne!(one, from(b"another", "203.0.113.5"));

        let home = from(b"key", "2001:db8:1:2::5");
        assert_eq!(home, from(b"key", "2001:db8:1:2:aaaa:bbbb:cccc:dddd"));
        assert_ne!(home, from(b"key", "2001:db8:1:3::5"));
        for last in 0..=255 {
            let address = from(b"key", &format!("198.51.100.{last}"));
            let [first, second, _, fourth] = address.octets();
            assert!(first == 127 && second != 0, "{address}");
            assert!(fourth != 0 && fourth != 255, "{address}");
        }
    }

    #[test]
    fn one_address_does_not_take_every_place() {
        let here = Mutex::default();
        let take = |real: [u8; 4]| {
            let real = IpAddr::from(real);
            Place::take(&here, real, made_up(b"key", real))
        };
        let mut places: Vec<_> = (0..MOST_FROM_ONE)
            .map(|_| take([203, 0, 113, 5]).unwrap())
            .collect();
        assert!(take([203, 0, 113, 5]).is_none());
        assert!(take([203, 0, 113, 6]).is_some());
        drop(places.pop());
        places.push(take([203, 0, 113, 5]).unwrap());

        places.extend(
            (MOST_FROM_ONE..MOST_AT_ONCE).map(|_| {
                take([127, 0, 0, 1]).expect("a tunnel on this computer")
            }),
        );
        assert!(take([127, 0, 0, 1]).is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn who_stops_reading_is_let_go() {
        let (mut player, to_player) = duplex(4);
        let says = pass_on(&b"hello world"[..], to_player);
        let mut heard = [0; 4];
        let (said, read) = tokio::join!(says, player.read_exact(&mut heard));
        read.unwrap();
        assert_eq!(&heard, b"hell");
        assert!(said.is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn packets_stay_apart_until_nobody_talks() {
        let (inside, mut server) = duplex(1024);
        let (packets, said) = mpsc::channel(PACKETS_WAITING);
        let (hears, mut heard) = mpsc::unbounded_channel();
        let talk = talk(inside, said, |packet| {
            hears.send(packet).unwrap();
            std::future::ready(())
        });
        let server = async {
            for packet in [&b"one"[..], b"", b"three"] {
                packets.try_send(packet.to_vec()).unwrap();
            }
            let mut got = [0; 14];
            server.read_exact(&mut got).await.unwrap();
            assert_eq!(&got, b"\0\x03one\0\0\0\x05three");
            server
                .write_all(b"\0\x04back\0\0\0\x05again")
                .await
                .unwrap();
            for packet in [&b"back"[..], b"", b"again"] {
                assert_eq!(heard.recv().await.unwrap(), packet);
            }
        };
        let (ended, ()) = tokio::join!(talk, server);
        ended.unwrap();
    }
}
