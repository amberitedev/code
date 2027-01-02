//! The ports that servers listen on, besides the one for Minecraft.
//!
//! Every server runs as Core's account, and macOS lets programs of one account share a port: the one
//! with the more exact address gets the visitors. So a server may not listen on what belongs to Core
//! or to another server.

use std::{
    collections::{BTreeMap, BTreeSet},
    io::{self, Read},
    path::Path,
};

use color_eyre::eyre::Result;
use copal_files::Folder;

use super::{Servers, launch, properties, server_rows};
use crate::network::firewall::SERVER_PORTS;

/// Simple Voice Chat's, when its file does not name one.
const VOICE_PORT: u16 = 24454;

/// The port of Simple Voice Chat in the server folder `dir`, if it is there. Over UDP.
pub fn voice(dir: &Path, game: u16) -> Option<u16> {
    voice_port(&voice_settings(dir)?, game)
}

fn voice_settings(dir: &Path) -> Option<BTreeMap<String, String>> {
    let folder = Folder::open(dir).ok()?;
    let text = [
        "config/voicechat/voicechat-server.properties",
        "plugins/voicechat/voicechat-server.properties",
    ]
    .iter()
    .find_map(|file| read(&folder, file).ok().flatten())?;
    Some(properties::values(&text))
}

fn voice_port(settings: &BTreeMap<String, String>, game: u16) -> Option<u16> {
    let port = settings
        .get("port")
        .and_then(|port| port.parse::<i32>().ok());
    match port {
        None => Some(VOICE_PORT),
        // The same as Minecraft.
        Some(-1) => Some(game),
        Some(port) => u16::try_from(port).ok().filter(|port| *port != 0),
    }
}

/// Where the server in `dir` listens on every address: over TCP, and over UDP.
#[cfg(windows)]
pub fn everywhere(dir: &Path, game: u16) -> (BTreeSet<u16>, BTreeSet<u16>) {
    let is_everywhere = |ip: &str| {
        ip.parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_unspecified())
    };
    let server_ip = properties::read(dir)
        .ok()
        .and_then(|mut all| all.remove("server-ip"))
        .unwrap_or_default();
    let server_ip = server_ip.trim();
    let server = server_ip.is_empty() || is_everywhere(server_ip);
    let voice = voice_settings(dir).filter(|settings| {
        match settings.get("bind_address").map_or("", |ip| ip.trim()) {
            // The same as Minecraft.
            "" => server,
            ip => ip == "*" || is_everywhere(ip),
        }
    });
    let voice = voice.and_then(|settings| voice_port(&settings, game));
    let query = server.then(|| query(dir)).flatten();
    let rcon = server.then(|| rcon(dir)).flatten();
    (
        server.then_some(game).into_iter().chain(rcon).collect(),
        [voice, query].into_iter().flatten().collect(),
    )
}

/// Written by mods, so at most 1 MB of it.
fn read(folder: &Folder, file: &str) -> io::Result<Option<String>> {
    let Some(file) = folder.open_file(file)? else {
        return Ok(None);
    };
    let mut bytes = Vec::new();
    file.take(1024 * 1024).read_to_end(&mut bytes)?;
    Ok(Some(launch::server_file_text(bytes)))
}

/// The port that `server.properties` in the server folder `dir` names in `port`, if it turns that on with
/// `enabled`.
fn turned_on(dir: &Path, enabled: &str, port: &str) -> Option<u16> {
    let properties = properties::read(dir).ok()?;
    (properties.get(enabled)?.trim() == "true")
        .then(|| properties.get(port)?.trim().parse().ok())?
}

/// Where the server in `dir` tells other programs about itself. Over UDP.
pub fn query(dir: &Path) -> Option<u16> {
    turned_on(dir, "enable-query", "query.port")
}

/// Where the server in `dir` takes commands from other programs. Over TCP.
fn rcon(dir: &Path) -> Option<u16> {
    turned_on(dir, "enable-rcon", "rcon.port")
}

/// What the files in the server folder `dir` have it listen on, besides `game`.
fn extra(dir: &Path, game: u16) -> BTreeSet<u16> {
    [rcon(dir), query(dir), voice(dir, game)]
        .into_iter()
        .flatten()
        .filter(|port| *port != game)
        .collect()
}

/// What a server on `game` may not listen on. `extra` is what else it has, `claimed` what Core and the
/// other servers have, `running` what else those that run have, and `stopped` those that don't.
fn closed(
    game: u16,
    extra: &BTreeSet<u16>,
    claimed: &BTreeSet<u16>,
    running: &BTreeSet<u16>,
    stopped: &BTreeSet<u16>,
) -> BTreeSet<u16> {
    // A server that is made or started while this one runs gets one of these.
    let mut closed: BTreeSet<u16> = SERVER_PORTS
        .chain(stopped.iter().copied())
        .filter(|port| !extra.contains(port))
        .collect();
    closed.extend(claimed);
    closed.extend(running);
    closed.remove(&game);
    closed
}

impl Servers {
    /// Core's port, and the one for Minecraft of every server but `id`.
    pub(super) async fn claimed_ports(
        &self,
        id: &str,
    ) -> Result<BTreeSet<u16>> {
        let servers = server_rows::list(&self.db, &self.engine).await?;
        Ok(servers
            .iter()
            .filter(|server| server.id != id)
            .filter_map(|server| u16::try_from(server.port).ok())
            .chain([self.core_port])
            .collect())
    }

    /// What the files of all servers have them listen on, besides the ports for Minecraft.
    pub(super) async fn extra_ports(&self) -> Result<BTreeSet<u16>> {
        let servers = server_rows::list(&self.db, &self.engine).await?;
        Ok(servers
            .iter()
            .filter_map(|server| {
                let game = u16::try_from(server.port).ok()?;
                Some(extra(&self.paths.server(&server.id), game))
            })
            .flatten()
            .collect())
    }

    /// Every port that the server `id` may not listen on, as it starts.
    pub(super) async fn closed_ports(&self, id: &str) -> Result<BTreeSet<u16>> {
        let servers = server_rows::list(&self.db, &self.engine).await?;
        let live: Vec<String> = self.live().keys().cloned().collect();
        let claimed = self.claimed_ports(id).await?;
        let mut running = BTreeSet::new();
        let mut stopped = BTreeSet::new();
        let mut own = (0, BTreeSet::new());
        for server in servers {
            let Ok(game) = u16::try_from(server.port) else {
                continue;
            };
            let extra = || extra(&self.paths.server(&server.id), game);
            if server.id == id {
                own = (game, extra());
                continue;
            }
            if live.contains(&server.id) {
                running.extend(extra());
            } else {
                stopped.extend(extra());
            }
        }
        Ok(closed(own.0, &own.1, &claimed, &running, &stopped))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ports<const N: usize>(ports: [u16; N]) -> BTreeSet<u16> {
        BTreeSet::from(ports)
    }

    #[test]
    fn a_server_listens_on_its_own_ports_and_nobody_elses() {
        let closed = closed(
            25565,
            &ports([25575, 25566, 24454]),
            &ports([16662, 25566]),
            &ports([24454]),
            &ports([25575, 25580, 8100]),
        );
        // Its own, and its remote console, which a stopped server has too.
        assert!(!closed.contains(&25565) && !closed.contains(&25575));
        // Core's, another server's, one for a server to come, a voice chat that runs already, and what a
        // stopped server has.
        for port in [16662, 25566, 25570, 24454, 8100] {
            assert!(closed.contains(&port), "{port}");
        }
        assert!(!closed.contains(&8123));
    }

    #[cfg(windows)]
    #[test]
    fn ports_at_one_address_are_not_everywhere() {
        let dir = tempfile::tempdir().unwrap();
        let voice = dir.path().join("config/voicechat");
        std::fs::create_dir_all(&voice).unwrap();
        for (server_ip, voice_ip, tcp, udp) in [
            ("", "", vec![25565, 25575], vec![24454, 25570]),
            ("0.0.0.0", "", vec![25565, 25575], vec![24454, 25570]),
            ("127.0.0.2", "", vec![], vec![]),
            ("127.0.0.2", "*", vec![], vec![24454]),
            ("", "192.168.1.5", vec![25565, 25575], vec![25570]),
        ] {
            let properties = format!(
                "server-ip={server_ip}\nenable-query=true\nquery.port=25570\nenable-rcon=true\nrcon.port=25575\n"
            );
            std::fs::write(dir.path().join("server.properties"), properties)
                .unwrap();
            std::fs::write(
                voice.join("voicechat-server.properties"),
                format!("port=24454\nbind_address={voice_ip}\n"),
            )
            .unwrap();
            assert_eq!(
                everywhere(dir.path(), 25565),
                (tcp.into_iter().collect(), udp.into_iter().collect()),
                "{server_ip} {voice_ip}"
            );
        }
    }

    #[test]
    fn the_extra_ports_come_from_the_servers_files() {
        let dir = tempfile::tempdir().unwrap();
        let write = |file: &str, text: &str| {
            let file = dir.path().join(file);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, text).unwrap();
        };
        assert!(extra(dir.path(), 25565).is_empty());
        write(
            "server.properties",
            "enable-rcon=true\nrcon.port=25575\nenable-query=false\nquery.port=25580\n",
        );
        assert_eq!(extra(dir.path(), 25565), ports([25575]));
        let voice_file = "config/voicechat/voicechat-server.properties";
        write(voice_file, "#Simple Voice Chat\n");
        assert_eq!(voice(dir.path(), 25565), Some(VOICE_PORT));
        write(voice_file, "port=-1\n");
        assert_eq!(voice(dir.path(), 25565), Some(25565));
        write(voice_file, "port = 30000\n");
        assert_eq!(extra(dir.path(), 25565), ports([25575, 30000]));
    }
}
