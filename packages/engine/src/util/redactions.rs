use crate::Engine;
use crate::state::{SavedMinecraftAccount, SavedSecrets};
use regex::bytes::{Captures, Regex};
use serde::Serialize;
use std::net::Ipv6Addr;
use std::path::Path;
use std::sync::LazyLock;

#[derive(Serialize, Debug, Default)] // Not deserialize
#[serde(transparent)]
pub struct CensoredString(String);
impl CensoredString {
    pub fn into_string(self) -> String {
        self.0
    }

    pub(crate) fn censor(
        mut s: String,
        credentials_list: &[SavedMinecraftAccount],
    ) -> Self {
        let Ok(username) = whoami::username_os() else {
            return Self(
                "[Log withheld: unable to determine computer username]".into(),
            );
        };
        let username = username.to_string_lossy();
        if username.is_empty() {
            return Self(
                "[Log withheld: unable to determine computer username]".into(),
            );
        }
        s = s
            .replace(&format!("/{username}/"), "/{COMPUTER_USERNAME}/")
            .replace(&format!("\\{username}\\"), "\\{COMPUTER_USERNAME}\\");
        for credentials in credentials_list {
            replace_nonempty(
                &mut s,
                &credentials.access_token,
                "{MINECRAFT_ACCESS_TOKEN}",
            );
            replace_nonempty(
                &mut s,
                &credentials.refresh_token,
                "{MINECRAFT_TOKEN}",
            );
            s = s
                .replace(&credentials.name, "{MINECRAFT_USERNAME}")
                .replace(
                    &credentials.id.as_simple().to_string(),
                    "{MINECRAFT_UUID}",
                )
                .replace(
                    &credentials.id.as_hyphenated().to_string(),
                    "{MINECRAFT_UUID}",
                );
        }

        Self(censor_log_text(s))
    }
}

/// Hides what a debug export must not carry: the saved accounts, this computer's username, and
/// what the log and config patterns find.
pub(crate) struct Redactor {
    secrets: Vec<(Vec<u8>, &'static str)>,
    /// The computer's username where a path to its home folder ends on it.
    username: Option<Regex>,
}

impl Redactor {
    pub(crate) async fn load(state: &Engine) -> crate::Result<Self> {
        let secrets = state.hooks().secrets(state).await?;
        let username = whoami::username_os().ok();
        Ok(Self::new(
            secrets,
            username
                .as_deref()
                .map(|name| name.to_string_lossy())
                .as_deref(),
        ))
    }

    fn new(saved: SavedSecrets, username: Option<&str>) -> Self {
        let mut secrets = Vec::new();
        for session in saved.modrinth_sessions {
            secrets.push((session.into_bytes(), "{MODRINTH_ACCESS_TOKEN}"));
        }
        for account in saved.minecraft {
            let id = account.id;
            secrets.extend([
                (account.access_token.into_bytes(), "{MINECRAFT_TOKEN}"),
                (account.refresh_token.into_bytes(), "{MINECRAFT_TOKEN}"),
                (id.as_simple().to_string().into_bytes(), "{MINECRAFT_UUID}"),
                (
                    id.as_hyphenated().to_string().into_bytes(),
                    "{MINECRAFT_UUID}",
                ),
                (account.name.into_bytes(), "{MINECRAFT_USERNAME}"),
            ]);
        }
        if let Some(name) = username.filter(|name| !name.is_empty()) {
            secrets.extend([
                (format!("/{name}/").into_bytes(), "/{COMPUTER_USERNAME}/"),
                (
                    format!("\\{name}\\").into_bytes(),
                    "\\{COMPUTER_USERNAME}\\",
                ),
                (
                    format!("USERNAME={name}").into_bytes(),
                    "USERNAME={COMPUTER_USERNAME}",
                ),
            ]);
        }
        secrets.retain(|(secret, _)| !secret.is_empty());
        // The longest first, so a name inside a token does not break the token up.
        secrets.sort_by_key(|(secret, _)| std::cmp::Reverse(secret.len()));
        let username = username.filter(|name| !name.is_empty()).map(|name| {
            Regex::new(&format!(
                r"(?i)((?:users|home)[\\/]+){}\b{{end-half}}",
                regex::escape(name)
            ))
            .expect("an escaped username is a valid pattern")
        });
        Self { secrets, username }
    }

    pub(crate) fn apply(&self, mut data: Vec<u8>) -> Vec<u8> {
        for (secret, replacement) in &self.secrets {
            data = replace_bytes(data, secret, replacement.as_bytes());
        }
        if let Some(username) = &self.username
            && username.is_match(&data)
        {
            data = username
                .replace_all(&data, &b"${1}{COMPUTER_USERNAME}"[..])
                .into_owned();
        }
        censor_log_patterns(data)
    }

    /// A config file with its secrets hidden too, or `None` when it holds one whose end no
    /// pattern can tell, such as a table or a block of text.
    pub(crate) fn apply_config(&self, data: Vec<u8>) -> Option<Vec<u8>> {
        censor_config_patterns(data).map(|data| self.apply(data))
    }

    pub(crate) fn apply_path(&self, path: &Path) -> String {
        let path = path.to_string_lossy().into_owned().into_bytes();
        String::from_utf8_lossy(&self.apply(path)).into_owned()
    }
}

fn replace_bytes(data: Vec<u8>, from: &[u8], to: &[u8]) -> Vec<u8> {
    if !data.windows(from.len()).any(|window| window == from) {
        return data;
    }
    let mut output = Vec::with_capacity(data.len());
    let mut index = 0;
    while index < data.len() {
        if data[index..].starts_with(from) {
            output.extend_from_slice(to);
            index += from.len();
        } else {
            output.push(data[index]);
            index += 1;
        }
    }
    output
}

pub(crate) async fn censor_support_text(
    mut text: String,
    state: &Engine,
) -> crate::Result<String> {
    let secrets = state.hooks().secrets(state).await?;
    for session in &secrets.modrinth_sessions {
        replace_nonempty(&mut text, session, "{MODRINTH_ACCESS_TOKEN}");
    }
    for account in &secrets.minecraft {
        replace_nonempty(&mut text, &account.access_token, "{MINECRAFT_TOKEN}");
        replace_nonempty(
            &mut text,
            &account.refresh_token,
            "{MINECRAFT_TOKEN}",
        );
    }

    Ok(censor_log_text(text))
}

fn replace_nonempty(text: &mut String, value: &str, replacement: &str) {
    if !value.is_empty() {
        *text = text.replace(value, replacement);
    }
}

type PatternReplacement = fn(&[u8], &Captures<'_>) -> Option<Vec<u8>>;

static LOG_PATTERNS: LazyLock<Vec<(Regex, PatternReplacement)>> = LazyLock::new(
    || {
        let patterns: [(&str, PatternReplacement); 14] = [
            (r"[0-9]{1,3}(?:\.[0-9]{1,3}){3}", censor_ipv4),
            (
                r"[0-9A-Fa-f.]*:[0-9A-Fa-f:.]*[0-9A-Fa-f:](?:%[0-9A-Za-z_-]+)?",
                censor_ipv6,
            ),
            (r"(?-u)([A-Za-z]):\\Users\\[^\\\r\n]+\\", |_, captures| {
                Some([&captures[1], br":\Users\{COMPUTER_USERNAME}\"].concat())
            }),
            (
                r"(?-u)([A-Za-z]):\\\\Users\\\\[^\\\r\n]+\\\\",
                |_, captures| {
                    Some(
                        [&captures[1], br":\\Users\\{COMPUTER_USERNAME}\\"]
                            .concat(),
                    )
                },
            ),
            (r"(?-u)([A-Za-z]):/Users/[^/\r\n]+/", |_, captures| {
                Some([&captures[1], b":/Users/{COMPUTER_USERNAME}/"].concat())
            }),
            (r"(?-u)/home/[^/\r\n]+/", |data, captures| {
                (!preceded_by_word(data, captures))
                    .then(|| b"/home/{COMPUTER_USERNAME}/".to_vec())
            }),
            (r"(?-u)/Users/[^/\r\n]+/", |data, captures| {
                (!preceded_by_word(data, captures))
                    .then(|| b"/Users/{COMPUTER_USERNAME}/".to_vec())
            }),
            (r"USERNAME=\w+", |_, _| {
                Some(b"USERNAME={COMPUTER_USERNAME}".to_vec())
            }),
            (r"\(Session ID is token:[^:\r\n]+:[^)\r\n]+\)", |_, _| {
                Some(
                    b"(Session ID is token:{MINECRAFT_ACCESS_TOKEN}:{MINECRAFT_UUID})"
                        .to_vec(),
                )
            }),
            (r"--accessToken \S+", |_, _| {
                Some(b"--accessToken {MINECRAFT_ACCESS_TOKEN}".to_vec())
            }),
            (r#""authToken":"[^"]+""#, |_, _| {
                Some(br#""authToken":"{AUTH_TOKEN}""#.to_vec())
            }),
            (r#""refreshToken":"[^"]+""#, |_, _| {
                Some(br#""refreshToken":"{REFRESH_TOKEN}""#.to_vec())
            }),
            (
                r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*",
                |_, _| Some(b"{TOKEN}".to_vec()),
            ),
            // The name and password in an address, such as a database's.
            (
                r#"([A-Za-z][A-Za-z0-9+.-]*://)[^\s/@:"']*:[^\s/@"']+@"#,
                |_, captures| Some([&captures[1], b"{CREDENTIALS}@"].concat()),
            ),
        ];
        patterns
            .into_iter()
            .map(|(pattern, replacement)| {
                (
                    Regex::new(pattern).expect("valid log redaction pattern"),
                    replacement,
                )
            })
            .collect()
    },
);

/// A config key that names a secret, up to its value.
const SECRET_KEY: &str = r#"[\w.-]*(?:(?:token|secret|password|passwd|api[ _-]?key|private[ _-]?key|access[ _-]?key|webhook|credential)[\w.-]*|\bpass|(?-i:[a-z]Pass)|[_.-]pass|pwd)["']?"#;

/// Between a key and its value. Only after a colon can the value be on the next line.
const SEPARATOR: &str = r"\s*(?::\s*|=[ \t]*)";

static CONFIG_PATTERNS: LazyLock<[(Regex, PatternReplacement); 2]> =
    LazyLock::new(|| {
        let secret = format!(
            r#"(?im-u)({SECRET_KEY}{SEPARATOR})(?:"((?:[^"\\\r\n]|\\.)*)"|'((?:[^'\r\n]|'')*)'|(true|false|null|[-+.\d]+|\[\s*\]|\{{\s*\}})[ \t]*(?:[,}}\]\#]|\r?$)|(\S[^\r\n]*))"#
        );
        let webhook = r"(?i)https?://(?:[a-z0-9-]+\.)?discord(?:app)?\.com/api/webhooks/[^\s\x22',]+";
        let pattern = |pattern: &str| {
            Regex::new(pattern).expect("valid config redaction pattern")
        };
        [
            (pattern(webhook), |_, _| Some(b"{DISCORD_WEBHOOK}".to_vec())),
            (pattern(&secret), censor_config_secret),
        ]
    });

/// Secrets no pattern can cut out: under a secret's key, a table or list, a nested YAML block or
/// text over several lines; and a TOML table named after a secret.
static UNBOUNDED_CONFIG_SECRET: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r#"(?im-u){SECRET_KEY}{SEPARATOR}(?:[{{\[]\s*[^\s}}\]]|"""|'''|[|>][-+0-9]*[ \t]*(?:\#[^\n]*)?\r?$)|{SECRET_KEY}[ \t]*:[ \t]*(?:\#[^\n]*)?\r?\n(?:[ \t]+[^\s\#]|[ \t]*-[ \t])|^[ \t]*\[+[ \t"']*(?:[^\]\r\n]*[. \t"'])?{SECRET_KEY}[ \t]*\]"#
    ))
    .expect("valid unbounded config secret pattern")
});

/// Whether a key asks for the secret itself, not something about it such as its length.
static NAMES_SECRET: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)(?:token|secret|password|passwd|pass|pwd|key)["']?\s*[:=]\s*$"#,
    )
    .expect("valid secret key pattern")
});

fn censor_config_secret(_: &[u8], captures: &Captures<'_>) -> Option<Vec<u8>> {
    let prefix = &captures[1];
    let quoted =
        [(2, b"\""), (3, b"'")]
            .into_iter()
            .find_map(|(group, quote)| {
                captures.get(group).map(|value| (value.as_bytes(), quote))
            });
    if let Some((value, quote)) = quoted {
        let keep = value.is_empty() || is_literal(value);
        return (!keep).then(|| {
            [prefix, quote, b"{REDACTED}".as_slice(), quote].concat()
        });
    }
    if let Some(value) = captures.get(4) {
        let value = value.as_bytes();
        if is_literal(value) || !NAMES_SECRET.is_match(prefix) {
            return None;
        }
        let rest = &captures[0][prefix.len() + value.len()..];
        return Some([prefix, b"{REDACTED}".as_slice(), rest].concat());
    }
    Some([prefix, b"{REDACTED}".as_slice()].concat())
}

fn is_literal(value: &[u8]) -> bool {
    [b"true".as_slice(), b"false", b"null"]
        .iter()
        .any(|literal| value.eq_ignore_ascii_case(literal))
}

fn is_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn preceded_by_word(data: &[u8], captures: &Captures<'_>) -> bool {
    data[..captures.get_match().start()]
        .last()
        .is_some_and(|byte| is_word_byte(*byte))
}

fn censor_ipv4(data: &[u8], captures: &Captures<'_>) -> Option<Vec<u8>> {
    let address = captures.get_match();
    let before = &data[..address.start()];
    if before
        .last()
        .is_some_and(|byte| is_word_byte(*byte) || *byte == b'-')
        || data.get(address.end()).is_some_and(u8::is_ascii_digit)
        || data[address.end()..].starts_with(b".")
            && data.get(address.end() + 1).is_some_and(u8::is_ascii_digit)
        || before.ends_with(b"version ")
        || before.ends_with(b"version: ")
    {
        return None;
    }
    let octets = address
        .as_bytes()
        .split(|byte| *byte == b'.')
        .collect::<Vec<_>>();
    let exempt = matches!(
        octets.as_slice(),
        [b"127", ..]
            | [b"0", b"0", b"0", b"0"]
            | [b"1", b"0" | b"1", b"0" | b"1", b"1"]
            | [b"8", b"8", b"8" | b"4", b"8" | b"4"]
    );
    (!exempt).then(|| b"{IPV4_ADDRESS}".to_vec())
}

fn censor_ipv6(data: &[u8], captures: &Captures<'_>) -> Option<Vec<u8>> {
    let candidate = captures.get_match();
    if preceded_by_word(data, captures)
        || data
            .get(candidate.end())
            .is_some_and(|byte| is_word_byte(*byte))
    {
        return None;
    }
    let candidate = std::str::from_utf8(candidate.as_bytes()).ok()?;
    let address = candidate.split('%').next()?;
    address.parse::<Ipv6Addr>().ok()?;
    let loopback_or_unspecified = address
        .strip_suffix('1')
        .unwrap_or(address)
        .bytes()
        .all(|byte| byte == b'0' || byte == b':');
    (!loopback_or_unspecified).then(|| b"{IPV6_ADDRESS}".to_vec())
}

/// Censors the same kinds of data that mclogs filters out of uploaded logs: IPv4 and IPv6
/// addresses (other than loopback and well-known public DNS resolvers), usernames in home
/// directory paths and the `USERNAME` environment variable, and Minecraft session tokens.
///
/// Adapted from the log filters of mclogs (<https://github.com/aternosorg/mclogs>),
/// copyright (c) 2018-2024 Aternos GmbH, MIT license.
///
/// See `THIRD_PARTY.md`.
pub(crate) fn censor_log_patterns(data: Vec<u8>) -> Vec<u8> {
    apply_patterns(data, &LOG_PATTERNS)
}

fn censor_config_patterns(data: Vec<u8>) -> Option<Vec<u8>> {
    (!UNBOUNDED_CONFIG_SECRET.is_match(&data))
        .then(|| apply_patterns(data, &*CONFIG_PATTERNS))
}

fn apply_patterns(
    mut data: Vec<u8>,
    patterns: &[(Regex, PatternReplacement)],
) -> Vec<u8> {
    for (pattern, replacement) in patterns {
        let mut output = Vec::new();
        let mut copied = 0;
        for captures in pattern.captures_iter(&data) {
            if let Some(replacement) = replacement(&data, &captures) {
                let range = captures.get_match().range();
                output.extend_from_slice(&data[copied..range.start]);
                output.extend_from_slice(&replacement);
                copied = range.end;
            }
        }
        if copied > 0 {
            output.extend_from_slice(&data[copied..]);
            data = output;
        }
    }
    data
}

fn censor_log_text(text: String) -> String {
    match String::from_utf8(censor_log_patterns(text.into_bytes())) {
        Ok(text) => text,
        Err(error) => String::from_utf8_lossy(error.as_bytes()).into_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::{Redactor, censor_config_patterns, censor_log_text};
    use crate::state::{SavedMinecraftAccount, SavedSecrets};

    fn censor_config(text: &str) -> Option<String> {
        censor_config_patterns(text.as_bytes().to_vec())
            .map(|data| String::from_utf8(data).unwrap())
    }

    #[test]
    fn censors_config_secrets() {
        for (text, censored) in [
            ("botToken = \"abc.def.ghi\"", "botToken = \"{REDACTED}\""),
            (
                r#"{"apiKey": "sk-123", "enabled": true}"#,
                r#"{"apiKey": "{REDACTED}", "enabled": true}"#,
            ),
            (
                r#"{"requireToken": true, "password": "a\"b", "x": 1}"#,
                r#"{"requireToken": true, "password": "{REDACTED}", "x": 1}"#,
            ),
            (
                "database.password: hunter2",
                "database.password: {REDACTED}",
            ),
            ("db_pass=hunter2", "db_pass={REDACTED}"),
            ("rconPass: hunter2", "rconPass: {REDACTED}"),
            ("API Key = hunter2", "API Key = {REDACTED}"),
            ("password: ab,cd#ef gh\nx: 1", "password: {REDACTED}\nx: 1"),
            (
                "rcon.password=1234\r\nport=5",
                "rcon.password={REDACTED}\r\nport=5",
            ),
            ("password: \"unclosed", "password: {REDACTED}"),
            ("password: 'it''s'", "password: '{REDACTED}'"),
            (
                "url=https://discord.com/api/webhooks/123/abc-DEF_ghi",
                "url={DISCORD_WEBHOOK}",
            ),
            ("password = \"1234567890\"", "password = \"{REDACTED}\""),
            ("private_key = 'x,y'", "private_key = '{REDACTED}'"),
        ] {
            assert_eq!(censor_config(text).as_deref(), Some(censored));
        }
    }

    #[test]
    fn leaves_out_configs_whose_secrets_have_no_clear_end() {
        for text in [
            "auth:\n  token: |\n    abc\n    def\n",
            "auth:\n  password: >- # comment\r\n    abc\r\n",
            "secret = \"\"\"\nabc\ndef\"\"\"",
            "apiKey = '''\nabc'''",
            r#"{"token": {"access": "abc"}}"#,
            "{\n  \"token\": {\n    \"access\": \"abc\"\n  }\n}",
            "tokens = [\"abc\", \"def\"]",
            "tokens:\n- abc\n- def\n",
            "token:\n  id: abc\n  value: def\n",
            "[discord.token]\nvalue = \"abc\"\n",
        ] {
            assert_eq!(censor_config(text), None, "{text}");
        }
    }

    #[test]
    fn keeps_config_values_that_are_not_secrets() {
        for text in [
            "requireToken = true",
            "token = \"true\"",
            "tokenExpiry = 3600",
            "passwordLength: 12",
            "apiKey = \"\"",
            "rcon.password=\r\nrcon.port=25575",
            "password=\n[server]\nport=1",
            "tokens = []",
            "renderDistance = 12",
            "webhookEnabled=false",
            "compass = { shown = true }",
            "description = \"\"\"\nabc\"\"\"",
        ] {
            assert_eq!(censor_config(text).as_deref(), Some(text));
        }
    }

    #[test]
    fn hides_the_saved_accounts_and_the_computers_username() {
        let redactor = Redactor::new(
            SavedSecrets {
                minecraft: vec![SavedMinecraftAccount {
                    access_token: "access-Notch-1".into(),
                    refresh_token: "refresh-2".into(),
                    name: "Notch".into(),
                    id: uuid::Uuid::from_u128(
                        0x069a79f4_44e9_4726_a5be_fca90e38aaf5,
                    ),
                }],
                modrinth_sessions: vec!["mra_session".into(), String::new()],
            },
            Some("j.doe"),
        );
        let redact = |text: &str| {
            String::from_utf8(redactor.apply(text.into())).unwrap()
        };
        assert_eq!(
            redact("access-Notch-1 refresh-2 mra_session Notch joined"),
            "{MINECRAFT_TOKEN} {MINECRAFT_TOKEN} {MODRINTH_ACCESS_TOKEN} {MINECRAFT_USERNAME} joined"
        );
        assert_eq!(
            redact(
                "069a79f444e94726a5befca90e38aaf5 069a79f4-44e9-4726-a5be-fca90e38aaf5"
            ),
            "{MINECRAFT_UUID} {MINECRAFT_UUID}"
        );
        assert_eq!(
            redact(r"user.home=C:\Users\J.Doe, HOME=/home/j.doe"),
            r"user.home=C:\Users\{COMPUTER_USERNAME}, HOME=/home/{COMPUTER_USERNAME}"
        );
        assert_eq!(redact("USERNAME=j.doe"), "USERNAME={COMPUTER_USERNAME}");
        assert_eq!(redact("/srv/j.doe/x"), "/srv/{COMPUTER_USERNAME}/x");
    }

    #[test]
    fn censors_logins_in_addresses() {
        assert_eq!(
            censor("Using jdbc:mysql://root:hunter2@db.example.com/mc"),
            "Using jdbc:mysql://{CREDENTIALS}@db.example.com/mc"
        );
        for text in ["https://example.com:8080/a", "https://example.com/@me"] {
            assert_eq!(censor(text), text);
        }
    }

    fn censor(text: &str) -> String {
        censor_log_text(text.to_string())
    }

    #[test]
    fn censors_ipv4_addresses() {
        assert_eq!(
            censor("Connecting to 192.168.1.20, 25565"),
            "Connecting to {IPV4_ADDRESS}, 25565"
        );
        assert_eq!(
            censor("Joined 203.0.113.7:25565"),
            "Joined {IPV4_ADDRESS}:25565"
        );
    }

    #[test]
    fn keeps_exempt_ipv4_addresses_and_versions() {
        for text in [
            "Bound to 127.0.0.1:25565",
            "Listening on 0.0.0.0",
            "Resolver 1.1.1.1 and 8.8.4.4",
            "Loaded version 1.2.3.4",
            "Loaded version: 1.2.3.4",
            "Loaded mod-1.20.1.2",
            "Loaded v1.2.3.4",
            "Value 1.2.3.45678",
            "Loaded file/Pack Demo 1.2.3.4.6.zip",
        ] {
            assert_eq!(censor(text), text);
        }
    }

    #[test]
    fn censors_ipv6_addresses() {
        assert_eq!(
            censor("Connecting to [2001:db8::1]:25565"),
            "Connecting to [{IPV6_ADDRESS}]:25565"
        );
        assert_eq!(
            censor("Address fe80::1%eth0 is up"),
            "Address {IPV6_ADDRESS} is up"
        );
    }

    #[test]
    fn keeps_loopback_ipv6_and_timestamps() {
        for text in [
            "Bound to ::1",
            "Listening on ::",
            "[12:34:56] [Server thread/INFO]: Done",
            "Caused by: java.lang.Exception",
        ] {
            assert_eq!(censor(text), text);
        }
    }

    #[test]
    fn censors_usernames_in_paths() {
        assert_eq!(
            censor(r"Loading C:\Users\Steve\AppData\Roaming\x.jar"),
            r"Loading C:\Users\{COMPUTER_USERNAME}\AppData\Roaming\x.jar"
        );
        assert_eq!(
            censor(r#"{"path":"D:\\Users\\Steve\\x.jar"}"#),
            r#"{"path":"D:\\Users\\{COMPUTER_USERNAME}\\x.jar"}"#
        );
        assert_eq!(
            censor("Loading C:/Users/Steve/x.jar"),
            "Loading C:/Users/{COMPUTER_USERNAME}/x.jar"
        );
        assert_eq!(
            censor("Loading /home/steve/.minecraft/x.jar"),
            "Loading /home/{COMPUTER_USERNAME}/.minecraft/x.jar"
        );
        assert_eq!(
            censor("Loading /Users/steve/Library/x.jar"),
            "Loading /Users/{COMPUTER_USERNAME}/Library/x.jar"
        );
        assert_eq!(
            censor("Loading (/home/steve/x.jar)"),
            "Loading (/home/{COMPUTER_USERNAME}/x.jar)"
        );
        assert_eq!(censor("Loading a/home/steve/x"), "Loading a/home/steve/x");
        assert_eq!(
            censor("USERNAME=steve PATH=x"),
            "USERNAME={COMPUTER_USERNAME} PATH=x"
        );
    }

    #[test]
    fn censors_minecraft_tokens() {
        assert_eq!(
            censor("--username Steve --accessToken eyJ.abc.def --version 1.21"),
            "--username Steve --accessToken {MINECRAFT_ACCESS_TOKEN} --version 1.21"
        );
        assert_eq!(
            censor("Setting user: Steve (Session ID is token:eyJabc:0123abcd)"),
            "Setting user: Steve (Session ID is token:{MINECRAFT_ACCESS_TOKEN}:{MINECRAFT_UUID})"
        );
        assert_eq!(
            censor(r#"{"authToken":"abc","refreshToken":"def"}"#),
            r#"{"authToken":"{AUTH_TOKEN}","refreshToken":"{REFRESH_TOKEN}"}"#
        );
    }

    #[test]
    fn keeps_placeholders_stable() {
        let censored = censor(r"C:\Users\Steve\x --accessToken abc 10.0.0.5");
        assert_eq!(censor(&censored), censored);
    }
}
