//! RCON, plus packet types of our own from 100 up. `Remote.java` is the other end.

use std::{
    io::{self, Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    time::Duration,
};

use crate::{Error, Result};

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

pub struct Remote {
    stream: TcpStream,
}

impl Remote {
    pub fn connect(port: u16, password: &str) -> Result<Self> {
        let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
        let stream =
            TcpStream::connect_timeout(&address, Duration::from_secs(2))
                .map_err(|_| Error::Unreachable)?;
        stream.set_nodelay(true)?;
        // Another program may have the port by now, and may never answer.
        stream.set_read_timeout(Some(Duration::from_secs(5)))?;
        let mut remote = Self { stream };
        remote
            .send(1, LOGIN, password)
            .map_err(|_| Error::Unreachable)?;
        let (id, _, _) = remote.receive().map_err(|_| Error::Unreachable)?;
        if id != 1 {
            return Err(Error::Unreachable);
        }
        remote.stream.set_read_timeout(None)?;
        Ok(remote)
    }

    /// Runs `command` as the console and returns what Minecraft answers. Waits as long as the
    /// server takes, unless `timeout` is given.
    pub fn run(
        &mut self,
        command: &str,
        timeout: Option<Duration>,
    ) -> Result<String> {
        self.ask(COMMAND, command, timeout)
    }

    /// Which pause this is, for `resume_saving`.
    pub fn pause_saving(&mut self, at_most: Duration) -> Result<String> {
        self.ask(PAUSE_SAVING, &most(at_most.as_millis()).to_string(), None)
    }

    /// Ends that pause, or any when it is empty.
    pub fn resume_saving(&mut self, pause: &str) -> Result<()> {
        self.ask(RESUME_SAVING, pause, None)?;
        Ok(())
    }

    pub fn stack_trace(&mut self) -> Result<String> {
        self.ask(STACK_TRACE, "", Some(Duration::from_secs(5)))
    }

    pub fn stats(&mut self) -> Result<Stats> {
        let text = self.ask(STATS, "", Some(Duration::from_secs(5)))?;
        Stats::from_text(&text).ok_or_else(|| {
            io::Error::other(format!("not the stats of a server: {text}"))
                .into()
        })
    }

    fn ask(
        &mut self,
        kind: i32,
        body: &str,
        timeout: Option<Duration>,
    ) -> Result<String> {
        self.stream.set_read_timeout(timeout)?;
        self.send(2, kind, body)?;
        // Answered after the command, so it marks the end of an answer in several packets.
        self.send(3, ANSWER, "")?;
        let mut answer = Vec::new();
        let mut refused = None;
        loop {
            match self.receive()? {
                (3, ..) => break,
                (_, FAILED, reason) => refused = Some(reason),
                (_, _, part) => answer.extend(part),
            }
        }
        match refused {
            Some(reason) => Err(Error::Refused(text(&reason))),
            None => Ok(text(&answer)),
        }
    }

    pub fn state(&mut self) -> Result<State> {
        self.stream.set_read_timeout(Some(Duration::from_secs(5)))?;
        self.send(4, STATE, "")?;
        let state = text(&self.receive()?.2);
        Ok(match state.as_str() {
            "starting" => State::Starting,
            "ready" => State::Ready,
            _ => State::Misfit(state.trim_start_matches("misfit: ").to_owned()),
        })
    }

    pub fn stop(&mut self) -> Result<()> {
        self.stream.set_read_timeout(Some(Duration::from_secs(5)))?;
        self.send(5, STOP, "")?;
        self.receive()?;
        Ok(())
    }

    fn send(&mut self, id: i32, kind: i32, body: &str) -> io::Result<()> {
        let length =
            i32::try_from(body.len() + 10).map_err(io::Error::other)?;
        let mut packet = Vec::with_capacity(body.len() + 14);
        for number in [length, id, kind] {
            packet.extend(number.to_le_bytes());
        }
        packet.extend(body.as_bytes());
        packet.extend([0, 0]);
        self.stream.write_all(&packet)
    }

    fn receive(&mut self) -> io::Result<(i32, i32, Vec<u8>)> {
        let mut head = [0; 12];
        self.stream.read_exact(&mut head)?;
        let number = |at: usize| {
            i32::from_le_bytes(head[at..at + 4].try_into().unwrap())
        };
        let length = usize::try_from(number(0))
            .ok()
            .and_then(|length| length.checked_sub(8))
            .filter(|length| (2..=1024 * 1024).contains(length))
            .ok_or_else(|| io::Error::other("not an RCON answer"))?;
        let mut body = vec![0; length];
        self.stream.read_exact(&mut body)?;
        body.truncate(length - 2);
        Ok((number(4), number(8), body))
    }
}

/// The most that Java can count to, for when somebody means "no limit".
pub fn most(number: u128) -> i64 {
    number.try_into().unwrap_or(i64::MAX)
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}
