//! Keeps the job of a sandbox that goes on when the launcher ends. A program in a sandbox can close its
//! processes to everybody, and then only their job can end them. Windows forgets the name of a job with
//! the last handle to it, so a process of ours holds one until nothing is left in there.
//!
//! The one for `localhost` could do this too, but it listens to the sandbox, and a mistake in that would
//! take the job with it. This one listens to nobody, and never ends anything.

use std::{
    io::{self, BufRead, BufReader, Write},
    os::windows::io::AsRawHandle,
    path::Path,
    process::{Child, ChildStdin, Stdio},
    sync::mpsc,
    time::Duration,
};

use anyhow::{Context, Result, bail};
use windows::Win32::{
    Foundation::{HANDLE, INVALID_HANDLE_VALUE},
    System::{
        IO::{CreateIoCompletionPort, GetQueuedCompletionStatus},
        JobObjects::{
            JOBOBJECT_ASSOCIATE_COMPLETION_PORT,
            JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
            JobObjectAssociateCompletionPortInformation,
            JobObjectBasicAccountingInformation, QueryInformationJobObject,
            SetInformationJobObject,
        },
    },
};

use super::{Job, localhost, to_owned_handle};
use crate::helper::MakeHelper;

pub(super) const HELPER: &str = "keeper";
pub(super) const READY: &str = "ready";
/// The first start can take seconds, while Windows checks it for viruses.
pub(super) const READY_WITHIN: Duration = Duration::from_secs(20);
/// In milliseconds. Windows says when a process in a job ends, but does not promise it.
const LOOK_AGAIN: u32 = 60_000;

/// Drop it once the sandbox has started. The process ends when it is dropped and the job is empty.
pub(super) struct Keeper {
    _input: ChildStdin,
}

/// Starts it, from a copy in `folder`, and returns once it has the job of `run`.
pub(super) fn start(
    make_helper: MakeHelper,
    folder: &Path,
    run: &str,
) -> Result<Keeper> {
    let keeper = localhost::start_copy(
        make_helper,
        folder,
        &[HELPER, run],
        Stdio::piped,
    )?;
    once_ready(keeper, READY_WITHIN)
}

/// Waits for a helper to say that it has what it keeps. Every other start of a sandbox waits for this, so
/// one that takes longer than `limit` is ended.
pub(super) fn once_ready(mut keeper: Child, limit: Duration) -> Result<Keeper> {
    let input = keeper.stdin.take().context("it has no input")?;
    let output = keeper.stdout.take().context("it has no output")?;
    let (says, said) = mpsc::channel();
    std::thread::spawn(move || {
        let mut last = String::new();
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if line.ends_with(READY) {
                _ = says.send(Ok(()));
                return;
            }
            last = line;
        }
        _ = says.send(Err(last));
    });
    match said.recv_timeout(limit) {
        Ok(Ok(())) => Ok(Keeper { _input: input }),
        Ok(Err(last)) => bail!("it ended before it was ready: {last}"),
        Err(_) => {
            _ = keeper.kill();
            bail!("it was not ready after {limit:?}")
        }
    }
}

/// What that process does.
pub(super) fn run(run: &str) -> Result<()> {
    keep(run).inspect_err(|err| _ = writeln!(io::stdout(), "{err:#}"))
}

fn keep(run: &str) -> Result<()> {
    let job = Job::open(run)?.context("there is no such job")?;
    let port = to_owned_handle(unsafe {
        CreateIoCompletionPort(INVALID_HANDLE_VALUE, None, 0, 1)?
    })?;
    let wakes = JOBOBJECT_ASSOCIATE_COMPLETION_PORT {
        CompletionPort: HANDLE(port.as_raw_handle()),
        ..Default::default()
    };
    unsafe {
        SetInformationJobObject(
            job.handle(),
            JobObjectAssociateCompletionPortInformation,
            (&raw const wakes).cast(),
            size_of_val(&wakes) as u32,
        )?;
    }
    writeln!(io::stdout(), "{READY}")?;
    // Ends when the launcher drops its `Keeper`, or ends itself. Before that the job can still be empty.
    _ = io::copy(&mut io::stdin().lock(), &mut io::sink());
    while !is_empty(&job)? {
        let (mut message, mut key) = (0, 0);
        let mut process = std::ptr::null_mut();
        _ = unsafe {
            GetQueuedCompletionStatus(
                HANDLE(port.as_raw_handle()),
                &mut message,
                &mut key,
                &mut process,
                LOOK_AGAIN,
            )
        };
    }
    Ok(())
}

fn is_empty(job: &Job) -> Result<bool> {
    let mut used = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
    unsafe {
        QueryInformationJobObject(
            Some(job.handle()),
            JobObjectBasicAccountingInformation,
            (&raw mut used).cast(),
            size_of_val(&used) as u32,
            None,
        )?;
    }
    Ok(used.ActiveProcesses == 0)
}
