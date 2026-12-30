//! How a program gets its connection to a server: it listens, leaves a note about that in the run
//! folder, and the server connects to it. `Dialer.java` is the other end.
//!
//! It is this way around because nobody can connect to a program in a Windows sandbox. A note is for
//! one connection, so there is no address that has to be kept: whoever finds the server again leaves
//! a new note, and one that a crashed program left leads nowhere.

use std::{
    io::{self, ErrorKind},
    net::Ipv4Addr,
    path::{Path, PathBuf},
};

use futures::{StreamExt, stream::FuturesUnordered};
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

use crate::files::{blocking, create_new};

/// What the name of a note starts with.
pub const NOTE: &str = "dial-";

/// Asks the server in a run folder to connect. Dropping it takes the note away.
pub struct Invitation {
    listener: TcpListener,
    port: u16,
    _note: Note,
}

struct Note(PathBuf);

impl Drop for Note {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

impl Invitation {
    pub async fn leave(run_folder: &Path) -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let port = listener.local_addr()?.port();
        // All of it is in the name, so the server never reads half of it, nor needs to be allowed to
        // read a file of ours. Nobody can know the name before it is there.
        let name = u64::from_le_bytes(random()?);
        let note = run_folder.join(format!("{NOTE}{port}-{name:016x}"));
        // Made in there, so that it is also taken away when nobody waits for it any more.
        let note = blocking(move || create_new(&note).map(|_| Note(note)));
        Ok(Self {
            listener,
            port,
            _note: note.await?,
        })
    }

    /// Waits for the server that knows `token`. Any other program can connect too, and keep us
    /// waiting, so each has to prove itself beside the others.
    pub async fn answered(self, token: &str) -> io::Result<TcpStream> {
        let mut proving = FuturesUnordered::new();
        loop {
            tokio::select! {
                connected = self.listener.accept() => {
                    let mut stream = match connected {
                        Ok((stream, _)) => stream,
                        // Somebody left again before we got to them.
                        Err(error) if matches!(
                            error.kind(),
                            ErrorKind::ConnectionReset
                                | ErrorKind::ConnectionAborted
                        ) => continue,
                        Err(error) => return Err(error),
                    };
                    proving.push(async move {
                        stream.set_nodelay(true)?;
                        prove(&mut stream, &self.port.to_be_bytes(), token)
                            .await?;
                        io::Result::Ok(stream)
                    });
                }
                Some(proved) = proving.next(), if !proving.is_empty() => {
                    if let Ok(stream) = proved {
                        return Ok(stream);
                    }
                }
            }
        }
    }
}

/// Both sides prove that they know the token, without telling it. `Proof.prove` in Java is the other
/// one. `address` is where they meet, such as the name of a `Pipe`. It is part of the
/// proof, so that no program can sit in between and pass it on. There is no time limit.
pub async fn prove(
    stream: &mut (impl AsyncRead + AsyncWrite + Unpin),
    address: &[u8],
    token: &str,
) -> io::Result<()> {
    let ours: [u8; 32] = random()?;
    let mut theirs = [0; 32];
    stream.read_exact(&mut theirs).await?;
    let proof = |who| mac(token, who, address, &theirs, &ours);
    let program = proof("program").finalize().into_bytes();
    stream
        .write_all(&[&ours[..], &program[..]].concat())
        .await?;
    stream.flush().await?;
    let mut answer = [0; 32];
    stream.read_exact(&mut answer).await?;
    proof("agent")
        .verify_slice(&answer)
        .map_err(io::Error::other)
}

fn mac(
    token: &str,
    who: &str,
    address: &[u8],
    agent: &[u8; 32],
    program: &[u8; 32],
) -> Hmac<Sha256> {
    let mut mac = Hmac::<Sha256>::new_from_slice(token.as_bytes())
        .expect("any length will do");
    mac.update(format!("copal-run 1 {who}").as_bytes());
    mac.update(address);
    mac.update(agent);
    mac.update(program);
    mac
}

pub fn random<const LENGTH: usize>() -> io::Result<[u8; LENGTH]> {
    let mut bytes = [0; LENGTH];
    getrandom::fill(&mut bytes).map_err(io::Error::other)?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    /// What `Dialer.java` does. `None` when it is not the program that knows `token`.
    async fn dial(port: u16, token: &str) -> Option<TcpStream> {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
            .await
            .unwrap();
        let ours = [7; 32];
        stream.write_all(&ours).await.unwrap();
        let mut theirs = [0; 32];
        stream.read_exact(&mut theirs).await.unwrap();
        let mut proof = [0; 32];
        stream.read_exact(&mut proof).await.unwrap();
        let proves = |who| mac(token, who, &port.to_be_bytes(), &ours, &theirs);
        proves("program").verify_slice(&proof).ok()?;
        let answer = proves("agent").finalize().into_bytes();
        stream.write_all(&answer).await.unwrap();
        Some(stream)
    }

    #[tokio::test]
    async fn only_who_knows_the_token_gets_the_connection() {
        let folder = std::env::temp_dir()
            .join(format!("copal-run-dial-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let notes = || {
            let names = fs::read_dir(&folder).unwrap();
            names
                .map(|note| note.unwrap().file_name().into_string().unwrap())
                .collect::<Vec<_>>()
        };
        let invitation = Invitation::leave(&folder).await.unwrap();
        let port = invitation.port;
        let note = notes().pop().unwrap();
        assert_eq!(note.split('-').nth(1).unwrap(), port.to_string());

        let server = async {
            // Says nothing, and stays.
            let _silent = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
                .await
                .unwrap();
            assert!(dial(port, "another").await.is_none());
            // Believes anybody, but cannot prove itself.
            let mut liar = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
                .await
                .unwrap();
            liar.write_all(&[7; 64]).await.unwrap();
            let mut ours = dial(port, "token").await.unwrap();
            ours.write_all(b"it is me").await.unwrap();
        };
        let (answered, ()) = tokio::join!(invitation.answered("token"), server);
        let mut said = String::new();
        answered.unwrap().read_to_string(&mut said).await.unwrap();
        assert_eq!(said, "it is me");
        assert!(notes().is_empty());

        // Nor does a note stay behind when nobody answered.
        drop(Invitation::leave(&folder).await.unwrap());
        assert!(notes().is_empty());
        fs::remove_dir_all(&folder).unwrap();
    }
}
