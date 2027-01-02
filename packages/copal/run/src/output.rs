//! What a server prints. Java writes it to a file by itself; `Output.java` keeps that file small.

use std::{
    io::{self, SeekFrom, Write},
    mem,
    path::{Path, PathBuf},
};

use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncSeekExt},
};

use crate::files::{append_plain, blocking, found, open_plain};

/// The only folder in a run folder where Java writes.
pub const JAVA_FOLDER: &str = "java";
pub const OUTPUT: &str = "output.log";
/// What `OUTPUT` held before it started over.
pub const EARLIER: &str = "output.earlier.log";

const PART_BYTES: u64 = 256 * 1024;
/// A mod can make the file as large as it likes, without using any disk.
const LOOKS_BACK: u64 = 64 * 1024 * 1024;
/// Enough to recognize the place where we stopped reading.
const MARK_BYTES: usize = 256;

/// Reads what a server prints, line by line, while it runs and after it ended.
pub struct Output {
    current: PathBuf,
    earlier: PathBuf,
    /// Whether `offset` is a place in the earlier part.
    in_earlier: bool,
    offset: u64,
    /// The bytes before `offset`. When others are there now, the file has started over.
    mark: Vec<u8>,
    unfinished: Vec<u8>,
    /// Read, but not given to anybody yet.
    lines: Vec<String>,
}

impl Output {
    /// The longest line kept. The rest of a longer one is dropped.
    pub const LINE_BYTES: usize = 64 * 1024;

    /// The file with everything the server in `run_folder` prints.
    pub fn file(run_folder: &Path) -> PathBuf {
        run_folder.join(JAVA_FOLDER).join(OUTPUT)
    }

    /// Adds a line of yours to what the server in `run_folder` prints, also while it runs.
    pub async fn add(run_folder: &Path, line: &str) -> io::Result<()> {
        let (file, line) = (Self::file(run_folder), format!("{line}\n"));
        blocking(move || append_plain(&file)?.write_all(line.as_bytes())).await
    }

    /// Starts `lines` lines before the end of what the server in `run_folder` printed so far, or
    /// later when those are more than 64 MiB.
    pub async fn last(run_folder: &Path, lines: usize) -> io::Result<Self> {
        let mut output = Self {
            current: Self::file(run_folder),
            earlier: run_folder.join(JAVA_FOLDER).join(EARLIER),
            in_earlier: false,
            offset: 0,
            mark: Vec::new(),
            unfinished: Vec::new(),
            lines: Vec::new(),
        };
        let Some(mut file) = open(&output.current).await? else {
            return Ok(output);
        };
        let mut wanted = lines;
        let mut offset = start_of_last(&mut file, &mut wanted).await?;
        if offset == 0
            && lines > 0
            && let Some(mut earlier) = open(&output.earlier).await?
        {
            offset = start_of_last(&mut earlier, &mut wanted).await?;
            output.in_earlier = true;
            file = earlier;
        }
        output.move_to(&mut file, offset).await?;
        Ok(output)
    }

    /// The lines printed since the last call, or the next part of them when there are many. Does not
    /// wait: none means that nothing is new right now.
    pub async fn read(&mut self) -> io::Result<Vec<String>> {
        while self.lines.is_empty() {
            if self.in_earlier {
                // Gone when this is another run.
                if let Some(mut earlier) = open(&self.earlier).await?
                    && self.is_here(&mut earlier).await?
                {
                    while self.read_part(&mut earlier).await? {}
                } else {
                    self.unfinished.clear();
                }
                self.in_earlier = false;
                self.offset = 0;
                self.mark.clear();
                continue;
            }
            let Some(mut file) = open(&self.current).await? else {
                break;
            };
            if !self.is_here(&mut file).await? {
                self.in_earlier = true;
            } else if !self.read_part(&mut file).await? {
                break;
            }
        }
        Ok(mem::take(&mut self.lines))
    }

    /// Whether there may be more. Nothing waits once our place has moved, so when this is dropped
    /// halfway, the next one reads the same part again.
    async fn read_part(&mut self, file: &mut File) -> io::Result<bool> {
        let part = read_at(file, self.offset, PART_BYTES).await?;
        // It may have started over just before that, and the part is from somewhere else then.
        if !self.is_here(file).await? {
            return Ok(false);
        }
        for piece in part.split_inclusive(|byte| *byte == b'\n') {
            let room = Self::LINE_BYTES.saturating_sub(self.unfinished.len());
            self.unfinished
                .extend_from_slice(&piece[..piece.len().min(room)]);
            if piece.ends_with(b"\n") {
                let line = String::from_utf8_lossy(&self.unfinished);
                self.lines
                    .push(line.trim_end_matches(['\r', '\n']).to_owned());
                self.unfinished.clear();
            }
        }
        self.offset += part.len() as u64;
        self.mark.extend_from_slice(&part);
        self.mark
            .drain(..self.mark.len().saturating_sub(MARK_BYTES));
        Ok(!part.is_empty())
    }

    async fn is_here(&self, file: &mut File) -> io::Result<bool> {
        let length = self.offset.min(MARK_BYTES as u64);
        Ok(self.mark.len() as u64 == length
            && read_at(file, self.offset - length, length).await? == self.mark)
    }

    async fn move_to(
        &mut self,
        file: &mut File,
        offset: u64,
    ) -> io::Result<()> {
        let length = offset.min(MARK_BYTES as u64);
        self.mark = read_at(file, offset - length, length).await?;
        self.offset = offset;
        Ok(())
    }
}

/// Where the last `wanted` lines start, and in `wanted` how many more there should have been.
async fn start_of_last(file: &mut File, wanted: &mut usize) -> io::Result<u64> {
    let end = file.metadata().await?.len();
    let first = end.saturating_sub(LOOKS_BACK);
    let mut offset = end;
    let mut start = end;
    while offset > first {
        let length = (offset - first).min(PART_BYTES);
        let part = read_at(file, offset - length, length).await?;
        for (index, byte) in part.iter().enumerate().rev() {
            if *byte != b'\n' {
                continue;
            }
            start = offset - length + index as u64 + 1;
            if *wanted == 0 {
                return Ok(start);
            }
            *wanted -= 1;
        }
        offset -= length;
    }
    Ok(if first == 0 { 0 } else { start })
}

async fn open(path: &Path) -> io::Result<Option<File>> {
    let path = path.to_owned();
    let file = found(blocking(move || open_plain(&path)).await)?;
    Ok(file.map(File::from_std))
}

/// At most `length` bytes, fewer at the end of the file.
async fn read_at(
    file: &mut File,
    offset: u64,
    length: u64,
) -> io::Result<Vec<u8>> {
    file.seek(SeekFrom::Start(offset)).await?;
    let mut bytes = Vec::new();
    file.take(length).read_to_end(&mut bytes).await?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use std::fs::{self, OpenOptions};
    use std::io::Write;

    use super::*;

    fn print(folder: &Path, text: &str) {
        let mut options = OpenOptions::new();
        let mut file = options
            .append(true)
            .create(true)
            .open(folder.join(OUTPUT))
            .unwrap();
        file.write_all(text.as_bytes()).unwrap();
    }

    #[tokio::test]
    async fn a_line_of_ours_comes_after_what_is_there() {
        let run_folder = std::env::temp_dir()
            .join(format!("copal-run-output-add-{}", std::process::id()));
        let folder = run_folder.join(JAVA_FOLDER);
        fs::create_dir_all(&folder).unwrap();
        print(&folder, "one\n");
        Output::add(&run_folder, "ours").await.unwrap();
        print(&folder, "two\n");
        let mut output = Output::last(&run_folder, 9).await.unwrap();
        assert_eq!(output.read().await.unwrap(), ["one", "ours", "two"]);
        fs::remove_dir_all(&run_folder).unwrap();
    }

    #[tokio::test]
    async fn follows_a_file_that_starts_over_without_losing_a_line() {
        let run_folder = std::env::temp_dir()
            .join(format!("copal-run-output-{}", std::process::id()));
        let folder = run_folder.join(JAVA_FOLDER);
        fs::create_dir_all(&folder).unwrap();
        print(&folder, "one\ntwo\r\nthree\nhal");

        let mut output = Output::last(&run_folder, 2).await.unwrap();
        assert_eq!(output.read().await.unwrap(), ["two", "three"]);
        assert!(output.read().await.unwrap().is_empty());
        print(&folder, "f\nunread\n");
        fs::copy(folder.join(OUTPUT), folder.join(EARLIER)).unwrap();
        // Longer than the place we stopped at, so its length does not give it away.
        fs::write(folder.join(OUTPUT), "a new file, longer than the old one\n")
            .unwrap();
        let mut last = Output::last(&run_folder, 3).await.unwrap();
        assert_eq!(last.read().await.unwrap(), ["half", "unread"]);
        let mut all = Output::last(&run_folder, usize::MAX).await.unwrap();
        let earlier = ["one", "two", "three", "half", "unread"];
        assert_eq!(all.read().await.unwrap(), earlier);
        assert_eq!(
            last.read().await.unwrap(),
            ["a new file, longer than the old one"]
        );
        assert_eq!(output.read().await.unwrap(), ["half", "unread"]);
        assert_eq!(
            output.read().await.unwrap(),
            ["a new file, longer than the old one"]
        );

        // It started over halfway a line, and between a line and its end.
        for (earlier, current) in
            [("one\nthr", "ee\nfour\n"), ("one\nthree", "\nfour\n")]
        {
            fs::write(folder.join(EARLIER), earlier).unwrap();
            fs::write(folder.join(OUTPUT), current).unwrap();
            let mut last = Output::last(&run_folder, 2).await.unwrap();
            assert_eq!(last.read().await.unwrap(), ["three", "four"]);
        }

        // Another run, which has nothing to do with the earlier part.
        fs::remove_file(folder.join(EARLIER)).unwrap();
        fs::write(folder.join(OUTPUT), "another run\n").unwrap();
        assert_eq!(output.read().await.unwrap(), ["another run"]);

        let mut all = Output::last(&run_folder, usize::MAX).await.unwrap();
        assert_eq!(all.read().await.unwrap(), ["another run"]);
        assert!(
            Output::last(&run_folder, 0)
                .await
                .unwrap()
                .read()
                .await
                .unwrap()
                .is_empty()
        );

        // More than anybody prints: it does not look through all of it, nor at the part before.
        fs::write(folder.join(EARLIER), "earlier\n").unwrap();
        let file = File::create(folder.join(OUTPUT)).await.unwrap();
        file.set_len(LOOKS_BACK).await.unwrap();
        drop(file);
        print(&folder, "\nthe end\n");
        let mut last = Output::last(&run_folder, usize::MAX).await.unwrap();
        assert_eq!(last.read().await.unwrap(), ["the end"]);
        fs::remove_file(folder.join(EARLIER)).unwrap();
        fs::write(folder.join(OUTPUT), "another run\n").unwrap();

        // The file started over while we looked for our place in it.
        all.offset = 1000;
        all.mark.clear();
        assert_eq!(all.read().await.unwrap(), ["another run"]);
        fs::remove_dir_all(&run_folder).unwrap();
    }
}
