//! TOML, with `toml_edit`, which keeps the comments and the order of a file.

use crate::merge::{Setting, Values};
use crate::value::{Number, Value, Written};
use std::collections::BTreeSet;
use toml_edit::{DocumentMut, Item, RawString, Table, TableLike};

pub(crate) fn read(text: &str) -> Option<Values> {
    let document: DocumentMut = text.parse().ok()?;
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

/// `new` with the settings in `take` as `yours` has them.
pub(crate) fn write(
    new: &str,
    yours: &str,
    take: &BTreeSet<Setting>,
) -> Option<String> {
    let mut document: DocumentMut = new.parse().ok()?;
    let yours: DocumentMut = yours.parse().ok()?;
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
    take: &BTreeSet<Setting>,
) -> Option<()> {
    for (name, item) in yours.as_table_like()?.iter() {
        path.push(name.to_owned());
        match new.as_table_like_mut()?.get_mut(name) {
            Some(here) if here.is_table_like() && item.is_table_like() => {
                put(here, item, path, take)?;
            }
            Some(_) if take.contains(&Setting(path.clone())) => {
                replace(new, name, item)?;
            }
            Some(_) => {}
            None => {
                let mut item = item.clone();
                if keep_taken(&mut item, path, take) {
                    add(new, yours, name, item)?;
                }
            }
        }
        path.pop();
    }
    Some(())
}

/// Comments stay: behind a value, above its name, and above the first `[[name]]` of a list.
fn replace(table: &mut Item, name: &str, item: &Item) -> Option<()> {
    let mut item = item.clone();
    let here = table.as_table_like_mut()?.get_mut(name)?;
    if let (Item::Value(here), Item::Value(value)) = (&mut *here, &mut item) {
        *value.decor_mut() = here.decor().clone();
        *here = value.clone();
        return Some(());
    }

    // One of them is a list written as `[[name]]`, which cannot be inside `{ }`.
    let table = table.as_table_mut()?;
    let (key, here) = table.get_key_value(name)?;
    let (above, position) = match here.as_array_of_tables() {
        Some(list) => {
            let first = list.get(0)?;
            (first.decor().prefix().cloned(), first.position())
        }
        None => (key.leaf_decor().prefix().cloned(), None),
    };
    let above = above.filter(has_comment);
    set_positions(&mut item, position);
    match &mut item {
        Item::ArrayOfTables(list) => {
            if let Some(above) = above {
                list.get_mut(0)?.decor_mut().set_prefix(above);
            }
            table.insert(name, item);
        }
        Item::Value(value) => {
            value.decor_mut().clear();
            table.insert(name, item);
            if let Some(above) = above {
                let mut key = table.key_mut(name)?;
                key.leaf_decor_mut().set_prefix(above);
            }
        }
        Item::None | Item::Table(_) => return None,
    }
    Some(())
}

fn has_comment(above: &RawString) -> bool {
    above.as_str().is_some_and(|above| above.contains('#'))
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
        let mut value = item.as_value()?.clone();
        value.decor_mut().clear();
        table.insert(name, value);
    }
    Some(())
}

/// Takes out what is not in `take`. Whether anything is left.
fn keep_taken(
    item: &mut Item,
    path: &mut Vec<String>,
    take: &BTreeSet<Setting>,
) -> bool {
    set_positions(item, None);
    let Some(table) = item.as_table_like_mut() else {
        return take.contains(&Setting(path.clone()));
    };
    let names: Vec<_> = table.iter().map(|(name, _)| name.to_owned()).collect();
    for name in names {
        path.push(name.clone());
        let keep = table
            .get_mut(&name)
            .is_some_and(|item| keep_taken(item, path, take));
        path.pop();
        if !keep {
            table.remove(&name);
        }
    }
    !table.is_empty()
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
