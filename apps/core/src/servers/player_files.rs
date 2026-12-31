//! A server's whitelist, bans and operators, as its Minecraft version keeps them.
//!
//! From 1.7.6 each is a JSON file that knows accounts by their id. Before, each is a text file of
//! names, and Core keeps the JSON one beside it for the ids. With `online-mode=false` Minecraft
//! makes everyone's id from their name, and only that id is written there: `deop` and `pardon`
//! take off one id, and the game would write a second one back.

use std::{
    io,
    path::{Path, PathBuf},
    thread,
    time::{Duration, SystemTime},
};

use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::{
    launch::{read_server_file, write_server_file},
    players::Account,
    properties,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum List {
    Whitelist,
    Bans,
    /// Operators, whom Minecraft lets in whatever the whitelist says.
    Ops,
}

impl List {
    pub const ALL: [Self; 3] = [Self::Whitelist, Self::Bans, Self::Ops];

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

    pub fn is_called(&self, name: &str) -> bool {
        self.name.eq_ignore_ascii_case(name)
    }

    /// Known by name alone, which lets nobody in where Minecraft checks who players are.
    pub fn by_name(&self) -> bool {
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

/// Whether `version` is a release before `release`.
fn is_before(version: &str, release: [u32; 3]) -> bool {
    let mut parts = version
        .split(['.', '-'])
        .map_while(|part| part.parse::<u32>().ok());
    let version = [parts.next(), parts.next(), parts.next()]
        .map(Option::unwrap_or_default);
    version[0] == 1 && version < release
}

/// How the ids start that Floodgate gives Bedrock players, on every server.
const BEDROCK: &str = "00000000-0000-0000-";

impl Account {
    pub fn is_bedrock(&self) -> bool {
        self.id.starts_with(BEDROCK)
    }
}

/// The lists of the server in `dir`.
pub struct PlayerFiles {
    dir: PathBuf,
    /// Its Minecraft reads the text files.
    names: bool,
    listed_name: bool,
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
            names: version.is_some_and(|it| is_before(it, [1, 7, 6])),
            listed_name: version.is_some_and(|it| is_before(it, [1, 13, 0])),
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

    /// Whether its Minecraft knows nobody's id.
    pub fn by_name(&self) -> bool {
        self.names
    }

    /// Whether `pardon` and `deop` look for a name as the list has it.
    pub fn finds_by_listed_name(&self) -> bool {
        self.listed_name
    }

    /// Whether its Minecraft makes ids from names.
    pub fn makes_ids(&self) -> bool {
        self.offline && !self.names
    }

    /// Whether its Minecraft knows accounts by their own id.
    pub fn by_id(&self) -> bool {
        !self.names && !self.offline
    }

    /// The id the game has `account` under.
    pub fn id_of(&self, account: &Account) -> String {
        if self.makes_ids() && !account.is_bedrock() {
            offline_id(&account.name)
        } else {
            account.id.clone()
        }
    }

    /// Whether `entry` lets in or keeps out `account` here.
    pub fn is(&self, entry: &Entry, account: &Account) -> bool {
        entry.has_id(&account.id)
            || (self.names && entry.is_called(&account.name))
            // The ids made from names tell capitals apart.
            || (self.offline && entry.name == account.name)
    }

    /// Whom the game last saw join as `name`.
    pub fn joined_as(&self, name: &str) -> Option<Account> {
        self.joined()
            .iter()
            .find(|joined| joined.name == name)
            .map(Entry::account)
    }

    /// `name` as whoever joined with it, or is on the whitelist, writes it. The game's own commands
    /// ignore capitals too.
    pub fn as_known(&self, name: &str) -> String {
        let mut known = self.joined();
        known.extend(self.read(List::Whitelist).unwrap_or_default());
        known
            .iter()
            .find(|known| known.name == name)
            .or_else(|| known.iter().find(|known| known.is_called(name)))
            .map_or_else(|| name.to_owned(), |known| known.name.clone())
    }

    /// What `account` was called when it last joined, by which the game finds it.
    pub fn joined_name(&self, account: &Account) -> Option<String> {
        self.joined()
            .into_iter()
            .find(|joined| joined.has_id(&account.id))
            .map(|joined| joined.name)
    }

    /// What `account` is called now, if it joined since it was renamed.
    pub fn name_now(&self, account: &Account) -> String {
        self.joined_name(account)
            .unwrap_or_else(|| account.name.clone())
    }

    fn joined(&self) -> Vec<Entry> {
        self.json("usercache.json").unwrap_or_default()
    }

    /// When each file last changed, by Core or the game.
    pub fn changed(&self) -> Vec<Option<SystemTime>> {
        List::ALL
            .iter()
            .flat_map(|list| [list.json(), list.text()])
            .chain(["server.properties"])
            .map(|file| self.dir.join(file).metadata().ok()?.modified().ok())
            .collect()
    }

    /// Everyone on `list`. A text file is read whenever there is one: Core leaves none beside a
    /// newer Minecraft, so that server was an old one until now.
    pub fn read(&self, list: List) -> io::Result<Vec<Entry>> {
        let known = self.json(list.json())?;
        Ok(match self.text(list.text())? {
            Some(text) => text
                .lines()
                .filter_map(|line| from_line(line, &known))
                .collect(),
            None => known,
        })
    }

    pub fn write(&self, list: List, entries: &[Entry]) -> io::Result<()> {
        let mut all: Vec<Entry> = Vec::with_capacity(entries.len());
        for entry in entries {
            let mut entry = entry.clone();
            entry.uuid = self.id_of(&entry.account());
            if !all.iter().any(|other| other.has_id(&entry.uuid)) {
                all.push(entry);
            }
        }
        self.replace(list.json(), &serde_json::to_string_pretty(&all)?)?;
        if self.names {
            let lines: String =
                all.iter().map(|entry| to_line(list, entry)).collect();
            return self.replace(list.text(), &lines);
        }
        // Left there, a newer Minecraft adds everyone in it at its next start.
        match std::fs::remove_file(self.dir.join(list.text())) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }

    /// Brings the files in line with the version and the `online-mode` the server starts with.
    pub fn settle(&self) -> io::Result<()> {
        for list in List::ALL {
            self.write(list, &self.read(list)?)?;
        }
        Ok(())
    }

    /// The entries in `file`, none when there is no file. The game empties a file before it writes
    /// it, so one that is empty or cut short is read again.
    fn json(&self, file: &str) -> io::Result<Vec<Entry>> {
        let mut tries = 0;
        loop {
            let Some(text) = self.text(file)? else {
                return Ok(Vec::new());
            };
            tries += 1;
            match serde_json::from_str(&text) {
                Ok(entries) => return Ok(entries),
                Err(_) if tries < 5 => {
                    thread::sleep(Duration::from_millis(20));
                }
                Err(_) if text.trim().is_empty() => return Ok(Vec::new()),
                Err(error) => {
                    return Err(io::Error::other(format!("{file}: {error}")));
                }
            }
        }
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
            assert!(is_before(old, [1, 7, 6]), "{old}");
        }
        for new in ["1.7.6", "1.7.10", "1.8", "1.21.1", "26.1", "25w14a"] {
            assert!(!is_before(new, [1, 7, 6]), "{new}");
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
    fn an_old_servers_names_move_into_the_new_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_path_buf();
        let steve = account("Steve");
        let old = PlayerFiles::open(path.clone(), Some("1.6.4")).unwrap();
        old.write(
            List::Ops,
            &[Entry::new(&steve), Entry::new(&account("Alex"))],
        )
        .unwrap();
        // The game took Alex off.
        std::fs::write(path.join("ops.txt"), "steve\n").unwrap();

        let new = PlayerFiles::open(path.clone(), Some("1.21.1")).unwrap();
        new.settle().unwrap();
        assert_eq!(new.read(List::Ops).unwrap(), [Entry::new(&steve)]);
        assert!(!path.join("ops.txt").exists());
    }

    #[test]
    fn a_server_that_checks_nobody_knows_an_account_by_its_name() {
        // What Minecraft gives "Notch" there.
        assert_eq!(offline_id("Notch"), "b50ad385-829d-3141-a216-7e7d7539ba7f");
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_path_buf();
        let notch = account("Notch");
        let files = PlayerFiles::open(path.clone(), Some("1.21.1")).unwrap();
        files.write(List::Ops, &[Entry::new(&notch)]).unwrap();

        std::fs::write(path.join("server.properties"), "online-mode=false\n")
            .unwrap();
        let files = PlayerFiles::open(path, Some("1.21.1")).unwrap();
        files.settle().unwrap();
        let ops = files.read(List::Ops).unwrap();
        assert_eq!(ops.len(), 1, "the game would write a second id back");
        assert!(ops[0].has_id(&offline_id("Notch")));
        assert!(files.is(&ops[0], &notch));
        assert!(!files.is(&ops[0], &account("notch")));

        let bedrock = Entry::new(&Account {
            id: format!("{BEDROCK}0009-01f1a2b3c4d5"),
            name: ".Bed".into(),
        });
        files
            .write(List::Bans, std::slice::from_ref(&bedrock))
            .unwrap();
        assert_eq!(files.read(List::Bans).unwrap(), [bedrock]);
    }
}
