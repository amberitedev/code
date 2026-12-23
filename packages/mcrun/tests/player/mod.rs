//! Just enough of a Minecraft client to be online.

use std::{
    io::{self, Read, Write},
    net::{Ipv4Addr, TcpStream},
    time::Duration,
};

/// Online until dropped, or until the server misses our signs of life after about 20 seconds.
pub struct Player {
    stream: TcpStream,
    compressed: bool,
}

pub fn join(port: u16, name: &str) -> Player {
    let protocol = protocol(port).expect("the server answers a ping");
    let mut player = Player::connect(port, protocol, 2).unwrap();
    let mut hello = string(name);
    match protocol {
        759 => hello.push(0),
        760 => hello.extend([0, 0]),
        761..=763 => hello.push(0),
        764.. => hello.extend([7; 16]),
        _ => {}
    }
    player.send(0, &hello).unwrap();
    player.log_in(protocol).unwrap_or_else(|error| {
        panic!("could not join (protocol {protocol}): {error}")
    });
    player
}

fn protocol(port: u16) -> io::Result<i32> {
    let mut ping = Player::connect(port, 0, 1)?;
    ping.send(0, &[])?;
    let (_, answer) = ping.receive()?.expect("never compressed");
    let answer = String::from_utf8_lossy(&answer).replace(' ', "");
    let number = answer.split("\"protocol\":").nth(1).unwrap_or_default();
    let end = number.find([',', '}']).unwrap_or_default();
    number[..end].parse().map_err(io::Error::other)
}

impl Player {
    fn connect(port: u16, protocol: i32, next: i32) -> io::Result<Self> {
        let stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port))?;
        stream.set_read_timeout(Some(Duration::from_secs(20)))?;
        let mut player = Self {
            stream,
            compressed: false,
        };
        let mut hello = number(protocol);
        hello.extend(string("127.0.0.1"));
        hello.extend(port.to_be_bytes());
        hello.extend(number(next));
        player.send(0, &hello)?;
        Ok(player)
    }

    fn log_in(&mut self, protocol: i32) -> io::Result<()> {
        let mut compression = false;
        loop {
            match self.receive()? {
                Some((0, reason)) => {
                    return Err(io::Error::other(String::from_utf8_lossy(
                        &reason,
                    )));
                }
                Some((2, _)) => break,
                Some((3, _)) => {
                    compression = true;
                    // Since 26.4 it only starts once we confirm the login.
                    self.compressed = protocol < 779;
                }
                // A mod loader asks for something only its own clients know.
                Some((4, question)) => {
                    let id = question
                        .iter()
                        .position(|byte| byte & 0x80 == 0)
                        .unwrap()
                        + 1;
                    self.send(2, &[&question[..id], &[0]].concat())?;
                }
                _ => {}
            }
        }
        if protocol < 764 {
            return Ok(());
        }
        // Since 1.20.2 the server first sends its settings.
        self.send(3, &[])?;
        self.compressed = compression;
        let finish = if protocol < 766 { 2 } else { 3 };
        let known_packs = if protocol < 779 { 14 } else { 15 };
        loop {
            match self.receive()? {
                Some((id, _)) if id == finish => return self.send(finish, &[]),
                // NeoForge waits for this one's answer.
                Some((id, ping)) if id == finish + 2 => self.send(id, &ping)?,
                Some((id, _)) if id == known_packs && protocol >= 766 => {
                    self.send(7, &[0])?
                }
                Some((id, reason)) if id == finish - 1 => {
                    return Err(io::Error::other(String::from_utf8_lossy(
                        &reason,
                    )));
                }
                _ => {}
            }
        }
    }

    fn send(&mut self, id: i32, body: &[u8]) -> io::Result<()> {
        let mut packet = if self.compressed { vec![0] } else { vec![] };
        packet.extend(number(id));
        packet.extend(body);
        let mut framed = number(packet.len().try_into().unwrap());
        framed.extend(packet);
        self.stream.write_all(&framed)
    }

    /// The id and content of the next packet, `None` for a compressed one. Only big packets are
    /// compressed, and we need none of those.
    fn receive(&mut self) -> io::Result<Option<(i32, Vec<u8>)>> {
        let length = read_number(&mut self.stream)?;
        let mut packet = vec![0; length.try_into().map_err(io::Error::other)?];
        self.stream.read_exact(&mut packet)?;
        let mut left = packet.as_slice();
        if self.compressed && read_number(&mut left)? != 0 {
            return Ok(None);
        }
        Ok(Some((read_number(&mut left)?, left.to_vec())))
    }
}

fn read_number(from: &mut impl Read) -> io::Result<i32> {
    let mut value = 0;
    for shift in (0..35).step_by(7) {
        let mut byte = [0];
        from.read_exact(&mut byte)?;
        value |= i32::from(byte[0] & 0x7f) << shift;
        if byte[0] & 0x80 == 0 {
            return Ok(value);
        }
    }
    Err(io::Error::other("not a number"))
}

fn number(value: i32) -> Vec<u8> {
    let mut left = value.cast_unsigned();
    let mut bytes = Vec::new();
    while left > 0x7f {
        bytes.push((left & 0x7f) as u8 | 0x80);
        left >>= 7;
    }
    bytes.push(left as u8);
    bytes
}

fn string(text: &str) -> Vec<u8> {
    let mut bytes = number(text.len().try_into().unwrap());
    bytes.extend(text.as_bytes());
    bytes
}
