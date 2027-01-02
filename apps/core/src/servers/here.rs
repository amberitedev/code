//! Lets players on this computer join a server on Windows.
//!
//! Windows lets no program on the same computer connect to one in a sandbox, except from another
//! sandbox. So Core listens on 127.0.0.1 and brings everybody in who connects there, a tunnel
//! included. From elsewhere they connect to Minecraft itself.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    io,
    net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4},
    path::{Path, PathBuf},
    sync::{Arc, MutexGuard},
    time::Duration,
};

use color_eyre::eyre::{Result, eyre};
use copal_run::{Output, Server};
use copal_sandbox::{KeptPorts, PortTaken, take_tcp, take_udp};
use ring::rand::{SecureRandom, SystemRandom};
use tokio::{
    net::{TcpListener, TcpSocket, TcpStream, UdpSocket},
    task::JoinSet,
};
use tracing::{debug, warn};

use super::{
    ServerError, Servers,
    java::FROM_CORE,
    ports, properties,
    server_rows::{self, ServerRow},
};

/// Leads to a Minecraft that listens on every address, where 127.0.0.1 leads to Core.
pub const MINECRAFT: Ipv4Addr = Ipv4Addr::new(127, 0, 0, 2);
/// How long until Core tries again what did not work.
const AGAIN_AFTER: Duration = Duration::from_secs(1);

/// Where Minecraft listens for Core, from the `server-ip` in the server folder `dir`. `None` when it
/// only listens on an address of a network, which Core cannot reach either.
pub fn reached_at(dir: &Path) -> Option<Ipv4Addr> {
    let ip = properties::read(dir).ok()?.remove("server-ip");
    let ip = ip.as_deref().unwrap_or_default().trim();
    if ip.is_empty() {
        return Some(MINECRAFT);
    }
    match ip.parse::<IpAddr>().ok()? {
        ip if ip.is_unspecified() => Some(MINECRAFT),
        IpAddr::V4(ip) if ip.is_loopback() => Some(ip),
        _ => None,
    }
}

fn port_taken(PortTaken(at): PortTaken, game: u16) -> ServerError {
    let instead = if at.port() == game {
        "give this server another port"
    } else {
        "choose another port for its rcon, query or voice chat in the server's files"
    };
    ServerError::StartFailed(format!(
        "Another program has port {} at {}, or Windows keeps it for itself. End that program, or {instead}",
        at.port(),
        at.ip()
    ))
}

/// What the made-up addresses of a server's players come from, so that a ban holds. The server cannot
/// read it.
pub fn key(file: &Path) -> io::Result<[u8; 32]> {
    if let Ok(Ok(key)) = std::fs::read(file).map(<[u8; 32]>::try_from) {
        return Ok(key);
    }
    let mut key = [0; 32];
    SystemRandom::new()
        .fill(&mut key)
        .map_err(|_| io::Error::other("no random numbers"))?;
    crate::util::write_private(file, &key, |_| Ok(()))?;
    Ok(key)
}

/// A running server that Core lets players in to.
#[derive(Clone)]
pub struct Door {
    pub id: String,
    pub java: Arc<Server>,
    /// Where its Minecraft listens.
    pub at: Ipv4Addr,
    pub key: [u8; 32],
    /// What the server prints into.
    pub run_folder: PathBuf,
}

/// The ports of a [`Door`] at 127.0.0.1, which Core takes before Java starts. Otherwise another server
/// can take them while this one is stopped, and get who joins at `localhost`.
#[derive(Default)]
pub struct Doorway {
    game: Option<TcpSocket>,
    udp: BTreeMap<u16, std::net::UdpSocket>,
}

impl Door {
    /// Bring players in on `game`, and everybody who sends something to one of the ports `udp`, until
    /// the result is dropped.
    pub fn open(
        self,
        game: u16,
        udp: impl IntoIterator<Item = u16>,
        mut doorway: Doorway,
    ) -> JoinSet<()> {
        let mut open = JoinSet::new();
        for port in udp {
            let socket = doorway.udp.remove(&port);
            open.spawn(self.clone().udp(port, socket));
        }
        open.spawn(self.tcp(game, doorway.game));
        open
    }

    async fn tcp(self, port: u16, taken: Option<TcpSocket>) {
        let door = Arc::new(self);
        let listener = match taken.map(|taken| taken.listen(1024)) {
            Some(Ok(listener)) => listener,
            _ => {
                door.listens(port, || {
                    TcpListener::bind((Ipv4Addr::LOCALHOST, port))
                })
                .await
            }
        };
        let mut players = JoinSet::new();
        loop {
            tokio::select! {
                player = listener.accept() => match player {
                    Ok((player, from)) => {
                        players.spawn(
                            Arc::clone(&door).player(player, from.ip(), port),
                        );
                    }
                    Err(error) => {
                        debug!(server = %door.id, %error, "could not take a player");
                        tokio::time::sleep(AGAIN_AFTER).await;
                    }
                },
                Some(_) = players.join_next(), if !players.is_empty() => {}
            }
        }
    }

    async fn player(
        self: Arc<Self>,
        player: TcpStream,
        from: IpAddr,
        port: u16,
    ) {
        let _ = player.set_nodelay(true);
        let minecraft = SocketAddrV4::new(self.at, port);
        if let Err(error) =
            self.java.bring_in(player, from, minecraft, &self.key).await
        {
            debug!(server = %self.id, %error, "a player's connection ended");
        }
    }

    async fn udp(self, port: u16, taken: Option<std::net::UdpSocket>) {
        let taken = taken.map(|taken| {
            taken.set_nonblocking(true)?;
            UdpSocket::from_std(taken)
        });
        let socket = match taken {
            Some(Ok(socket)) => socket,
            _ => {
                self.listens(port, || {
                    UdpSocket::bind((Ipv4Addr::LOCALHOST, port))
                })
                .await
            }
        };
        let minecraft = SocketAddrV4::new(self.at, port);
        loop {
            let Err(error) =
                self.java.relay_udp(&socket, minecraft, &self.key).await;
            debug!(server = %self.id, %error, "lost the connection with the server");
            tokio::time::sleep(AGAIN_AFTER).await;
        }
    }

    /// Waits until no other program has the port.
    async fn listens<T, F: Future<Output = io::Result<T>>>(
        &self,
        port: u16,
        bind: impl Fn() -> F,
    ) -> T {
        let mut told = false;
        loop {
            match bind().await {
                Ok(listener) => return listener,
                Err(error) if !told => {
                    told = true;
                    warn!(server = %self.id, port, %error, "nobody on this computer can join: 127.0.0.1 has no place for the server");
                    let line = format!(
                        "{FROM_CORE}Something else has port {port} at 127.0.0.1, so who joins this server at localhost ends up there. End it, and localhost works again."
                    );
                    if let Err(error) =
                        Output::add(&self.run_folder, &line).await
                    {
                        debug!(server = %self.id, %error, "could not write to the console");
                    }
                }
                Err(_) => {}
            }
            tokio::time::sleep(AGAIN_AFTER).await;
        }
    }
}

/// Whether Core takes `port` for a server. A mod writes the files it is from.
fn may_have(port: u16, claimed: &BTreeSet<u16>) -> bool {
    port >= 1024 && !claimed.contains(&port)
}

impl Servers {
    /// Let players on this computer join the server `id`, until the result is dropped. Nobody can
    /// when it says why in the log.
    pub(super) async fn open_door(
        &self,
        id: &str,
        java: &Arc<Server>,
    ) -> JoinSet<()> {
        self.door(id, java).await.unwrap_or_else(|error| {
            warn!(server = %id, "nobody on this computer can join the server: {error:#}");
            JoinSet::new()
        })
    }

    /// Keeps the ports of `server`, whose files are ready for its start, where it will listen on every
    /// address.
    pub(super) async fn keep_ports(
        &self,
        server: &ServerRow,
    ) -> Result<KeptPorts, ServerError> {
        let dir = self.paths.server(&server.id);
        let game = u16::try_from(server.port).map_err(|error| eyre!(error))?;
        let claimed = self.claimed_ports(&server.id).await?;
        let (mut tcp, mut udp) = ports::everywhere(&dir, game);
        tcp.retain(|port| *port == game || may_have(*port, &claimed));
        udp.retain(|port| may_have(*port, &claimed));
        KeptPorts::keep(&tcp, &udp, self.local_only.is_none())
            .await
            .map_err(|taken| port_taken(taken, game))
    }

    async fn door(&self, id: &str, java: &Arc<Server>) -> Result<JoinSet<()>> {
        let dir = self.paths.server(id);
        let at = reached_at(&dir).ok_or_else(|| {
            eyre!("its server-ip is not an address of this computer alone")
        })?;
        let row = server_rows::get(&self.db, &self.engine, id)
            .await?
            .ok_or_else(|| eyre!("it is gone"))?;
        let game = u16::try_from(row.port)?;
        let doorway = self.doorways().remove(id);
        let udp = match &doorway {
            // Without those that the door of another server had first.
            Some(doorway) => doorway.udp.keys().copied().collect(),
            None => self.door_udp(id, &dir, game).await?,
        };
        let door = Door {
            id: id.to_owned(),
            java: Arc::clone(java),
            at,
            key: key(&self.paths.relay_key(id))?,
            run_folder: self.paths.minecraft(id),
        };
        Ok(door.open(game, udp, doorway.unwrap_or_default()))
    }

    /// The UDP ports that the server `id` has a door for.
    async fn door_udp(
        &self,
        id: &str,
        dir: &Path,
        game: u16,
    ) -> Result<BTreeSet<u16>> {
        let claimed = self.claimed_ports(id).await?;
        let udp = [ports::voice(dir, game), ports::query(dir)];
        Ok(udp
            .into_iter()
            .flatten()
            .filter(|port| may_have(*port, &claimed))
            .chain([game])
            .collect())
    }

    /// Takes what the door of `server` needs, whose files are ready for its start.
    pub(super) async fn take_doorway(
        &self,
        server: &ServerRow,
    ) -> Result<Doorway, ServerError> {
        let dir = self.paths.server(&server.id);
        if reached_at(&dir).is_none() {
            return Ok(Doorway::default());
        }
        let here = |port| SocketAddr::from((Ipv4Addr::LOCALHOST, port));
        let game = u16::try_from(server.port).map_err(|error| eyre!(error))?;
        let taken = |taken| port_taken(taken, game);
        let mut doorway = Doorway {
            game: take_tcp(here(game)).await.map_err(taken)?,
            udp: BTreeMap::new(),
        };
        for port in self.door_udp(&server.id, &dir, game).await? {
            let socket = take_udp(here(port)).await.map_err(taken)?;
            doorway.udp.extend(socket.map(|socket| (port, socket)));
        }
        Ok(doorway)
    }

    /// Of the servers that start and are not ready yet.
    pub(super) fn doorways(&self) -> MutexGuard<'_, HashMap<String, Doorway>> {
        self.doorways.lock().expect("not poisoned")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn minecraft_is_reached_where_it_listens() {
        let dir = tempfile::tempdir().unwrap();
        let at = |ip: &str| {
            std::fs::write(
                dir.path().join("server.properties"),
                format!("server-ip={ip}\n"),
            )
            .unwrap();
            reached_at(dir.path())
        };
        assert_eq!(at(""), Some(MINECRAFT));
        assert_eq!(at("0.0.0.0"), Some(MINECRAFT));
        assert_eq!(at("::"), Some(MINECRAFT));
        assert_eq!(at("127.0.0.9"), Some(Ipv4Addr::new(127, 0, 0, 9)));
        assert_eq!(at("192.168.1.5"), None);
    }

    #[test]
    fn a_server_keeps_its_key() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("relay-key");
        let made = key(&file).unwrap();
        assert_eq!(key(&file).unwrap(), made);
        assert_ne!(made, [0; 32]);
    }
}
