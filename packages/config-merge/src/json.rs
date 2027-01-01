//! JSON. Only the values that change are replaced in the text, so everything else stays as it is.

use crate::merge::{Setting, Values};
use crate::value::{Number, Value, Written};
use serde::de::{Deserialize, Deserializer, MapAccess, Visitor};
use serde_json::value::RawValue;
use std::collections::hash_map::{Entry, HashMap};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::ops::Range;

/// As deep as `serde_json` itself reads, so a made-up file cannot use up the stack.
const MAX_DEPTH: usize = 127;

enum Node<'a> {
    Object(Object<'a>),
    Value(Written),
}

struct Object<'a> {
    raw: &'a str,
    members: Vec<Member<'a>>,
    by_name: HashMap<String, usize>,
}

struct Member<'a> {
    name: String,
    raw: &'a str,
    node: Node<'a>,
}

pub(crate) fn read(text: &str) -> Option<Values> {
    let mut values = Values::new();
    collect(&root(text)?, &mut Vec::new(), &mut values);
    Some(values)
}

fn collect(object: &Object, path: &mut Vec<String>, values: &mut Values) {
    for member in &object.members {
        path.push(member.name.clone());
        match &member.node {
            Node::Object(object) => collect(object, path, values),
            Node::Value(written) => {
                values.insert(Setting(path.clone()), written.clone());
            }
        }
        path.pop();
    }
}

/// `new` with the settings in `take` as `yours` has them.
pub(crate) fn write(
    new: &str,
    yours: &str,
    take: &BTreeSet<Setting>,
) -> Option<String> {
    let (root, yours) = (root(new)?, root(yours)?);
    let (gap, step) = match root.gap() {
        Some(gap) => (gap, gap.rsplit_once('\n').map_or("", |(_, step)| step)),
        None => ("\n  ", "  "),
    };
    let mut writer = Writer {
        new,
        take,
        step,
        edits: Vec::new(),
    };
    let outer = gap.strip_suffix(step).unwrap_or(gap);
    writer.object(&root, &yours, &mut Vec::new(), outer);

    writer
        .edits
        .sort_by_key(|(range, _)| (range.start, range.end));
    let mut text = String::with_capacity(new.len());
    let mut done = 0;
    for (range, replacement) in writer.edits {
        text.push_str(new.get(done..range.start)?);
        text.push_str(&replacement);
        done = range.end;
    }
    text.push_str(new.get(done..)?);
    Some(text)
}

struct Writer<'a> {
    new: &'a str,
    take: &'a BTreeSet<Setting>,
    /// One level of indentation.
    step: &'a str,
    edits: Vec<(Range<usize>, String)>,
}

impl Writer<'_> {
    /// `outer` is the white space before the object's own name, which its `}` lines up with.
    fn object(
        &mut self,
        new: &Object,
        yours: &Object,
        path: &mut Vec<String>,
        outer: &str,
    ) {
        let gap = new
            .gap()
            .map_or_else(|| format!("{outer}{}", self.step), str::to_owned);
        let mut added = Vec::new();
        for member in &yours.members {
            path.push(member.name.clone());
            match (new.get(&member.name), &member.node) {
                (Some(here), Node::Object(yours))
                    if let Node::Object(new) = &here.node =>
                {
                    self.object(new, yours, path, &gap);
                }
                (Some(here), Node::Value(written)) if self.takes(path) => {
                    self.edits
                        .push((self.range(here.raw), written.raw.clone()));
                }
                (Some(_), _) => {}
                (None, _) => added.extend(self.added(member, path, &gap)),
            }
            path.pop();
        }
        if added.is_empty() {
            return;
        }
        let between = if gap.is_empty() {
            ", "
        } else {
            &format!(",{gap}")
        };
        let added = added.join(between);
        self.edits.push(match new.members.last() {
            Some(last) => {
                let end = self.range(last.raw).end;
                (end..end, format!("{between}{added}"))
            }
            None => (self.range(new.raw), format!("{{{gap}{added}{outer}}}")),
        });
    }

    /// A member only `yours` has, with what is taken of it.
    fn added(
        &self,
        member: &Member,
        path: &mut Vec<String>,
        outer: &str,
    ) -> Option<String> {
        let value = match &member.node {
            Node::Value(written) => {
                self.takes(path).then(|| written.raw.clone())?
            }
            Node::Object(object) => {
                let gap = format!("{outer}{}", self.step);
                let mut inner = Vec::new();
                for member in &object.members {
                    path.push(member.name.clone());
                    inner.extend(self.added(member, path, &gap));
                    path.pop();
                }
                if inner.is_empty() {
                    return None;
                }
                let inner = inner.join(&format!(",{gap}"));
                format!("{{{gap}{inner}{outer}}}")
            }
        };
        let name = serde_json::to_string(&member.name).ok()?;
        Some(format!("{name}: {value}"))
    }

    fn takes(&self, path: &[String]) -> bool {
        self.take.contains(&Setting(path.to_vec()))
    }

    /// Where a piece of `new` is in it. Every `raw` of a parsed file is a slice of its text.
    fn range(&self, raw: &str) -> Range<usize> {
        let start = raw.as_ptr().addr() - self.new.as_ptr().addr();
        start..start + raw.len()
    }
}

impl<'a> Object<'a> {
    fn get(&self, name: &str) -> Option<&Member<'a>> {
        self.by_name.get(name).map(|&index| &self.members[index])
    }

    /// The white space before its first name, and so mostly before each one.
    fn gap(&self) -> Option<&'a str> {
        let inside = self.raw.strip_prefix('{')?;
        let gap = &inside[..inside.len() - inside.trim_start().len()];
        (!self.members.is_empty()).then_some(gap)
    }
}

fn root(text: &str) -> Option<Object<'_>> {
    match node(serde_json::from_str(text).ok()?, 0)? {
        Node::Object(object) => Some(object),
        Node::Value(_) => None,
    }
}

fn node(raw: &RawValue, depth: usize) -> Option<Node<'_>> {
    Some(if raw.get().starts_with('{') {
        Node::Object(object(raw, depth)?)
    } else {
        Node::Value(Written {
            raw: raw.get().to_owned(),
            value: value(raw, depth)?,
        })
    })
}

fn object(raw: &RawValue, depth: usize) -> Option<Object<'_>> {
    let mut object = Object {
        raw: raw.get(),
        members: Vec::new(),
        by_name: HashMap::new(),
    };
    for (name, raw) in members(raw, depth)? {
        match object.by_name.entry(name.clone()) {
            Entry::Occupied(_) => return None,
            Entry::Vacant(entry) => entry.insert(object.members.len()),
        };
        object.members.push(Member {
            name,
            raw: raw.get(),
            node: node(raw, depth + 1)?,
        });
    }
    Some(object)
}

fn value(raw: &RawValue, depth: usize) -> Option<Value> {
    let text = raw.get();
    Some(match text.as_bytes().first()? {
        b'{' => {
            let mut table = BTreeMap::new();
            for (name, raw) in members(raw, depth)? {
                if table.insert(name, value(raw, depth + 1)?).is_some() {
                    return None;
                }
            }
            Value::Table(table)
        }
        b'[' if depth < MAX_DEPTH => Value::List(
            serde_json::from_str::<Vec<&RawValue>>(text)
                .ok()?
                .into_iter()
                .map(|raw| value(raw, depth + 1))
                .collect::<Option<_>>()?,
        ),
        b'[' => return None,
        b'"' => Value::Text(serde_json::from_str(text).ok()?),
        b'n' => Value::Null,
        b't' | b'f' => Value::Bool(text == "true"),
        _ => Value::Number(Number::parse(text)?),
    })
}

fn members(raw: &RawValue, depth: usize) -> Option<Vec<(String, &RawValue)>> {
    if depth >= MAX_DEPTH {
        return None;
    }
    let members: Members = serde_json::from_str(raw.get()).ok()?;
    Some(members.0)
}

/// An object in the order of the file, also with a name that is in it twice.
struct Members<'a>(Vec<(String, &'a RawValue)>);

impl<'de: 'a, 'a> Deserialize<'de> for Members<'a> {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        struct Read;

        impl<'de> Visitor<'de> for Read {
            type Value = Members<'de>;

            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("an object")
            }

            fn visit_map<A: MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<Self::Value, A::Error> {
                let mut members = Vec::new();
                while let Some(member) = map.next_entry()? {
                    members.push(member);
                }
                Ok(Members(members))
            }
        }

        from.deserialize_map(Read)
    }
}
