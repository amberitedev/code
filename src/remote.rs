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

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum State {
    Starting,
    Ready,
    /// This Minecraft version cannot take commands from us. The server itself runs normally.
    Misfit(String),
}

pub struct Remote {
    stream: TcpStream,
}

impl Remote {
    pub fn connect(port: u16, password: &str) -> Result<Self> {
        let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
        let stream = TcpStream::connect_timeout(&address, Duration::from_secs(2))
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
    pub fn run(&mut self, command: &str, timeout: Option<Duration>) -> Result<String> {
        self.stream.set_read_timeout(timeout)?;
        self.send(2, COMMAND, command)?;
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
        let length = i32::try_from(body.len() + 10).map_err(io::Error::other)?;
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
        let number = |at: usize| i32::from_le_bytes(head[at..at + 4].try_into().unwrap());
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

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}
