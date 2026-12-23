//! What a server prints. Java writes it to a file by itself; `Output.java` keeps that file small.

use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

use crate::Result;

pub const OUTPUT: &str = "output.log";
/// What `OUTPUT` held before it started over.
pub const EARLIER: &str = "output.earlier.log";

/// The longest line kept. The rest of a longer one is dropped.
const LINE_BYTES: usize = 64 * 1024;
const PART_BYTES: u64 = 256 * 1024;
/// Enough to recognize the place where we stopped reading.
const MARK_BYTES: usize = 256;

/// Reads what a server prints, line by line, while it runs and after it ended.
pub struct Output {
    current: PathBuf,
    earlier: PathBuf,
    offset: u64,
    /// The bytes before `offset`. When others are there now, the file has started over.
    mark: Vec<u8>,
    unfinished: Vec<u8>,
}

impl Output {
    /// Starts `lines` lines before the end of what the server in `run_folder` printed so far.
    pub fn last(run_folder: &Path, lines: usize) -> Result<Self> {
        let mut output = Self {
            current: run_folder.join(OUTPUT),
            earlier: run_folder.join(EARLIER),
            offset: 0,
            mark: Vec::new(),
            unfinished: Vec::new(),
        };
        let Some(mut file) = open(&output.current)? else {
            return Ok(output);
        };
        let mut wanted = lines;
        let mut offset = start_of_last(&mut file, &mut wanted)?;
        // `read` finds its way from the earlier part to this one.
        if offset == 0
            && wanted > 0
            && let Some(mut earlier) = open(&output.earlier)?
        {
            offset = start_of_last(&mut earlier, &mut wanted)?;
            if offset == 0 {
                // Without a line before it, there would be no mark to tell the two apart.
                let start = read_at(&mut earlier, 0, LINE_BYTES as u64)?;
                let end = start.iter().position(|byte| *byte == b'\n');
                offset = end.map_or(0, |end| end as u64 + 1);
            }
            file = earlier;
        }
        output.move_to(&mut file, offset)?;
        Ok(output)
    }

    /// The lines printed since the last call, or the next part of them when there are many. Does not
    /// wait: none means that nothing is new right now.
    pub fn read(&mut self) -> Result<Vec<String>> {
        let mut lines = Vec::new();
        let Some(mut file) = open(&self.current)? else {
            return Ok(lines);
        };
        if !self.is_here(&mut file)? {
            // Whatever we had not read yet is in the earlier part, unless this is another run.
            if let Some(mut earlier) = open(&self.earlier)?
                && self.is_here(&mut earlier)?
            {
                while self.read_part(&mut earlier, &mut lines)? {}
            } else {
                self.unfinished.clear();
            }
            self.offset = 0;
            self.mark.clear();
        }
        while lines.is_empty() && self.read_part(&mut file, &mut lines)? {}
        Ok(lines)
    }

    /// Whether there may be more.
    fn read_part(&mut self, file: &mut File, lines: &mut Vec<String>) -> io::Result<bool> {
        let part = read_at(file, self.offset, PART_BYTES)?;
        for piece in part.split_inclusive(|byte| *byte == b'\n') {
            let room = LINE_BYTES.saturating_sub(self.unfinished.len());
            self.unfinished
                .extend_from_slice(&piece[..piece.len().min(room)]);
            if piece.ends_with(b"\n") {
                let line = String::from_utf8_lossy(&self.unfinished);
                lines.push(line.trim_end_matches(['\r', '\n']).to_owned());
                self.unfinished.clear();
            }
        }
        self.offset += part.len() as u64;
        self.mark.extend_from_slice(&part);
        self.mark
            .drain(..self.mark.len().saturating_sub(MARK_BYTES));
        Ok(!part.is_empty())
    }

    fn is_here(&self, file: &mut File) -> io::Result<bool> {
        let length = self.mark.len() as u64;
        Ok(read_at(file, self.offset - length, length)? == self.mark)
    }

    fn move_to(&mut self, file: &mut File, offset: u64) -> io::Result<()> {
        let length = offset.min(MARK_BYTES as u64);
        self.mark = read_at(file, offset - length, length)?;
        self.offset = offset;
        Ok(())
    }
}

/// Where the last `wanted` lines start, and in `wanted` how many more there should have been.
fn start_of_last(file: &mut File, wanted: &mut usize) -> io::Result<u64> {
    let mut offset = file.metadata()?.len();
    while offset > 0 {
        let length = offset.min(PART_BYTES);
        let part = read_at(file, offset - length, length)?;
        for (index, byte) in part.iter().enumerate().rev() {
            if *byte != b'\n' {
                continue;
            }
            if *wanted == 0 {
                return Ok(offset - length + index as u64 + 1);
            }
            *wanted -= 1;
        }
        offset -= length;
    }
    Ok(0)
}

pub fn open(path: &Path) -> io::Result<Option<File>> {
    match File::open(path) {
        Ok(file) => Ok(Some(file)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// At most `length` bytes, fewer at the end of the file.
fn read_at(file: &mut File, offset: u64, length: u64) -> io::Result<Vec<u8>> {
    file.seek(SeekFrom::Start(offset))?;
    let mut bytes = Vec::new();
    file.take(length).read_to_end(&mut bytes)?;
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

    #[test]
    fn follows_a_file_that_starts_over_without_losing_a_line() {
        let folder = std::env::temp_dir().join(format!("mcrun-output-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        print(&folder, "one\ntwo\r\nthree\nhal");

        let mut output = Output::last(&folder, 2).unwrap();
        assert_eq!(output.read().unwrap(), ["two", "three"]);
        assert!(output.read().unwrap().is_empty());
        print(&folder, "f\nunread\n");
        fs::copy(folder.join(OUTPUT), folder.join(EARLIER)).unwrap();
        // Longer than the place we stopped at, so its length does not give it away.
        fs::write(folder.join(OUTPUT), "a new file, longer than the old one\n").unwrap();
        let mut last = Output::last(&folder, 3).unwrap();
        assert_eq!(last.read().unwrap(), ["half", "unread"]);
        assert_eq!(
            last.read().unwrap(),
            ["a new file, longer than the old one"]
        );
        assert_eq!(output.read().unwrap(), ["half", "unread"]);
        assert_eq!(
            output.read().unwrap(),
            ["a new file, longer than the old one"]
        );

        // Another run, which has nothing to do with the earlier part.
        fs::remove_file(folder.join(EARLIER)).unwrap();
        fs::write(folder.join(OUTPUT), "another run\n").unwrap();
        assert_eq!(output.read().unwrap(), ["another run"]);

        let mut all = Output::last(&folder, usize::MAX).unwrap();
        assert_eq!(all.read().unwrap(), ["another run"]);
        assert!(Output::last(&folder, 0).unwrap().read().unwrap().is_empty());
        fs::remove_dir_all(&folder).unwrap();
    }
}
