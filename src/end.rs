//! How a server ended, put together from what it left behind. `End.java` writes the note.

use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

use crate::output::{EARLIER, OUTPUT};

/// Where Java describes a crash of its own.
pub const JAVA_CRASH: &str = "java-crash.log";

/// Everything one run may leave behind.
pub const LEFTOVERS: [&str; 5] = ["port", "process", "end", JAVA_CRASH, EARLIER];

/// How a server ended. Its exit code does not tell: Minecraft also ends with 0 after a crash.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum End {
    /// Somebody stopped it, or the computer did when it shut down.
    Stopped,
    /// It ended before anybody could join, such as when its port is taken or a mod is missing, and
    /// will do so again. Some versions write a report about it. If not, the end of the output says
    /// why.
    NeverReady { report: Option<PathBuf> },
    /// Minecraft or Java crashed, or was frozen for too long, and describes it in this file.
    Crashed { report: PathBuf },
    /// It needed more memory than Java was allowed to use.
    OutOfMemory,
    /// It was gone from one moment to the next: killed, or the computer went off. Linux also kills
    /// a server when the computer runs out of memory.
    Killed,
}

impl End {
    pub fn read(run_folder: &Path) -> io::Result<Self> {
        let printed = |text| -> io::Result<bool> {
            Ok(in_last_part(&run_folder.join(OUTPUT), text)?
                || in_last_part(&run_folder.join(EARLIER), text)?)
        };
        Ok(match Self::from_note(run_folder)? {
            None => Self::Stopped,
            // Spigot and Paper stop a frozen server like any other, and write no report. After
            // `]: ` it cannot be what a player said.
            Some(Self::Stopped) if printed("]: The server has stopped responding!")? => {
                Self::Crashed {
                    report: run_folder.join(OUTPUT),
                }
            }
            Some(Self::Stopped) => Self::Stopped,
            Some(_) if printed("java.lang.OutOfMemoryError")? => Self::OutOfMemory,
            Some(end) => end,
        })
    }

    /// `None` when we were asked to stop it, and nothing else matters.
    fn from_note(run_folder: &Path) -> io::Result<Option<Self>> {
        let java_crash = run_folder.join(JAVA_CRASH);
        if java_crash.exists() {
            return Ok(Some(Self::Crashed { report: java_crash }));
        }
        let note = match fs::read_to_string(run_folder.join("end")) {
            Ok(note) => note,
            // The port is written before Minecraft loads. Without it, Java never got that far.
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let loaded = run_folder.join("port").exists();
                return Ok(Some(if loaded {
                    Self::Killed
                } else {
                    Self::NeverReady { report: None }
                }));
            }
            Err(error) => return Err(error),
        };
        let (kind, report) = note.split_once('\n').unwrap_or((&note, ""));
        Ok(Some(match kind {
            "asked" => return Ok(None),
            "crashed" => Self::Crashed {
                report: report.into(),
            },
            "never ready" => Self::NeverReady {
                report: (!report.is_empty()).then(|| report.into()),
            },
            _ => Self::Stopped,
        }))
    }
}

/// Whether `text` is in the last part. Not in all of it, as a server can also recover.
fn in_last_part(output: &Path, text: &str) -> io::Result<bool> {
    const LAST: u64 = 1024 * 1024;
    let mut output = match File::open(output) {
        Ok(output) => output,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    let length = output.metadata()?.len();
    output.seek(SeekFrom::Start(length.saturating_sub(LAST)))?;
    let mut end = Vec::new();
    output.take(LAST).read_to_end(&mut end)?;
    Ok(String::from_utf8_lossy(&end).contains(text))
}
