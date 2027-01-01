use std::io;

use tokio::{
    io::{AsyncRead, AsyncWrite, AsyncWriteExt},
    net::TcpStream,
};

/// Passes on everything between a sandbox and a program on this computer, until the program is done.
pub(super) async fn carry(
    sandbox: impl AsyncRead + AsyncWrite + Unpin,
    program: TcpStream,
) -> io::Result<()> {
    program.set_nodelay(true)?;
    let (mut from_program, mut to_program) = program.into_split();
    let (mut from_sandbox, mut to_sandbox) = tokio::io::split(sandbox);
    let ask = async {
        _ = tokio::io::copy(&mut from_sandbox, &mut to_program).await;
        _ = to_program.shutdown().await;
    };
    let answer = async {
        tokio::io::copy(&mut from_program, &mut to_sandbox).await?;
        to_sandbox.flush().await
    };
    // The sandbox sees the end only once the whole pipe is dropped, so the program decides it.
    tokio::pin!(answer);
    tokio::select! {
        ended = &mut answer => ended,
        () = ask => answer.await,
    }
}
