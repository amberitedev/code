//! Asks any server how it is doing, as the server list in the game does. Nobody has to run it or know
//! its token.

use std::{io, time::Duration};

use rsfx::clock;
use serde::Deserialize;
use serde_json::value::{RawValue, to_raw_value};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::Instant,
};

/// The most letters that Minecraft puts in a text. A server can claim any length, and we make room
/// for it before we read it.
const MOST_LETTERS: usize = 32_767;

const STATUS: i32 = 0;
const PING: i32 = 1;

/// Why there is no status.
#[derive(Debug, thiserror::Error)]
pub enum PingError {
    #[error("could not connect to the server")]
    Unreachable(#[source] io::Error),
    #[error("the connection to the server broke")]
    Broken(#[from] io::Error),
    #[error("the server did not answer in time")]
    TimedOut,
    /// Something else listens there, or a Minecraft that this protocol is not for.
    #[error("not the answer of a Minecraft server: {0}")]
    NotMinecraft(&'static str),
    #[error("the server's status makes no sense")]
    BadStatus(#[from] serde_json::Error),
}

type Result<T, E = PingError> = std::result::Result<T, E>;

/// What a server tells about itself. It can leave out any of it, and lie.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// The message of the day as the server sent it, in JSON: a text, or one of Minecraft's text
    /// components.
    pub description: Option<Box<RawValue>>,
    pub players: Option<Online>,
    pub version: Option<Version>,
    /// A PNG in a `data:` URL.
    pub favicon: Option<String>,
    #[serde(default)]
    pub enforces_secure_chat: bool,
    /// How long one message there and back took. Servers before 1.7 do not answer that.
    #[serde(skip)]
    pub ping: Option<Duration>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Online {
    pub max: i32,
    pub online: i32,
    /// Some of them, when the server wants to tell.
    #[serde(default)]
    pub sample: Vec<Player>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Player {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Version {
    pub name: String,
    pub protocol: i32,
}

/// A question to the server at an address.
#[derive(Clone, Debug)]
pub struct Ping {
    address: (String, u16),
    called: (String, u16),
    protocol: Option<u32>,
    before_1_7: bool,
    timeout: Duration,
}

impl Ping {
    pub fn new(host: impl Into<String>, port: u16) -> Self {
        let address = (host.into(), port);
        Self {
            called: address.clone(),
            address,
            protocol: None,
            before_1_7: false,
            timeout: Duration::from_secs(5),
        }
    }

    /// The address that the player typed, when you looked up yourself where that leads. The server
    /// gets to know it, as one address can have several servers behind it.
    #[must_use]
    pub fn called(mut self, host: impl Into<String>, port: u16) -> Self {
        self.called = (host.into(), port);
        self
    }

    /// The protocol version of the game that asks. Some servers show each version something else.
    #[must_use]
    pub fn protocol(mut self, version: u32) -> Self {
        self.protocol = Some(version);
        self.before_1_7 = false;
        self
    }

    /// Asks as a game before 1.7 does, with its protocol version. Older servers know nothing else.
    #[must_use]
    pub fn protocol_before_1_7(mut self, version: u8) -> Self {
        self.protocol = Some(version.into());
        self.before_1_7 = true;
        self
    }

    /// For all of it together. 5 seconds if you say nothing. When only the time of a message is
    /// missing by then, you get the status without it.
    #[must_use]
    pub fn timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    pub async fn send(&self) -> Result<Status> {
        let started = Instant::now();
        let asks = async {
            let (host, port) = &self.address;
            let mut stream = TcpStream::connect((host.as_str(), *port))
                .await
                .map_err(PingError::Unreachable)?;
            stream.set_nodelay(true)?;
            let status = if self.before_1_7 {
                self.ask_before_1_7(&mut stream).await?
            } else {
                self.ask(&mut stream).await?
            };
            Ok::<_, PingError>((status, stream))
        };
        let (mut status, mut stream) = clock::timeout(self.timeout, asks)
            .await
            .map_err(|_| PingError::TimedOut)??;
        if !self.before_1_7 {
            // Some servers hang up here, or say nothing more.
            let left = self.timeout.saturating_sub(started.elapsed());
            let timed = clock::timeout(left, time(&mut stream)).await;
            status.ping = timed.ok().and_then(Result::ok);
        }
        Ok(status)
    }

    async fn ask(&self, stream: &mut TcpStream) -> Result<Status> {
        let (host, port) = &self.called;
        let mut hello = Vec::new();
        // -1 for a game that has not decided yet.
        put_number(&mut hello, self.protocol.map_or(-1, u32::cast_signed));
        put_number(&mut hello, length(host.len())?);
        hello.extend(host.as_bytes());
        hello.extend(port.to_be_bytes());
        // It wants the status, not to join.
        put_number(&mut hello, 1);
        let mut packets = packet(STATUS, &hello)?;
        packets.extend(packet(STATUS, &[])?);
        stream.write_all(&packets).await?;

        let answer = receive(stream, STATUS).await?;
        let mut answer = answer.as_slice();
        let length = usize::try_from(number(&mut answer).await?).ok();
        let json = length.and_then(|length| answer.get(..length));
        let json = json.ok_or(PingError::NotMinecraft("half a status"))?;
        Ok(serde_json::from_slice(json)?)
    }

    /// Servers before 1.7 answer with texts between marks, and those before 1.4 only with three.
    async fn ask_before_1_7(&self, stream: &mut TcpStream) -> Result<Status> {
        // That of 1.6.2.
        let protocol = self.protocol.unwrap_or(74);
        let mut ask = vec![0xfe];
        if protocol >= 47 {
            ask.push(0x01);
        }
        if protocol >= 73 {
            let (host, port) = &self.called;
            let mut hello = vec![protocol.to_le_bytes()[0]];
            put_utf16(&mut hello, host)?;
            hello.extend(u32::from(*port).to_be_bytes());
            ask.push(0xfa);
            put_utf16(&mut ask, "MC|PingHost")?;
            ask.extend(short(hello.len())?.to_be_bytes());
            ask.extend(hello);
        }
        stream.write_all(&ask).await?;

        if stream.read_u8().await? != 0xff {
            return Err(PingError::NotMinecraft("another packet"));
        }
        let letters = usize::from(stream.read_u16().await?);
        if letters > MOST_LETTERS {
            return Err(PingError::NotMinecraft("too long"));
        }
        let mut text = vec![0; letters * 2];
        stream.read_exact(&mut text).await?;
        let text: Vec<u16> = text
            .chunks_exact(2)
            .map(|letter| u16::from_be_bytes([letter[0], letter[1]]))
            .collect();
        let text = String::from_utf16_lossy(&text);

        let (mut parts, version) = match text.strip_prefix("§1\0") {
            Some(rest) => {
                let mut parts =
                    rest.split('\0').collect::<Vec<_>>().into_iter();
                let protocol = parts.next().and_then(|part| part.parse().ok());
                let version = Version {
                    protocol: protocol.unwrap_or(0),
                    name: parts.next().unwrap_or_default().to_owned(),
                };
                (parts, Some(version))
            }
            None => (text.split('§').collect::<Vec<_>>().into_iter(), None),
        };
        let description = parts.next().map(to_raw_value).transpose()?;
        let mut count = || {
            parts
                .next()
                .and_then(|part| part.parse().ok())
                .unwrap_or(-1)
        };
        Ok(Status {
            description,
            players: Some(Online {
                online: count(),
                max: count(),
                sample: Vec::new(),
            }),
            version,
            favicon: None,
            enforces_secure_chat: false,
            ping: None,
        })
    }
}

async fn time(stream: &mut TcpStream) -> Result<Duration> {
    let sent = Instant::now();
    // The server sends back whatever this is.
    let ours = *b"how long";
    stream.write_all(&packet(PING, &ours)?).await?;
    if receive(stream, PING).await? != ours {
        return Err(PingError::NotMinecraft("the answer to another ping"));
    }
    Ok(sent.elapsed())
}

/// A length, then what that is the length of: which packet it is, and its content.
fn packet(id: i32, content: &[u8]) -> Result<Vec<u8>> {
    let mut packet = Vec::new();
    put_number(&mut packet, length(content.len() + 1)?);
    put_number(&mut packet, id);
    packet.extend(content);
    Ok(packet)
}

async fn receive(stream: &mut TcpStream, id: i32) -> Result<Vec<u8>> {
    // Letters take up to 3 bytes, and the two numbers before them at most 5 each.
    let most = MOST_LETTERS * 3 + 10;
    let length = usize::try_from(number(stream).await?)
        .ok()
        .filter(|length| (1..=most).contains(length))
        .ok_or(PingError::NotMinecraft("no packet is that long"))?;
    // Every id we use is one byte.
    if i32::from(stream.read_u8().await?) != id {
        return Err(PingError::NotMinecraft("another packet"));
    }
    let mut content = vec![0; length - 1];
    stream.read_exact(&mut content).await?;
    Ok(content)
}

/// Minecraft writes numbers 7 bits at a time, the lowest first. The highest bit says that there is
/// more.
fn put_number(out: &mut Vec<u8>, number: i32) {
    let mut left = number.cast_unsigned();
    while left >= 0x80 {
        out.push(left as u8 | 0x80);
        left >>= 7;
    }
    out.push(left as u8);
}

async fn number(from: &mut (impl AsyncRead + Unpin)) -> Result<i32> {
    let mut number = 0;
    for shift in (0..32).step_by(7) {
        let byte = from.read_u8().await?;
        number |= u32::from(byte & 0x7f) << shift;
        if byte < 0x80 {
            return Ok(number.cast_signed());
        }
    }
    Err(PingError::NotMinecraft("no number is that long"))
}

fn put_utf16(out: &mut Vec<u8>, text: &str) -> Result<()> {
    out.extend(short(text.encode_utf16().count())?.to_be_bytes());
    out.extend(text.encode_utf16().flat_map(u16::to_be_bytes));
    Ok(())
}

fn length(length: usize) -> Result<i32> {
    Ok(length.try_into().map_err(io::Error::other)?)
}

fn short(length: usize) -> Result<u16> {
    Ok(length.try_into().map_err(io::Error::other)?)
}

#[cfg(test)]
mod tests {
    use tokio::net::TcpListener;

    use super::*;

    const STATUS_JSON: &str = r#"{
        "description": {"text": "Hi", "extra": [ "!" ]},
        "players": {"max": 20, "online": 1, "sample": [{"id": "a-b", "name": "Steve"}]},
        "version": {"name": "1.21.1", "protocol": 767},
        "favicon": "data:image/png;base64,AAAA",
        "enforcesSecureChat": true,
        "modded": "more than we know"
    }"#;

    /// Something that answers one connection with `answer`, once it has read `asked` bytes.
    async fn fake(
        asked: usize,
        answer: Vec<u8>,
    ) -> (Ping, impl Future<Output = (Vec<u8>, TcpStream)>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let serves = async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut heard = vec![0; asked];
            stream.read_exact(&mut heard).await.unwrap();
            stream.write_all(&answer).await.unwrap();
            (heard, stream)
        };
        (Ping::new("127.0.0.1", port), serves)
    }

    fn status_packet(json: &str) -> Vec<u8> {
        let mut content = Vec::new();
        put_number(&mut content, length(json.len()).unwrap());
        content.extend(json.as_bytes());
        packet(STATUS, &content).unwrap()
    }

    /// What a server gets that is asked as `play.test:25565`, by version 767.
    const ASKED: &[u8] = b"\x10\x00\xff\x05\x09play.test\x63\xdd\x01\x01\x00";

    /// How long that is without the version and with our own address.
    const ASKED_PLAIN: usize = 22;

    #[tokio::test]
    async fn a_server_tells_about_itself() {
        let (ping, serves) =
            fake(ASKED.len(), status_packet(STATUS_JSON)).await;
        let ping = ping.called("play.test", 25565).protocol(767);
        let serves = async {
            let (heard, mut stream) = serves.await;
            assert_eq!(heard, ASKED);
            let mut asked = [0; 10];
            stream.read_exact(&mut asked).await.unwrap();
            assert_eq!(asked[..2], [9, 1]);
            stream.write_all(&asked).await.unwrap();
        };
        let (status, ()) = tokio::join!(ping.send(), serves);
        let status = status.unwrap();
        // As it was sent, as only the one who shows it knows every kind of text.
        assert_eq!(
            status.description.unwrap().get(),
            r#"{"text": "Hi", "extra": [ "!" ]}"#
        );
        let players = status.players.unwrap();
        assert_eq!((players.online, players.max), (1, 20));
        assert_eq!(players.sample[0].name, "Steve");
        assert_eq!(status.version.unwrap().protocol, 767);
        assert_eq!(status.favicon.unwrap(), "data:image/png;base64,AAAA");
        assert!(status.enforces_secure_chat);
        assert!(status.ping.is_some());
    }

    #[tokio::test]
    async fn a_server_that_says_no_more_still_has_a_status() {
        for hangs_up in [true, false] {
            let (ping, serves) = fake(ASKED_PLAIN, status_packet("{}")).await;
            let ping = ping.timeout(Duration::from_millis(300));
            let serves = async {
                let (_, stream) = serves.await;
                (!hangs_up).then_some(stream)
            };
            let (status, _stream) = tokio::join!(ping.send(), serves);
            let status = status.unwrap();
            assert!(status.ping.is_none() && status.players.is_none());
        }
    }

    fn before_1_7(text: &str) -> Vec<u8> {
        let mut answer = vec![0xff];
        put_utf16(&mut answer, text).unwrap();
        answer
    }

    #[tokio::test]
    async fn servers_before_1_7_are_asked_their_own_way() {
        let mut asked = b"\xfe\x01\xfa".to_vec();
        put_utf16(&mut asked, "MC|PingHost").unwrap();
        asked.extend([0, 25, 78]);
        put_utf16(&mut asked, "play.test").unwrap();
        asked.extend(25565_u32.to_be_bytes());
        let answer = before_1_7("§1\x0078\x001.6.4\x00Hi \"you\"\x003\x0020");
        let (ping, serves) = fake(asked.len(), answer).await;
        let ping = ping.called("play.test", 25565).protocol_before_1_7(78);
        let (status, (heard, _stream)) = tokio::join!(ping.send(), serves);
        assert_eq!(heard, asked);
        let status = status.unwrap();
        assert_eq!(status.description.unwrap().get(), r#""Hi \"you\"""#);
        let players = status.players.unwrap();
        assert_eq!((players.online, players.max), (3, 20));
        let version = status.version.unwrap();
        assert_eq!((&*version.name, version.protocol), ("1.6.4", 78));

        // Before 1.4 it does not say which version it is.
        let (ping, serves) = fake(1, before_1_7("Hi§3§20")).await;
        let ping = ping.protocol_before_1_7(39);
        let (status, (heard, _stream)) = tokio::join!(ping.send(), serves);
        assert_eq!(heard, [0xfe]);
        let status = status.unwrap();
        assert!(status.version.is_none());
        assert_eq!(status.description.unwrap().get(), r#""Hi""#);
        assert_eq!(status.players.unwrap().max, 20);
    }

    #[tokio::test]
    async fn anything_can_answer() {
        let mut half = status_packet("{}");
        half[2] = 100;
        let answers: [&[u8]; 7] = [
            b"HTTP/1.1 400 Bad Request\r\n\r\n",
            // 2 GB, less than nothing, and a number that never ends.
            b"\xff\xff\xff\xff\x07",
            b"\xff\xff\xff\xff\x0f",
            b"\xff\xff\xff\xff\xff\xff\xff",
            b"\x00",
            &packet(PING, b"12345678").unwrap(),
            &half,
        ];
        for answer in answers {
            let (ping, serves) = fake(ASKED_PLAIN, answer.to_vec()).await;
            let (status, _) = tokio::join!(ping.send(), serves);
            let error = status.unwrap_err();
            assert!(
                matches!(error, PingError::NotMinecraft(_)),
                "{answer:?}: {error:?}"
            );
        }

        let (ping, serves) =
            fake(ASKED_PLAIN, status_packet("{\"players\": 1}")).await;
        let (status, _) = tokio::join!(ping.send(), serves);
        assert!(matches!(status, Err(PingError::BadStatus(_))));

        let (ping, serves) = fake(ASKED_PLAIN, vec![3]).await;
        let hangs_up = async { drop(serves.await) };
        let (status, ()) = tokio::join!(ping.send(), hangs_up);
        assert!(matches!(status, Err(PingError::Broken(_))));
    }

    #[tokio::test]
    async fn nobody_may_answer() {
        let (ping, serves) = fake(ASKED_PLAIN, Vec::new()).await;
        let ping = ping.timeout(Duration::from_millis(100));
        let (status, _) = tokio::join!(ping.send(), serves);
        assert!(matches!(status, Err(PingError::TimedOut)));

        let (ping, serves) = fake(0, Vec::new()).await;
        drop(serves);
        let status = ping.send().await;
        assert!(matches!(status, Err(PingError::Unreachable(_))));
    }
}
