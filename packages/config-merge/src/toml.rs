//! TOML, with `toml_edit`, which keeps the comments and the order of a file.

use crate::merge::{Setting, Taken, Values};
use crate::value::{Number, Value, Written};
use toml_edit::visit::{self, Visit};
use toml_edit::{
    Datetime, Decor, DocumentMut, Formatted, InlineTable, Item, RawString,
    Table, TableLike,
};
use toml_parser::Source;
use toml_parser::lexer::TokenKind;

pub(crate) fn read(text: &str) -> Option<Values> {
    let document = parse(text)?;
    let mut values = Values::new();
    collect(document.as_table(), &mut Vec::new(), &mut values)?;
    Some(values)
}

fn collect(
    table: &dyn TableLike,
    path: &mut Vec<String>,
    values: &mut Values,
) -> Option<()> {
    for (name, item) in table.iter() {
        path.push(name.to_owned());
        match item.as_table_like() {
            Some(table) if table.is_empty() => {
                values.insert(Setting(path.clone()), Written::empty_section());
            }
            Some(table) => collect(table, path, values)?,
            None => {
                values.insert(Setting(path.clone()), written(item)?);
            }
        }
        path.pop();
    }
    Some(())
}

fn written(item: &Item) -> Option<Written> {
    let mut whole = item.clone().into_value().ok()?;
    whole.decor_mut().clear();
    Some(Written {
        raw: whole.to_string(),
        value: value(&whole)?,
    })
}

fn value(from: &toml_edit::Value) -> Option<Value> {
    use toml_edit::Value as Toml;

    Some(match from {
        Toml::String(text) => Value::Text(text.value().clone()),
        Toml::Integer(number) => {
            Value::Number(Number::parse(&number.value().to_string())?)
        }
        Toml::Float(number) => Value::Number(Number::parse(
            &number.value().to_string().to_lowercase(),
        )?),
        Toml::Boolean(bool) => Value::Bool(*bool.value()),
        Toml::Datetime(date) => Value::Date(date.value().to_string()),
        Toml::Array(list) => {
            Value::List(list.iter().map(value).collect::<Option<_>>()?)
        }
        Toml::InlineTable(table) => Value::Table(
            table
                .iter()
                .map(|(name, from)| Some((name.to_owned(), value(from)?)))
                .collect::<Option<_>>()?,
        ),
    })
}

/// `toml_edit` reads TOML 1.1, and mods read 1.0. A file with something new in it is not certain to
/// be read, so it counts as unreadable.
fn parse(text: &str) -> Option<DocumentMut> {
    if nests_deep(text) {
        return None;
    }
    let document: DocumentMut = text.parse().ok()?;
    let mut newer = Newer(false);
    newer.visit_document(&document);
    (!newer.0).then_some(document)
}

/// `toml_edit` lets each `{` hold a name of 80 parts, so a made-up file of a few kB could use up the
/// stack.
fn nests_deep(text: &str) -> bool {
    const MOST: usize = 12;
    let mut depth = 0_usize;
    Source::new(text).lex().any(|token| {
        match token.kind() {
            TokenKind::LeftCurlyBracket => depth += 1,
            TokenKind::RightCurlyBracket => depth = depth.saturating_sub(1),
            _ => {}
        }
        depth > MOST
    })
}

/// Whether a file has what TOML 1.1 added.
struct Newer(bool);

impl<'doc> Visit<'doc> for Newer {
    fn visit_inline_table(&mut self, table: &'doc InlineTable) {
        let breaks = |text: Option<&RawString>| {
            text.and_then(RawString::as_str)
                .is_some_and(|text| text.contains('\n'))
        };
        let decor_breaks =
            |decor: &Decor| breaks(decor.prefix()) || breaks(decor.suffix());
        self.0 |= table.trailing_comma()
            || breaks(Some(table.trailing()))
            || table.iter().any(|(name, value)| {
                decor_breaks(value.decor())
                    || table
                        .key(name)
                        .is_some_and(|key| decor_breaks(key.leaf_decor()))
            });
        visit::visit_inline_table(self, table);
    }

    fn visit_table_like(&mut self, table: &'doc dyn TableLike) {
        self.0 |= table.iter().any(|(name, _)| {
            table
                .key(name)
                .is_some_and(|key| has_newer_escape(&key.display_repr()))
        });
        visit::visit_table_like(self, table);
    }

    fn visit_string(&mut self, text: &'doc Formatted<String>) {
        self.0 |= has_newer_escape(&text.display_repr());
    }

    fn visit_datetime(&mut self, date: &'doc Formatted<Datetime>) {
        self.0 |= date.value().time.is_some_and(|time| time.second.is_none());
    }
}

/// Whether a text or name as written has `\e` or `\x`. In `' '` a `\` is only a `\`.
fn has_newer_escape(raw: &str) -> bool {
    let mut chars = raw.chars();
    while raw.starts_with('"')
        && let Some(char) = chars.next()
    {
        if char == '\\' && matches!(chars.next(), Some('e' | 'x')) {
            return true;
        }
    }
    false
}

/// `new` with the settings in `take` as `yours` has them.
pub(crate) fn write(new: &str, yours: &str, take: &Taken) -> Option<String> {
    let mut document = parse(new)?;
    let yours = parse(yours)?;
    put(
        document.as_item_mut(),
        yours.as_item(),
        &mut Vec::new(),
        take,
    )?;
    let text = document.to_string().replace("\r\n", "\n");
    Some(if new.contains("\r\n") {
        text.replace('\n', "\r\n")
    } else {
        text
    })
}

fn put(
    new: &mut Item,
    yours: &Item,
    path: &mut Vec<String>,
    take: &Taken,
) -> Option<()> {
    for (name, item) in yours.as_table_like()?.iter() {
        path.push(name.to_owned());
        match new.as_table_like_mut()?.get_mut(name) {
            Some(here) if here.is_table_like() && item.is_table_like() => {
                put(here, item, path, take)?;
            }
            Some(_) if take.has(path) => {
                replace(new, name, item)?;
            }
            None if take.has_any(path) => {
                let mut item = item.clone();
                set_positions(&mut item, None);
                add(new, yours, name, item)?;
            }
            _ => {}
        }
        path.pop();
    }
    Some(())
}

/// Comments stay: behind a value, above its name, and above the first `[[name]]` of a list.
fn replace(table: &mut Item, name: &str, item: &Item) -> Option<()> {
    let mut item = item.clone();
    // What takes the place of a value is one too: an empty `[name]`, or anything inside `{ }`.
    if item.is_table() || !table.is_table() {
        item = Item::Value(item.into_value().ok()?);
    }
    let here = table.as_table_like_mut()?.get_mut(name)?;
    if let (Item::Value(here), Item::Value(value)) = (&mut *here, &mut item) {
        *value.decor_mut() = here.decor().clone();
        *here = value.clone();
        return Some(());
    }

    // One of them is a list written as `[[name]]`.
    let table = table.as_table_mut()?;
    let (key, here) = table.get_key_value(name)?;
    let (above, behind, position) = match here {
        Item::Value(here) => (key.leaf_decor(), here.decor(), None),
        Item::ArrayOfTables(list) => {
            let first = list.get(0)?;
            (first.decor(), first.decor(), first.position())
        }
        Item::None | Item::Table(_) => return None,
    };
    let above = above.prefix().filter(has_comment).cloned();
    let behind = behind.suffix().filter(has_comment).cloned();
    set_positions(&mut item, position);
    let comment = |decor: &mut Decor,
                   above: Option<RawString>,
                   behind: Option<RawString>| {
        if let Some(above) = above {
            decor.set_prefix(above);
        }
        if let Some(behind) = behind {
            decor.set_suffix(behind);
        }
    };
    match &mut item {
        Item::ArrayOfTables(list) => {
            comment(list.get_mut(0)?.decor_mut(), above, behind);
            table.insert(name, item);
        }
        Item::Value(value) => {
            value.decor_mut().clear();
            comment(value.decor_mut(), None, behind);
            table.insert(name, item);
            comment(table.key_mut(name)?.leaf_decor_mut(), above, None);
        }
        Item::None | Item::Table(_) => return None,
    }
    Some(())
}

fn has_comment(text: &&RawString) -> bool {
    text.as_str().is_some_and(|text| text.contains('#'))
}

/// Adds a setting or section that only `yours` has, below what is in the table already.
fn add(
    table: &mut Item,
    yours: &Item,
    name: &str,
    mut item: Item,
) -> Option<()> {
    if let Item::Table(table) = table {
        match yours.as_table() {
            Some(yours) => {
                table.insert_formatted(yours.key(name)?, item);
            }
            None => {
                item.as_value_mut()?.decor_mut().clear();
                table.insert(name, item);
            }
        }
    } else {
        let table = table.as_inline_table_mut()?;
        let mut value = item.into_value().ok()?;
        value.decor_mut().clear();
        table.insert(name, value);
    }
    Some(())
}

/// `toml_edit` writes tables by their place in the file they came from. `None` puts one behind the
/// table before it.
fn set_positions(item: &mut Item, position: Option<isize>) {
    fn of_table(table: &mut Table, position: Option<isize>) {
        table.set_position(position);
        for (_, item) in table.iter_mut() {
            set_positions(item, position);
        }
    }
    match item {
        Item::Table(table) => of_table(table, position),
        Item::ArrayOfTables(list) => {
            for table in list.iter_mut() {
                of_table(table, position);
            }
        }
        Item::None | Item::Value(_) => {}
    }
}
