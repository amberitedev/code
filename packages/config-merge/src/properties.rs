//! `.properties`, read as Java does. A line that other readers could take differently, such as a
//! name without `=` or `:`, makes the whole file unreadable.

use crate::merge::{Setting, Values};
use crate::value::{Value, Written};
use std::collections::{BTreeSet, HashMap};
use std::ops::Range;

struct Entry {
    name: String,
    /// From the name to the end of the value, which can be lines further down after a `\`.
    all: Range<usize>,
    value: Range<usize>,
}

pub(crate) fn read(text: &str) -> Option<Values> {
    let mut values = Values::new();
    for entry in entries(text)? {
        let raw = text[entry.value].to_owned();
        let value = Value::Text(unescape(&raw)?);
        let setting = Setting(vec![entry.name]);
        if values.insert(setting, Written { raw, value }).is_some() {
            return None;
        }
    }
    Some(values)
}

/// `new` with the settings in `take` as `yours` has them.
pub(crate) fn write(
    new: &str,
    yours: &str,
    take: &BTreeSet<Setting>,
) -> Option<String> {
    let mut taken = Vec::new();
    for entry in entries(yours)? {
        let setting = Setting(vec![entry.name.clone()]);
        if take.contains(&setting) {
            taken.push(entry);
        }
    }
    let mut left: HashMap<&str, &Entry> =
        taken.iter().map(|entry| (&*entry.name, entry)).collect();

    let mut text = String::with_capacity(new.len());
    let mut done = 0;
    for entry in entries(new)? {
        if let Some(mine) = left.remove(&*entry.name) {
            text.push_str(&new[done..entry.value.start]);
            text.push_str(&yours[mine.value.clone()]);
            done = entry.value.end;
        }
    }
    text.push_str(&new[done..]);

    let newline = if new.contains("\r\n") { "\r\n" } else { "\n" };
    for entry in &taken {
        if left.contains_key(&*entry.name) {
            if !text.is_empty() && !text.ends_with(['\n', '\r']) {
                text.push_str(newline);
            }
            text.push_str(&yours[entry.all.clone()]);
            text.push_str(newline);
        }
    }
    Some(text)
}

fn is_space(byte: u8) -> bool {
    matches!(byte, b' ' | b'\t' | b'\x0c')
}

fn is_newline(byte: u8) -> bool {
    matches!(byte, b'\n' | b'\r')
}

fn entries(text: &str) -> Option<Vec<Entry>> {
    let bytes = text.as_bytes();
    let skip = |from: usize, what: fn(u8) -> bool| {
        from + bytes[from..].iter().take_while(|&&b| what(b)).count()
    };
    let mut entries = Vec::new();
    let mut at = 0;
    loop {
        at = skip(at, |byte| is_space(byte) || is_newline(byte));
        let start = at;
        match bytes.get(at) {
            None => return Some(entries),
            Some(b'#' | b'!') => {
                at = skip(at, |byte| !is_newline(byte));
                continue;
            }
            Some(_) => {}
        }
        let name = start..end_of(bytes, start, |byte| {
            is_space(byte) || is_newline(byte) || matches!(byte, b'=' | b':')
        })?;
        let separator = skip(name.end, is_space);
        if !matches!(bytes.get(separator), Some(b'=' | b':')) {
            return None;
        }
        let value = skip(separator + 1, is_space);
        at = end_of(bytes, value, is_newline)?;
        entries.push(Entry {
            name: unescape(&text[name])?,
            all: start..at,
            value: value..at,
        });
    }
}

/// The first byte that `ends` and has no `\` before it. `None` when the file stops after a `\`.
fn end_of(bytes: &[u8], from: usize, ends: fn(u8) -> bool) -> Option<usize> {
    let mut at = from;
    while let Some(&byte) = bytes.get(at) {
        if byte == b'\\' {
            at += match bytes.get(at + 1..)? {
                [] => return None,
                [b'\r', b'\n', ..] => 3,
                _ => 2,
            };
        } else if ends(byte) {
            break;
        } else {
            at += 1;
        }
    }
    Some(at.min(bytes.len()))
}

fn unescape(raw: &str) -> Option<String> {
    let mut text = Vec::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(char) = chars.next() {
        let plain = if char == '\\' {
            match chars.next()? {
                't' => '\t',
                'n' => '\n',
                'r' => '\r',
                'f' => '\x0c',
                'u' => {
                    let mut unit = 0;
                    for _ in 0..4 {
                        unit = unit * 16 + chars.next()?.to_digit(16)?;
                    }
                    text.push(u16::try_from(unit).ok()?);
                    continue;
                }
                newline @ ('\n' | '\r') => {
                    if newline == '\r' {
                        chars.next_if_eq(&'\n');
                    }
                    while chars
                        .next_if(|char| matches!(char, ' ' | '\t' | '\x0c'))
                        .is_some()
                    {}
                    continue;
                }
                other => other,
            }
        } else {
            char
        };
        text.extend_from_slice(plain.encode_utf16(&mut [0; 2]));
    }
    String::from_utf16(&text).ok()
}
