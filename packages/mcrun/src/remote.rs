//! RCON, plus packet types of our own from 100 up. `Remote.java` is the other end.

use std::{io, net::Ipv4Addr, time::Duration};

use rsfx::clock;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::TcpStream,
};

const ANSWER: i32 = 0;
const COMMAND: i32 = 2;
const LOGIN: i32 = 3;
const STATE: i32 = 100;
const STOP: i32 = 101;
const FAILED: i32 = 102;
const STATS: i32 = 103;
const PAUSE_SAVING: i32 = 104;
const RESUME_SAVING: i32 = 105;
const STACK_TRACE: i32 = 106;

/// For what is answered at once, no matter how busy Minecraft is.
const SOON: Option<Duration> = Some(Duration::from_secs(5));

/// Why a running server did not answer.
#[derive(Debug, thiserror::Error)]
pub enum RemoteError {
    /// Minecraft is loading, or this version of it does not fit and never will take commands.
    #[error("{0}")]
    Refused(String),
    /// It is still starting Java, has ended, or is not one of ours.
    #[error("the server is not reachable")]
    Unreachable,
    /// It may still do what you asked, once it is no longer frozen.
    #[error("the server did not answer in time")]
    TimedOut,
    /// The connection broke, as it does when the server ends.
    #[error(transparent)]
    Io(#[from] io::Error),
}

type Result<T, E = RemoteError> = std::result::Result<T, E>;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum State {
    Starting,
    Ready,
    /// This is a game, or a Minecraft version that cannot take commands from us. It runs normally
    /// otherwise.
    Misfit(String),
}

/// How a server is doing right now.
#[derive(Clone, Debug, PartialEq)]
pub struct Stats {
    /// The names of everyone online.
    pub players: Vec<String>,
    /// Over the last 5 seconds, and at most 100. 20 when the server keeps up. 0 when it is frozen,
    /// when it has only just started, and when it pauses because nobody is online.
    pub ticks_per_second: f64,
    /// How long the last 100 ticks took on average. More than 50 ms is too slow for 20 a second.
    pub tick_time: Duration,
    /// The longest of the last 100 ticks.
    pub longest_tick: Duration,
    /// Bytes Java uses for the game, including what it will clean up.
    pub memory_used: u64,
    /// Bytes Java may use for the game, as set with `-Xmx`.
    pub memory_limit: u64,
    /// How long Minecraft's main thread has not reacted. A few milliseconds are normal. Minecraft
    /// itself gives up and crashes after 60 seconds, unless `max-tick-time` says otherwise.
    pub frozen_for: Duration,
}

impl Stats {
    fn from_text(text: &str) -> Option<Self> {
        let mut lines = text.split('\n');
        let mut numbers = lines.next()?.split(' ');
        let ticks_per_second = numbers.next()?.parse().ok()?;
        let mut number = || numbers.next()?.parse().ok();
        Some(Self {
            ticks_per_second,
            tick_time: Duration::from_nanos(number()?),
            longest_tick: Duration::from_nanos(number()?),
            memory_used: number()?,
            memory_limit: number()?,
            frozen_for: Duration::from_nanos(number()?),
            players: lines.map(str::to_owned).collect(),
        })
    }
}

/// One question at a time. After any error but [`RemoteError::Refused`], and when a question was
/// dropped before its answer, the answer may still come and be taken for the next one's.
pub struct Remote<S = TcpStream> {
    stream: S,
}

impl Remote {
    pub async fn connect(port: u16, password: &str) -> Result<Self> {
        let connecting = TcpStream::connect((Ipv4Addr::LOCALHOST, port));
        let stream = clock::timeout(Duration::from_secs(2), connecting)
            .await
            .ok()
            .and_then(io::Result::ok)
            .ok_or(RemoteError::Unreachable)?;
        stream.set_nodelay(true)?;
        Self::log_in(stream, password).await
    }
}

impl<S: AsyncRead + AsyncWrite + Unpin> Remote<S> {
    /// Another program may have the port by now, and may never answer.
    async fn log_in(stream: S, password: &str) -> Result<Self> {
        let mut remote = Self { stream };
        let answer = within(SOON, async {
            remote.send(1, LOGIN, password).await?;
            Ok(remote.receive().await?)
        });
        match answer.await {
            Ok((1, ..)) => Ok(remote),
            _ => Err(RemoteError::Unreachable),
        }
    }

    /// Runs `command` as the console and returns what Minecraft answers. Waits as long as the
    /// server takes, unless `limit` is given.
    pub async fn run(
        &mut self,
        command: &str,
        limit: Option<Duration>,
    ) -> Result<String> {
        self.ask(COMMAND, command, limit).await
    }

    /// `owner` is who may end the pause with `resume_saving`.
    pub async fn pause_saving(
        &mut self,
        at_most: Duration,
        owner: &str,
    ) -> Result<()> {
        let pause = format!("{} {owner}", most(at_most.as_millis()));
        self.ask(PAUSE_SAVING, &pause, None).await?;
        Ok(())
    }

    /// Ends the pause of `owner`, or anybody's when that is empty.
    pub async fn resume_saving(&mut self, owner: &str) -> Result<()> {
        self.ask(RESUME_SAVING, owner, None).await?;
        Ok(())
    }

    pub async fn stack_trace(&mut self) -> Result<String> {
        self.ask(STACK_TRACE, "", SOON).await
    }

    pub async fn stats(&mut self) -> Result<Stats> {
        let text = self.ask(STATS, "", SOON).await?;
        Stats::from_text(&text).ok_or_else(|| {
            io::Error::other(format!("not the stats of a server: {text}"))
                .into()
        })
    }

    async fn ask(
        &mut self,
        kind: i32,
        body: &str,
        limit: Option<Duration>,
    ) -> Result<String> {
        within(limit, async {
            self.send(2, kind, body).await?;
            // Answered after the command, so it marks the end of an answer in several packets.
            self.send(3, ANSWER, "").await?;
            let mut answer = Vec::new();
            let mut refused = None;
            loop {
                match self.receive().await? {
                    (3, ..) => break,
                    (_, FAILED, reason) => refused = Some(reason),
                    (_, _, part) => answer.extend(part),
                }
            }
            match refused {
                Some(reason) => Err(RemoteError::Refused(text(&reason))),
                None => Ok(text(&answer)),
            }
        })
        .await
    }

    pub async fn state(&mut self) -> Result<State> {
        let state = self.ask_once(4, STATE).await?;
        Ok(match state.as_str() {
            "starting" => State::Starting,
            "ready" => State::Ready,
            _ => State::Misfit(state.trim_start_matches("misfit: ").to_owned()),
        })
    }

    pub async fn stop(&mut self) -> Result<()> {
        self.ask_once(5, STOP).await?;
        Ok(())
    }

    /// For what is answered in one packet. A server that stops may not get to answer a second.
    async fn ask_once(&mut self, id: i32, kind: i32) -> Result<String> {
        within(SOON, async {
            self.send(id, kind, "").await?;
            Ok(text(&self.receive().await?.2))
        })
        .await
    }

    async fn send(&mut self, id: i32, kind: i32, body: &str) -> io::Result<()> {
        let length =
            i32::try_from(body.len() + 10).map_err(io::Error::other)?;
        let mut packet = Vec::with_capacity(body.len() + 14);
        for number in [length, id, kind] {
            packet.extend(number.to_le_bytes());
        }
        packet.extend(body.as_bytes());
        packet.extend([0, 0]);
        self.stream.write_all(&packet).await
    }

    async fn receive(&mut self) -> io::Result<(i32, i32, Vec<u8>)> {
        let mut head = [0; 12];
        self.stream.read_exact(&mut head).await?;
        let number = |at: usize| {
            i32::from_le_bytes(head[at..at + 4].try_into().unwrap())
        };
        let length = usize::try_from(number(0))
            .ok()
            .and_then(|length| length.checked_sub(8))
            .filter(|length| (2..=1024 * 1024).contains(length))
            .ok_or_else(|| io::Error::other("not an RCON answer"))?;
        let mut body = vec![0; length];
        self.stream.read_exact(&mut body).await?;
        body.truncate(length - 2);
        Ok((number(4), number(8), body))
    }
}

async fn within<T>(
    limit: Option<Duration>,
    answer: impl Future<Output = Result<T>>,
) -> Result<T> {
    match limit {
        Some(limit) => clock::timeout(limit, answer)
            .await
            .unwrap_or(Err(RemoteError::TimedOut)),
        None => answer.await,
    }
}

/// The most that Java can count to, for when somebody means "no limit".
pub fn most(number: u128) -> i64 {
    number.try_into().unwrap_or(i64::MAX)
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

#[cfg(test)]
mod tests {
    use tokio::io::duplex;

    use super::*;

    const HOUR: Duration = Duration::from_hours(1);

    #[tokio::test(start_paused = true)]
    async fn a_server_that_never_answers_is_given_up_on() {
        let (ours, _theirs) = duplex(1024);
        let answer = Remote::log_in(ours, "password").await;
        assert!(matches!(answer, Err(RemoteError::Unreachable)));

        let (stream, _theirs) = duplex(1024);
        let mut remote = Remote { stream };
        let answer = remote.stats().await;
        assert!(matches!(answer, Err(RemoteError::TimedOut)));
        let answer = remote.state().await;
        assert!(matches!(answer, Err(RemoteError::TimedOut)));
        let answer = remote.run("list", Some(HOUR)).await;
        assert!(matches!(answer, Err(RemoteError::TimedOut)));
    }

    #[tokio::test(start_paused = true)]
    async fn a_command_may_take_as_long_as_it_needs() {
        let (stream, theirs) = duplex(1024);
        let mut ours = Remote { stream };
        let mut theirs = Remote { stream: theirs };
        let server = async {
            assert_eq!(theirs.receive().await.unwrap().2, b"save-all");
            clock::sleep(HOUR).await;
            // The limit is on the whole answer, so nothing is late yet.
            theirs.send(2, ANSWER, "all ").await.unwrap();
            theirs.send(2, ANSWER, "saved").await.unwrap();
            theirs.send(3, ANSWER, "").await.unwrap();
        };
        let (answer, ()) = tokio::join!(ours.run("save-all", None), server);
        assert_eq!(answer.unwrap(), "all saved");
    }
}
