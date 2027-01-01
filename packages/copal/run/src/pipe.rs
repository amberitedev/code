//! Two named pipes, one each way, that only one sandbox and our own user can open. They need no
//! administrator, while connecting to 127.0.0.1 from a Windows sandbox does. `Pipe.java` is the
//! other end. It is two because Java does one thing at a time with an open pipe, so it could not
//! write while it waits to read.
//!
//! Any program of our user can open them too, so who does still has to [`prove`](crate::prove) itself.

use std::{ffi::c_void, io, ptr, time::Duration};

use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::windows::named_pipe::{NamedPipeServer, PipeMode, ServerOptions},
    time::timeout,
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE, LocalFree},
    Security::{
        Authorization::{
            ConvertSidToStringSidW,
            ConvertStringSecurityDescriptorToSecurityDescriptorW,
            SDDL_REVISION_1,
        },
        GetTokenInformation, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
        TokenUser,
    },
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

/// How long the second half may take. Java opens it right after the first.
const SECOND_HALF: Duration = Duration::from_secs(1);

/// These two mean every sandbox.
const ANY_SANDBOX: [&str; 2] = ["S-1-15-2-1", "S-1-15-2-2"];

pub struct Pipe {
    to_them: NamedPipeServer,
    from_them: NamedPipeServer,
}

impl Pipe {
    /// `sandbox` is the SID that only the program we want has: that of its AppContainer, or of a
    /// capability when more programs share that. Nobody else may know `name` before. A sandbox cannot
    /// make a pipe by such a name, except one more by this one, as Windows counts that as writing.
    pub fn listen(name: &str, sandbox: &str) -> io::Result<Self> {
        Self::make(name, sandbox, true)
    }

    /// One more by the same name. Only while what the one before gave is still open: nobody else can
    /// have the name then.
    pub fn listen_again(name: &str, sandbox: &str) -> io::Result<Self> {
        Self::make(name, sandbox, false)
    }

    fn make(name: &str, sandbox: &str, is_first: bool) -> io::Result<Self> {
        // It would end up between the permissions below.
        is_one_sandbox(sandbox)?;
        // Windows asks for both in a sandbox: its user and its SID. `OW` is the owner, who could
        // change all this otherwise, and every sandbox runs as our user. The last part lets a program
        // of low integrity write, which everything in a sandbox is.
        let allowed = format!(
            "D:P(A;;GRGW;;;{sandbox})(A;;GRGW;;;{})(A;;RC;;;OW)S:(ML;;NW;;;LW)",
            our_user()?
        );
        let mut security = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: ptr::null_mut(),
            bInheritHandle: 0,
        };
        // SAFETY: the text ends in a zero, and Windows allocates what it returns.
        let read = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                wide(&allowed).as_ptr(),
                SDDL_REVISION_1,
                &raw mut security.lpSecurityDescriptor,
                ptr::null_mut(),
            )
        };
        if read == 0 {
            return Err(io::Error::last_os_error());
        }
        let _descriptor = Local(security.lpSecurityDescriptor);
        let mut listen = |end: &str, to_them: bool| {
            let mut options = ServerOptions::new();
            options
                .pipe_mode(PipeMode::Byte)
                .access_outbound(to_them)
                .access_inbound(!to_them)
                .first_pipe_instance(is_first)
                .reject_remote_clients(true);
            // SAFETY: `security` is a filled in SECURITY_ATTRIBUTES, and its descriptor is alive.
            unsafe {
                options.create_with_security_attributes_raw(
                    format!(r"\\.\pipe\{name}-{end}"),
                    (&raw mut security).cast::<c_void>(),
                )
            }
        };
        Ok(Self {
            // Java opens this one second, so it is there once the other one is.
            from_them: listen("out", false)?,
            to_them: listen("in", true)?,
        })
    }

    /// Waits until somebody has opened both, for as long as nobody does. Who opens only half of it, such
    /// as a scanner that looks what is there, is thrown out. Dropping what this gives ends it for them
    /// too, but the name can stay taken for a moment.
    pub async fn opened(self) -> io::Result<impl AsyncRead + AsyncWrite> {
        loop {
            // An error is somebody who has left already.
            if self.to_them.connect().await.is_ok() {
                match timeout(SECOND_HALF, self.from_them.connect()).await {
                    Ok(Ok(())) => break,
                    Ok(Err(_)) => _ = self.from_them.disconnect(),
                    // Nobody can open it after that until we listen again, so not when nobody came.
                    Err(_) => {}
                }
            }
            self.to_them.disconnect()?;
        }
        Ok(tokio::io::join(self.from_them, self.to_them))
    }
}

pub fn is_one_sandbox(sid: &str) -> io::Result<()> {
    if ANY_SANDBOX.contains(&sid)
        || !sid.starts_with("S-1-15-")
        || !sid[4..].bytes().all(|b| b.is_ascii_digit() || b == b'-')
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("{sid} is not the SID of one sandbox"),
        ));
    }
    Ok(())
}

/// Windows allocated it for us.
struct Local(*mut c_void);

impl Drop for Local {
    fn drop(&mut self) {
        // SAFETY: only made from what Windows says to free this way, and freed once.
        unsafe { LocalFree(self.0) };
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

/// The SID of the user we run as.
fn our_user() -> io::Result<String> {
    // The biggest SID is 68 bytes. Of `u64`s, for how it has to be aligned.
    let mut user = [0_u64; 16];
    // SAFETY: the sizes are right, the token is closed once, and the SID points into `user`.
    unsafe {
        let mut token: HANDLE = ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw mut token)
            == 0
        {
            return Err(io::Error::last_os_error());
        }
        let mut length = 0;
        let got = GetTokenInformation(
            token,
            TokenUser,
            user.as_mut_ptr().cast(),
            size_of_val(&user) as u32,
            &raw mut length,
        );
        let error = io::Error::last_os_error();
        CloseHandle(token);
        if got == 0 {
            return Err(error);
        }
        let sid = (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid;
        let mut text = ptr::null_mut();
        if ConvertSidToStringSidW(sid, &raw mut text) == 0 {
            return Err(io::Error::last_os_error());
        }
        let _text = Local(text.cast());
        let length = (0..).take_while(|&at| *text.add(at) != 0).count();
        Ok(String::from_utf16_lossy(std::slice::from_raw_parts(
            text, length,
        )))
    }
}

#[cfg(test)]
mod tests {
    use std::{
        fs::File,
        io::{Read, Write},
        pin::pin,
    };

    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    // `internetClient`, as good as any: whoever runs the test opens the pipes as our own user.
    const SANDBOX: &str = "S-1-15-3-1";

    #[tokio::test]
    async fn one_program_talks_both_ways_at_once() {
        let name = format!("copal-run-test-{}", std::process::id());
        let pipe = Pipe::listen(&name, SANDBOX).unwrap();
        assert!(Pipe::listen(&name, SANDBOX).is_err());

        let at = format!(r"\\.\pipe\{name}");
        let them = tokio::task::spawn_blocking(move || {
            let mut from_us = File::open(format!("{at}-in")).unwrap();
            let to_us =
                || File::options().write(true).open(format!("{at}-out"));
            let mut to_us_now = to_us().unwrap();
            assert!(to_us().is_err());
            // Reads for as long as we live, and writes meanwhile.
            let reading = std::thread::spawn(move || {
                let mut heard = String::new();
                // A pipe that the other side closed is an error to some and an end to others.
                let _ = from_us.read_to_string(&mut heard);
                heard
            });
            to_us_now.write_all(b"hello").unwrap();
            reading.join().unwrap()
        });
        let mut ours = pipe.opened().await.unwrap();
        let mut heard = [0; 5];
        ours.read_exact(&mut heard).await.unwrap();
        assert_eq!(&heard, b"hello");
        ours.write_all(b"welcome").await.unwrap();
        ours.flush().await.unwrap();
        drop(ours);
        assert_eq!(them.await.unwrap(), "welcome");
    }

    #[tokio::test(start_paused = true)]
    async fn who_opens_half_of_it_is_thrown_out() {
        let name = format!("copal-run-test-half-{}", std::process::id());
        let mut opened = pin!(Pipe::listen(&name, SANDBOX).unwrap().opened());
        let half = |end| {
            File::options()
                .read(end == "in")
                .write(end == "out")
                .open(format!(r"\\.\pipe\{name}-{end}"))
        };
        let _stays = half("in").unwrap();
        assert!(timeout(SECOND_HALF * 2, &mut opened).await.is_err());

        tokio::time::resume();
        let _both = (half("in").unwrap(), half("out").unwrap());
        opened.await.unwrap();
    }

    #[tokio::test]
    async fn only_one_sandbox_gets_a_pipe() {
        // Everyone, every sandbox, and more permissions than we meant.
        for who in ["S-1-1-0", "S-1-15-2-1", "S-1-15-3-1)(A;;GA;;;WD"] {
            assert!(Pipe::listen("copal-run-test", who).is_err());
        }
    }
}
