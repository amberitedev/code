//! What a setting is set to, so that the same value written in another way counts as equal.

use std::collections::BTreeMap;

/// A value as a file has it. Equal when the value is, however it is written.
#[derive(Clone, Debug)]
pub(crate) struct Written {
    pub raw: String,
    pub value: Value,
}

impl Written {
    pub fn empty_section() -> Self {
        Self {
            raw: "{}".to_owned(),
            value: Value::Table(BTreeMap::new()),
        }
    }

    pub fn is_empty_section(&self) -> bool {
        matches!(&self.value, Value::Table(table) if table.is_empty())
    }
}

impl PartialEq for Written {
    fn eq(&self, other: &Self) -> bool {
        self.value == other.value
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Value {
    Null,
    Bool(bool),
    Number(Number),
    Text(String),
    Date(String),
    List(Vec<Self>),
    /// Only inside a list, or empty. Elsewhere each of its entries is a setting of its own.
    Table(BTreeMap<String, Self>),
}

/// Exact, because mods write `1` as `1.0` or `1E0`, and a seed does not fit in an `f64`.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Number {
    negative: bool,
    /// Without zeros around it, so zero is empty.
    digits: String,
    exponent: i64,
}

impl Number {
    /// A decimal number, or `inf` and `nan` as TOML has them.
    pub fn parse(text: &str) -> Option<Self> {
        let (negative, text) = match text.strip_prefix('-') {
            Some(rest) => (true, rest),
            None => (false, text),
        };
        if matches!(text, "inf" | "nan") {
            return Some(Self {
                negative: negative && text == "inf",
                digits: text.to_owned(),
                exponent: 0,
            });
        }
        let (mantissa, exponent) = match text.split_once(['e', 'E']) {
            Some((mantissa, exponent)) => (mantissa, exponent.parse().ok()?),
            None => (text, 0_i64),
        };
        let (whole, fraction) =
            mantissa.split_once('.').unwrap_or((mantissa, ""));
        let all = format!("{whole}{fraction}");
        if all.is_empty() || !all.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        let digits = all.trim_end_matches('0');
        let zeros = i64::try_from(all.len() - digits.len()).ok()?;
        let digits = digits.trim_start_matches('0');
        if digits.is_empty() {
            return Some(Self {
                negative: false,
                digits: String::new(),
                exponent: 0,
            });
        }
        let exponent = exponent
            .checked_sub(i64::try_from(fraction.len()).ok()?)?
            .checked_add(zeros)?;
        Some(Self {
            negative,
            digits: digits.to_owned(),
            exponent,
        })
    }
}
