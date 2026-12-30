//! How a server ended, put together from what it left behind. `End.java` writes the note.

use std::{
    fs::File,
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Take},
    path::{Path, PathBuf},
};

use crate::{
    files::{found, open_plain, read_plain},
    output::{EARLIER, OUTPUT},
};

/// Where Java describes a crash of its own.
pub const JAVA_CRASH: &str = "java-crash.log";

/// Everything one run may leave behind. The process goes first: without it, nobody takes the rest
/// for a server that ended.
pub const LEFTOVERS: [&str; 5] =
    ["process", LOADED, "end", JAVA_CRASH, EARLIER];

/// Made by the agent just before Minecraft loads. From then on the server connects to who asks.
pub const LOADED: &str = "loaded";

/// How much of the output counts as its end.
const LAST_BYTES: u64 = 1024 * 1024;
/// The watchdog prints what every thread did after it says so.
const LAST_WATCHDOG_BYTES: u64 = 16 * 1024 * 1024;

/// How a server ended. Its exit code does not tell: Minecraft also ends with 0 after a crash. The
/// server says itself where its report is, so a mod can make that any file on this computer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum End {
    /// Somebody stopped it, or the computer did when it shut down. Windows may not wait for that and
    /// kill it instead, without saving, so stop your servers when Windows tells you that it shuts
    /// down.
    Stopped,
    /// It ended before anybody could join, such as when its port is taken or a mod is missing, and
    /// will do so again. Some versions write a report about it. If not, the end of the output says
    /// why.
    NeverReady { report: Option<PathBuf> },
    /// Minecraft or Java crashed, or was frozen for too long, and describes it in this file. One in
    /// the run folder is gone after the next start.
    Crashed { report: PathBuf },
    /// It needed more memory than Java was allowed to use.
    OutOfMemory,
    /// It was gone from one moment to the next: killed, or the computer went off. Linux also kills
    /// a server when the computer runs out of memory.
    Killed,
}

impl End {
    pub fn read(run_folder: &Path) -> io::Result<Self> {
        let Some(end) = Self::from_note(run_folder)? else {
            return Ok(Self::Stopped);
        };
        if end != Self::Stopped {
            let out_of_memory = ran_out_of_memory(run_folder)?;
            return Ok(if out_of_memory {
                Self::OutOfMemory
            } else {
                end
            });
        }
        for output in [OUTPUT, EARLIER].map(|name| run_folder.join(name)) {
            if stopped_by_watchdog(&output)? {
                return Ok(Self::Crashed { report: output });
            }
        }
        Ok(end)
    }

    /// `None` when we were asked to stop it, and nothing else matters.
    fn from_note(run_folder: &Path) -> io::Result<Option<Self>> {
        let java_crash = run_folder.join(JAVA_CRASH);
        if java_crash.exists() {
            return Ok(Some(Self::Crashed { report: java_crash }));
        }
        let note = found(read_plain(&run_folder.join("end")))?;
        let Some(note) = note else {
            // Without it, Java never got as far as Minecraft.
            let loaded = run_folder.join(LOADED).exists();
            return Ok(Some(if loaded {
                Self::Killed
            } else {
                Self::NeverReady { report: None }
            }));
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

/// Spigot and Paper stop a frozen server like any other and write no report, but say so.
fn stopped_by_watchdog(output: &Path) -> io::Result<bool> {
    let Some((output, _)) = end_of(output, LAST_WATCHDOG_BYTES)? else {
        return Ok(false);
    };
    for line in output.split(b'\n') {
        // What a player says comes later in the line, after the name.
        let line = line?;
        let said = String::from_utf8_lossy(&line);
        if let Some((_, said)) = said.split_once("]: ")
            && said.starts_with("The server has stopped responding!")
        {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Java prints this when it runs out, and Minecraft may log it as an error. What a player says is
/// logged as `INFO`, but so is what Java prints itself, after `[STDERR]`. Only the last part counts,
/// as a server can also recover.
fn ran_out_of_memory(run_folder: &Path) -> io::Result<bool> {
    let mut last = LAST_BYTES;
    for name in [OUTPUT, EARLIER] {
        let Some((mut output, length)) = end_of(&run_folder.join(name), last)?
        else {
            continue;
        };
        let mut end = Vec::new();
        output.read_to_end(&mut end)?;
        last -= length;
        if String::from_utf8_lossy(&end).lines().any(|line| {
            line.contains("java.lang.OutOfMemoryError")
                && (!line.contains("INFO]") || line.contains("[STDERR"))
        }) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The last lines of a file, as a mod can make it bigger than our memory. Only whole ones: without its
/// start, what a player says looks like what the server says. Also how many bytes they and the part
/// before them take up.
fn end_of(
    output: &Path,
    most: u64,
) -> io::Result<Option<(BufReader<Take<File>>, u64)>> {
    let Some(mut output) = found(open_plain(output))? else {
        return Ok(None);
    };
    let length = output.metadata()?.len();
    let start = length.saturating_sub(most);
    // The byte before tells whether a line starts here.
    let before = start.saturating_sub(1);
    output.seek(SeekFrom::Start(before))?;
    let mut lines = BufReader::new(output.take(length - before));
    if start > 0 {
        lines.skip_until(b'\n')?;
    }
    Ok(Some((lines, length - start)))
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn only_running_out_of_memory_at_the_end_counts() {
        let folder = std::env::temp_dir()
            .join(format!("copal-run-end-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("end"), "crashed\nreport.txt").unwrap();
        fs::write(folder.join(EARLIER), "java.lang.OutOfMemoryError").unwrap();
        fs::write(folder.join(OUTPUT), "went on for a bit").unwrap();
        assert_eq!(End::read(&folder).unwrap(), End::OutOfMemory);
        let crashed = || End::Crashed {
            report: "report.txt".into(),
        };
        fs::write(folder.join(OUTPUT), vec![b' '; LAST_BYTES as usize + 1])
            .unwrap();
        assert_eq!(End::read(&folder).unwrap(), crashed());
        let said = "[12:00:00] [Server thread/INFO]: <Steve> java.lang.OutOfMemoryError";
        fs::write(folder.join(EARLIER), said).unwrap();
        fs::write(folder.join(OUTPUT), "").unwrap();
        assert_eq!(End::read(&folder).unwrap(), crashed());
        // Only "<Steve> java.lang.OutOfMemoryError" is still in the last part.
        let rest = " ".repeat(LAST_BYTES as usize - 35);
        fs::write(folder.join(OUTPUT), format!("{said}\n{rest}")).unwrap();
        assert_eq!(End::read(&folder).unwrap(), crashed());
        let printed =
            "[12:00:00] [mod/INFO]: [STDERR]: java.lang.OutOfMemoryError";
        fs::write(folder.join(OUTPUT), printed).unwrap();
        assert_eq!(End::read(&folder).unwrap(), End::OutOfMemory);
        fs::remove_dir_all(&folder).unwrap();
    }
}
