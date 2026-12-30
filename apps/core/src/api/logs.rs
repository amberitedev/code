//! `GetLogs`: Core's own log, which only `amberite-core` can read on disk. Owner only.

use std::{
    collections::VecDeque,
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

use chrono::{DateTime, NaiveDate, Utc};
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::{Core, die, unary};
use crate::{
    CoreRpcs,
    core_rpcs::{GetLogs, GetLogsError},
};

rsfx::import!({ CoreLogs } from "@amberite/contracts/core");

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    unary!(builder, core, [get_logs])
}

impl Core {
    async fn get_logs(
        &self,
        GetLogs { lines, from, to }: GetLogs,
        call: RpcContext,
    ) -> Result<CoreLogs, Failure<GetLogsError>> {
        self.owner(&call).await?;
        let count = lines.unwrap_or(100).clamp(1, 5000) as usize;
        let dir = self.servers.paths().logs();
        let (from, to) = (from.map(Into::into), to.map(Into::into));
        let (lines, more) = if from.is_none() && to.is_none() {
            let mut lines = tail(dir, count + 1);
            let more = lines.len() > count;
            if more {
                lines.remove(0);
            }
            (lines, more)
        } else {
            tokio::task::spawn_blocking(move || between(&dir, from, to, count))
                .await
                .map_err(die)?
        };
        Ok(CoreLogs { lines, more })
    }
}

/// The last `count` lines of Core's newest log in `dir`, oldest first. Empty when there is no
/// log or this account may not read it. The CLI reads it this way when Core does not answer.
pub fn tail(dir: PathBuf, count: usize) -> Vec<String> {
    logs(&dir)
        .pop()
        .and_then(|(path, _)| last_lines(&path, count).ok())
        .unwrap_or_default()
}

/// The last `count` finished lines of a file, without reading all of it.
fn last_lines(path: &Path, count: usize) -> io::Result<Vec<String>> {
    let mut file = std::fs::File::open(path)?;
    let window = (count * 512).max(64 * 1024) as u64;
    let start = file.metadata()?.len().saturating_sub(window);
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    let mut lines: Vec<&[u8]> = bytes.split(|&byte| byte == b'\n').collect();
    // What follows the last line break is unfinished, and the first piece may be cut short.
    lines.pop();
    if start > 0 && !lines.is_empty() {
        lines.remove(0);
    }
    Ok(lines[lines.len().saturating_sub(count)..]
        .iter()
        .map(|line| {
            String::from_utf8_lossy(line)
                .trim_end_matches('\r')
                .to_owned()
        })
        .collect())
}

/// The last `count` lines of Core's logs in `dir` at or after `from` and before `to`, oldest
/// first, and whether older ones in the range were left out. A line without a time, such as
/// the rest of a message over several lines, goes with the line before it. The CLI reads them
/// this way when Core does not answer.
pub fn between(
    dir: &Path,
    from: Option<DateTime<Utc>>,
    to: Option<DateTime<Utc>>,
    count: usize,
) -> (Vec<String>, bool) {
    let mut kept = VecDeque::with_capacity(count.min(1024));
    let mut more = false;
    // Files roll over at midnight UTC, so a file's date bounds its lines.
    let files = logs(dir).into_iter().filter(|(_, day)| {
        day.is_none_or(|day| {
            from.is_none_or(|from| day >= from.date_naive())
                && to.is_none_or(|to| day <= to.date_naive())
        })
    });
    'files: for (path, _) in files {
        let Ok(file) = std::fs::File::open(&path) else {
            continue;
        };
        let mut keep = false;
        for line in BufReader::new(file).lines() {
            let Ok(line) = line else { break };
            if let Some(time) = time(&line) {
                if to.is_some_and(|to| time >= to) {
                    break 'files;
                }
                keep = from.is_none_or(|from| time >= from);
            }
            if !keep {
                continue;
            }
            if kept.len() == count {
                kept.pop_front();
                more = true;
            }
            kept.push_back(line);
        }
    }
    (kept.into(), more)
}

/// The time a log line starts with, as `tracing` writes it.
pub fn time(line: &str) -> Option<DateTime<Utc>> {
    let stamp = line.split_once(' ')?.0;
    DateTime::parse_from_rfc3339(stamp)
        .ok()
        .map(|time| time.to_utc())
}

/// Core's log files and the day each covers, oldest first. Their names end in the date, so they
/// sort by it.
fn logs(dir: &Path) -> Vec<(PathBuf, Option<NaiveDate>)> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut logs: Vec<_> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let day = name
                .strip_prefix("core.")?
                .strip_suffix(".log")
                .and_then(|day| day.parse().ok());
            Some((entry.path(), day))
        })
        .collect();
    logs.sort();
    logs
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utc(text: &str) -> DateTime<Utc> {
        text.parse().unwrap()
    }

    #[test]
    fn the_last_lines_leave_out_the_unfinished_one() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("core.2026-12-01.log"),
            "one\ntwo\nthree\nhalf",
        )
        .unwrap();
        assert_eq!(tail(dir.path().to_owned(), 2), ["two", "three"]);
    }

    #[test]
    fn a_range_reads_across_the_daily_logs() {
        let dir = tempfile::tempdir().unwrap();
        let write = |day: &str, lines: &[&str]| {
            std::fs::write(
                dir.path().join(format!("core.{day}.log")),
                lines.join("\n"),
            )
            .unwrap();
        };
        write(
            "2026-12-01",
            &["2026-12-01T10:00:00.000000Z  INFO core_cli: too early"],
        );
        write(
            "2026-12-02",
            &[
                "2026-12-02T09:59:59.999999Z  INFO core_cli: just before",
                "2026-12-02T10:00:00.000000Z  WARN core_cli: first",
                "  a second line of the first",
                "2026-12-02T23:00:00.000000Z  INFO core_cli: second",
            ],
        );
        write(
            "2026-12-03",
            &[
                "2026-12-03T01:00:00.000000Z  INFO core_cli: third",
                "2026-12-03T02:00:00.000000Z  INFO core_cli: at the end",
            ],
        );
        std::fs::write(dir.path().join("launcher.2026-12-02.log"), "not Core")
            .unwrap();

        let from = Some(utc("2026-12-02T10:00:00Z"));
        let to = Some(utc("2026-12-03T02:00:00Z"));
        let (lines, more) = between(dir.path(), from, to, 100);
        assert_eq!(
            lines,
            [
                "2026-12-02T10:00:00.000000Z  WARN core_cli: first",
                "  a second line of the first",
                "2026-12-02T23:00:00.000000Z  INFO core_cli: second",
                "2026-12-03T01:00:00.000000Z  INFO core_cli: third",
            ]
        );
        assert!(!more);

        let (lines, more) = between(dir.path(), from, to, 2);
        assert_eq!(lines.len(), 2);
        assert!(lines[1].ends_with("third"));
        assert!(more, "older lines in the range were left out");

        let (lines, _) = between(dir.path(), None, from, 100);
        assert_eq!(lines.len(), 2, "everything before the first");
    }
}
