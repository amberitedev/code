//! A server's whitelist, bans and operators, as its Minecraft version keeps them.
//!
//! From 1.7.6 each is a JSON file that knows accounts by their id. Before, each is a text file of
//! names, and Core keeps the JSON one beside it for the ids. With `online-mode=false` Minecraft
//! makes everyone's id from their name, so there each account is on a list with that id too, and
//! with its own for a proxy that passes it on.

use std::{
    io,
    path::{Path, PathBuf},
};

use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::{
    launch::{read_server_file, write_server_file},
    players::Account,
    properties,
};

#[derive(Debug, Clone, Copy)]
pub enum List {
    Whitelist,
    Bans,
    /// Operators, whom Minecraft lets in whatever the whitelist says.
    Ops,
}

impl List {
    const ALL: [Self; 3] = [Self::Whitelist, Self::Bans, Self::Ops];

    pub fn json(self) -> &'static str {
        match self {
            Self::Whitelist => "whitelist.json",
            Self::Bans => "banned-players.json",
            Self::Ops => "ops.json",
        }
    }

    fn text(self) -> &'static str {
        match self {
            Self::Whitelist => "white-list.txt",
            Self::Bans => "banned-players.txt",
            Self::Ops => "ops.txt",
        }
    }
}

/// Someone on a list. `rest` keeps what only Minecraft uses.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    pub uuid: String,
    pub name: String,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

impl Entry {
    pub fn new(account: &Account) -> Self {
        Self {
            uuid: account.id.clone(),
            name: account.name.clone(),
            rest: Map::new(),
        }
    }

    pub fn account(&self) -> Account {
        Account {
            id: self.uuid.clone(),
            name: self.name.clone(),
        }
    }

    pub fn has_id(&self, id: &str) -> bool {
        self.uuid.eq_ignore_ascii_case(id)
    }

    fn is_called(&self, name: &str) -> bool {
        self.name.eq_ignore_ascii_case(name)
    }

    /// Known by name alone, as someone an operator put on the list in the game.
    fn by_name(&self) -> bool {
        self.has_id(&offline_id(&self.name))
    }
}

/// The id Minecraft gives whoever joins as `name` a server that does not check who they are.
pub fn offline_id(name: &str) -> String {
    let hash = Md5::digest(format!("OfflinePlayer:{name}"));
    uuid::Builder::from_md5_bytes(hash.into())
        .into_uuid()
        .to_string()
}

/// Whether `version` keeps text lists of names: any release before 1.7.6.
fn keeps_names(version: &str) -> bool {
    let mut parts = version
        .split(['.', '-'])
        .map_while(|part| part.parse::<u32>().ok());
    let version = [parts.next(), parts.next(), parts.next()]
        .map(Option::unwrap_or_default);
    version[0] == 1 && version < [1, 7, 6]
}

/// The lists of the server in `dir`.
pub struct PlayerFiles {
    dir: PathBuf,
    /// Its Minecraft reads the text files.
    names: bool,
    /// Its Minecraft does not check who a player is.
    offline: bool,
}

impl PlayerFiles {
    /// `version` is the server's Minecraft version, once it has one.
    pub fn open(dir: PathBuf, version: Option<&str>) -> io::Result<Self> {
        let offline = properties::read(&dir)?
            .get("online-mode")
            .is_some_and(|value| value.eq_ignore_ascii_case("false"));
        Ok(Self {
            names: version.is_some_and(keeps_names),
            offline,
            dir,
        })
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn offline(&self) -> bool {
        self.offline
    }

    /// Whether `entry` lets in or keeps out `account` here.
    pub fn is(&self, entry: &Entry, account: &Account) -> bool {
        entry.has_id(&account.id)
            || ((self.names || self.offline)
                && entry.by_name()
                && entry.is_called(&account.name))
    }

    /// Everyone on `list`, each once.
    pub fn read(&self, list: List) -> io::Result<Vec<Entry>> {
        let known: Vec<Entry> = match self.text(list.json())? {
            Some(text) if !text.trim().is_empty() => {
                serde_json::from_str(&text)?
            }
            _ => Vec::new(),
        };
        if self.names
            && let Some(text) = self.text(list.text())?
        {
            return Ok(text
                .lines()
                .filter_map(|line| from_line(line, &known))
                .collect());
        }
        Ok(known
            .iter()
            .filter(|entry| {
                !entry.by_name()
                    || !known.iter().any(|other| {
                        !other.by_name() && other.is_called(&entry.name)
                    })
            })
            .cloned()
            .collect())
    }

    pub fn write(&self, list: List, entries: &[Entry]) -> io::Result<()> {
        let mut all = entries.to_vec();
        if self.offline && !self.names {
            all.extend(entries.iter().filter(|entry| !entry.by_name()).map(
                |entry| Entry {
                    uuid: offline_id(&entry.name),
                    ..entry.clone()
                },
            ));
        }
        self.replace(list.json(), &serde_json::to_string_pretty(&all)?)?;
        if self.names {
            let lines: String =
                entries.iter().map(|entry| to_line(list, entry)).collect();
            self.replace(list.text(), &lines)?;
        }
        Ok(())
    }

    /// Brings the files in line with the version and the `online-mode` the server starts with.
    pub fn settle(&self) -> io::Result<()> {
        for list in List::ALL {
            self.write(list, &self.read(list)?)?;
        }
        Ok(())
    }

    fn text(&self, file: &str) -> io::Result<Option<String>> {
        match read_server_file(&self.dir.join(file)) {
            Ok(text) => Ok(Some(text)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn replace(&self, file: &str, text: &str) -> io::Result<()> {
        if self.text(file)?.as_deref() == Some(text) {
            return Ok(());
        }
        write_server_file(&self.dir.join(file), text.as_bytes())
    }
}

/// What a line of a text ban says after the name, in order.
const BAN: [&str; 4] = ["created", "source", "expires", "reason"];

/// Whom a line of a text list names, with the id `known` has for them.
fn from_line(line: &str, known: &[Entry]) -> Option<Entry> {
    let mut parts = line.splitn(1 + BAN.len(), '|').map(str::trim);
    let name = parts
        .next()
        .filter(|name| !name.is_empty() && !name.starts_with('#'))?;
    let mut entry = known
        .iter()
        .find(|entry| entry.is_called(name))
        .cloned()
        .unwrap_or_else(|| Entry {
            uuid: offline_id(name),
            name: name.to_owned(),
            rest: Map::new(),
        });
    entry.rest.extend(
        BAN.into_iter()
            .zip(parts)
            .map(|(key, value)| (key.to_owned(), value.into())),
    );
    Some(entry)
}

fn to_line(list: List, entry: &Entry) -> String {
    let mut line = entry.name.clone();
    if let List::Bans = list {
        for key in BAN {
            let value = entry.rest.get(key).and_then(Value::as_str);
            line = format!("{line}|{}", value.unwrap_or_default());
        }
    }
    // Mods write the JSON files too, and a line break would name someone else.
    format!("{}\n", line.replace(char::is_control, " "))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account(name: &str) -> Account {
        Account {
            id: uuid::Uuid::new_v4().to_string(),
            name: name.into(),
        }
    }

    fn names(entries: &[Entry]) -> Vec<&str> {
        entries.iter().map(|entry| entry.name.as_str()).collect()
    }

    #[test]
    fn only_releases_before_1_7_6_keep_names() {
        for old in ["1.2.5", "1.6.4", "1.7", "1.7.2", "1.7.5"] {
            assert!(keeps_names(old), "{old}");
        }
        for new in ["1.7.6", "1.7.10", "1.8", "1.21.1", "26.1", "25w14a"] {
            assert!(!keeps_names(new), "{new}");
        }
    }

    #[test]
    fn an_old_server_gets_names_and_core_keeps_the_ids() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_path_buf();
        let files = PlayerFiles::open(path.clone(), Some("1.6.4")).unwrap();
        let steve = account("Steve");
        files.write(List::Whitelist, &[Entry::new(&steve)]).unwrap();
        let text = || std::fs::read_to_string(path.join("white-list.txt"));
        assert_eq!(text().unwrap(), "Steve\n");

        // Minecraft writes names in lower case, and an operator added someone.
        std::fs::write(path.join("white-list.txt"), "steve\r\nalex\r\n")
            .unwrap();
        let entries = files.read(List::Whitelist).unwrap();
        assert_eq!(names(&entries), ["Steve", "alex"]);
        assert!(files.is(&entries[0], &steve));
        assert!(files.is(&entries[1], &account("Alex")));
        assert!(!files.is(&entries[0], &account("Steve")));

        std::fs::write(
            path.join("banned-players.txt"),
            "# victim name | ban date | banned by | banned until | reason\n\n\
             griefer|2013-01-01 00:00:00 +0000|Steve|Forever|a|b\n",
        )
        .unwrap();
        let bans = files.read(List::Bans).unwrap();
        assert_eq!(names(&bans), ["griefer"]);
        assert_eq!(bans[0].rest["reason"], "a|b");
        files.write(List::Bans, &bans).unwrap();
        assert_eq!(
            std::fs::read_to_string(path.join("banned-players.txt")).unwrap(),
            "griefer|2013-01-01 00:00:00 +0000|Steve|Forever|a|b\n"
        );
    }

    #[test]
    fn a_server_that_checks_nobody_knows_an_account_by_both_ids() {
        // What Minecraft gives "Notch" there.
        assert_eq!(offline_id("Notch"), "b50ad385-829d-3141-a216-7e7d7539ba7f");
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_path_buf();
        let properties = path.join("server.properties");
        let open = |online: bool| {
            std::fs::write(&properties, format!("online-mode={online}\n"))
                .unwrap();
            PlayerFiles::open(path.clone(), Some("1.21.1")).unwrap()
        };
        let on_disk = || -> Vec<Entry> {
            serde_json::from_slice(
                &std::fs::read(path.join("whitelist.json")).unwrap(),
            )
            .unwrap()
        };
        let notch = account("Notch");
        open(true)
            .write(List::Whitelist, &[Entry::new(&notch)])
            .unwrap();
        assert_eq!(on_disk().len(), 1);

        let offline = open(false);
        offline.settle().unwrap();
        assert!(on_disk()[0].has_id(&notch.id));
        assert!(on_disk()[1].has_id(&offline_id("Notch")));
        assert_eq!(names(&offline.read(List::Whitelist).unwrap()), ["Notch"]);

        // The game writes a ban with its own id for them only.
        let ban = Entry {
            uuid: offline_id("Notch"),
            ..Entry::new(&notch)
        };
        assert!(offline.is(&ban, &notch));

        let online = open(true);
        assert!(!online.is(&ban, &notch), "it keeps nobody out there");
        online.settle().unwrap();
        assert_eq!(on_disk(), [Entry::new(&notch)]);
    }
}
