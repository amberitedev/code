//! What comes out for three versions of a file: the old pack's, yours and the new pack's.

use config_merge::{Format, Merged, SetBy, merge_file};

struct Case {
    what: &'static str,
    file: &'static str,
    old: &'static str,
    yours: &'static str,
    new: &'static str,
    /// The text, and a line per setting: who set it, its name, its value and the value that lost.
    want: Option<(&'static str, &'static [&'static str])>,
}

#[test]
fn cases() {
    let mut wrong = Vec::new();
    for case in CASES {
        let got = Format::of(case.file).and_then(|format| {
            merge_file(format, case.old, case.yours, case.new)
        });
        let got = got.map(|file| {
            let settings: Vec<_> = file
                .settings
                .iter()
                .map(|(name, merged)| line(&name.to_string(), merged))
                .collect();
            (file.text, settings)
        });
        let want = case.want.map(|(text, settings)| {
            let settings = settings.iter().map(|&line| line.to_owned());
            (text.to_owned(), settings.collect())
        });
        if got != want {
            wrong.push(format!("{}\n got {got:?}\nwant {want:?}", case.what));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n\n"));
}

/// Each `{` can hold a name of many parts, so a few kB would be thousands of levels.
#[test]
fn a_file_too_deep_to_read_is_no_crash() {
    let open = format!("{} = {{", ["a"; 78].join(".") + ".\"}\"").repeat(40);
    let toml = format!("{open}{}", "}".repeat(40));
    let json = format!("{}1{}", r#"{"a":"#.repeat(9000), "}".repeat(9000));
    for (format, old, deep) in
        [(Format::Toml, "a = 1", toml), (Format::Json, "{}", json)]
    {
        assert_eq!(merge_file(format, old, old, &deep), None);
    }
}

fn line(name: &str, merged: &Merged<String>) -> String {
    let by = match merged.by {
        SetBy::You => "you",
        SetBy::Pack => "pack",
    };
    let [value, lost] = [&merged.value, &merged.lost]
        .map(|value| value.as_deref().unwrap_or("nothing"));
    format!("{by}: {name} = {value}, not {lost}")
}

const CASES: &[Case] = &[
    Case {
        what: "your [section] goes into the pack's { }",
        file: "config/a.toml",
        old: "s = {}\nz = 1\n",
        yours: "z = 1\n\n[s.child]\n# mine\nx = 2\n",
        new: "s = {}\nz = 2\n",
        want: Some((
            "s = { child = { x = 2 } }\nz = 2\n",
            &["you: s.child.x = 2, not nothing"],
        )),
    },
    Case {
        what: "your [[list]] goes into the pack's { }",
        file: "config/a.toml",
        old: "s = { r = [] }\nz = 1\n",
        yours: "z = 1\n\n[[s.r]]\nx = 1\n\n[[s.r]]\nx = 2\n",
        new: "s = { r = [] }\nz = 2\n",
        want: Some((
            "s = { r = [{ x = 1 }, { x = 2 }] }\nz = 2\n",
            &["you: s.r = [{ x = 1 }, { x = 2 }], not nothing"],
        )),
    },
    Case {
        what: "your empty [section] in place of a value",
        file: "config/a.toml",
        old: "s = 1\nz = 1\n",
        yours: "z = 1\n\n[s]\n",
        new: "s = 1\nz = 2\n",
        want: Some(("s = {}\nz = 2\n", &["you: s = {}, not nothing"])),
    },
    Case {
        what: "the same pack again: your file stays, with what the mod wrote and you removed",
        file: "config/c2me.toml",
        old: "version = 3\nthreads = 4\n[io]\nasync = true\ncache = 1\n",
        yours: "# by C2ME\nversion = 4\nthreads = 12\n\n[io]\n\tasync = true\n\textra = \"default\"\n",
        new: "version = 3\nthreads = 4\n[io]\nasync = true\ncache = 1\n",
        want: Some((
            "# by C2ME\nversion = 4\nthreads = 12\n\n[io]\n\tasync = true\n\textra = \"default\"\n",
            &[],
        )),
    },
    Case {
        what: "the same pack again, where only the date on top is new",
        file: "config/ferritecore.mixin.properties",
        old: "#Mon\nreplaceNeighborLookup = true\ndedupQuads = true\n",
        yours: "# Replace the blockstate neighbor table\nreplaceNeighborLookup = false\n",
        new: "#Tue\nreplaceNeighborLookup = true\ndedupQuads = true\n",
        want: Some((
            "# Replace the blockstate neighbor table\nreplaceNeighborLookup = false\n",
            &[],
        )),
    },
    Case {
        what: "you changed one setting and the pack three others: you get all four",
        file: "config/a.json",
        old: r#"{"a": 1, "b": 1, "c": {"d": 1, "e": 1}}"#,
        yours: r#"{"a": 2, "b": 1, "c": {"d": 1, "e": 1}}"#,
        new: "{\n\t\"c\": {\"e\": 3, \"d\": 3},\n\t\"b\": 3,\n\t\"a\": 1\n}\n",
        want: Some((
            "{\n\t\"c\": {\"e\": 3, \"d\": 3},\n\t\"b\": 3,\n\t\"a\": 2\n}\n",
            &["you: a = 2, not nothing"],
        )),
    },
    Case {
        what: "both changed the same setting: yours wins and the pack's is named",
        file: "a.json",
        old: r#"{"a": 1}"#,
        yours: r#"{"a": 2}"#,
        new: r#"{"a": 3}"#,
        want: Some((r#"{"a": 2}"#, &["you: a = 2, not 3"])),
    },
    Case {
        what: "the same values in other words are no change",
        file: "a.json",
        old: r#"{"a": 10, "b": [1, {"x": 1, "y": 2}], "c": "é", "d": 0}"#,
        yours: r#"{"c":"\u00e9","b":[1.0,{"y":2,"x":1}],"d":-0.0,"a":1e1}"#,
        new: r#"{"a": 11, "b": [], "c": "", "d": 1}"#,
        want: Some((r#"{"a": 11, "b": [], "c": "", "d": 1}"#, &[])),
    },
    Case {
        what: "a big number differs in its last digit",
        file: "a.json",
        old: r#"{"seed": 9007199254740992}"#,
        yours: r#"{"seed": 9007199254740993}"#,
        new: r#"{"seed": 1}"#,
        want: Some((
            r#"{"seed": 9007199254740993}"#,
            &["you: seed = 9007199254740993, not 1"],
        )),
    },
    Case {
        what: "you and the pack changed it to the same",
        file: "a.json",
        old: r#"{"a": 1}"#,
        yours: r#"{"a": 2}"#,
        new: r#"{"a": 2.0}"#,
        want: Some((r#"{"a": 2.0}"#, &[])),
    },
    Case {
        what: "a list is one value, never mixed",
        file: "a.json",
        old: r#"{"a": [1, 2], "b": [1]}"#,
        yours: r#"{"a": [1, 2, 3], "b": [1]}"#,
        new: r#"{"a": [0, 1, 2], "b": [1, 4]}"#,
        want: Some((
            r#"{"a": [1, 2, 3], "b": [1, 4]}"#,
            &["you: a = [1, 2, 3], not [0, 1, 2]"],
        )),
    },
    Case {
        what: "the new pack no longer has the setting you changed",
        file: "a.json",
        old: r#"{"a": 1, "b": 1}"#,
        yours: r#"{"a": 2, "b": 1}"#,
        new: r#"{"b": 1}"#,
        want: Some((r#"{"b": 1}"#, &["pack: a = nothing, not 2"])),
    },
    Case {
        what: "the pack removed a setting you left alone",
        file: "a.json",
        old: r#"{"a": 1, "b": 1}"#,
        yours: r#"{"a": 1, "b": 1}"#,
        new: r#"{"b": 1}"#,
        want: Some((r#"{"b": 1}"#, &[])),
    },
    Case {
        what: "the file's own version is the pack's",
        file: "a.json",
        old: r#"{"configVersion": 1, "x": {"schema_version": "1"}, "protocolVersion": 1}"#,
        yours: r#"{"configVersion": 2, "x": {"schema_version": "2"}, "protocolVersion": 2}"#,
        new: r#"{"configVersion": 3, "x": {"schema_version": "3"}, "protocolVersion": 3}"#,
        want: Some((
            r#"{"configVersion": 3, "x": {"schema_version": "3"}, "protocolVersion": 2}"#,
            &[
                "pack: configVersion = 3, not 2",
                "you: protocolVersion = 2, not 3",
                "pack: x.schema_version = \"3\", not \"2\"",
            ],
        )),
    },
    Case {
        what: "a version neither pack has is not added",
        file: "a.json",
        old: r#"{"a": 1}"#,
        yours: r#"{"a": 2, "version": 4}"#,
        new: r#"{"a": 1, "b": 1}"#,
        want: Some((
            r#"{"a": 2, "b": 1}"#,
            &["you: a = 2, not nothing", "pack: version = nothing, not 4"],
        )),
    },
    Case {
        what: "a setting the old pack did not have and the new one does",
        file: "a.json",
        old: r#"{"a": 1}"#,
        yours: r#"{"a": 1, "b": 2}"#,
        new: r#"{"a": 1, "b": 3}"#,
        want: Some((r#"{"a": 1, "b": 3}"#, &["pack: b = 3, not 2"])),
    },
    Case {
        what: "what only you have is added where it belongs",
        file: "a.json",
        old: "{\"mobs\": {\"cow\": 1}, \"empty\": {}}",
        yours: "{\"mobs\": {\"pig\": 2, \"cow\": 1, \"ant\": [\n3]}, \"empty\": {\"x\": 4}, \"mine\": {\"deep\": {\"y\": 5}}}",
        new: "{\r\n  \"mobs\": {\r\n    \"cow\": 9\r\n  },\r\n  \"empty\": {}\r\n}",
        want: Some((
            "{\r\n  \"mobs\": {\r\n    \"cow\": 9,\r\n    \"pig\": 2,\r\n    \"ant\": [\n3]\r\n  },\r\n  \"empty\": {\r\n    \"x\": 4\r\n  },\r\n  \"mine\": {\"deep\": {\"y\": 5}}\r\n}",
            &[
                "you: empty.x = 4, not nothing",
                "you: mine.deep.y = 5, not nothing",
                "you: mobs.ant = [\n3], not nothing",
                "you: mobs.pig = 2, not nothing",
            ],
        )),
    },
    Case {
        what: "an empty section you added counts, also in one that was empty",
        file: "a.json",
        old: r#"{"hud": {}, "a": 1, "z": 1}"#,
        yours: r#"{"hud": {"clock": {}}, "a": {}, "rule": {"type": "x", "when": {}}, "z": 1}"#,
        new: r#"{"hud": {}, "a": 1, "z": 2}"#,
        want: Some((
            "{\"hud\": {\"clock\": {}}, \"a\": {}, \"z\": 2, \"rule\": {\"type\": \"x\", \"when\": {}}}",
            &[
                "you: a = {}, not nothing",
                "you: hud.clock = {}, not nothing",
                "you: rule.type = \"x\", not nothing",
                "you: rule.when = {}, not nothing",
            ],
        )),
    },
    Case {
        what: "a section you emptied is filled again, and named",
        file: "a.json",
        old: r#"{"s": {"a": 1}, "z": 1}"#,
        yours: r#"{"s": {}, "z": 1}"#,
        new: r#"{"s": {"a": 1}, "z": 2}"#,
        want: Some((
            r#"{"s": {"a": 1}, "z": 2}"#,
            &["pack: s = nothing, not {}", "pack: s.a = 1, not nothing"],
        )),
    },
    Case {
        what: "a section you emptied, which the pack filled with something else",
        file: "a.json",
        old: r#"{"s": {"a": 1}, "t": 1}"#,
        yours: r#"{"s": {}, "t": {}}"#,
        new: r#"{"s": {"b": 1}, "t": {"c": 1}}"#,
        want: Some((
            r#"{"s": {"b": 1}, "t": {"c": 1}}"#,
            &["pack: s = nothing, not {}", "pack: t = nothing, not {}"],
        )),
    },
    Case {
        what: "the pack only added an empty section",
        file: "a.json",
        old: r#"{"z": 1}"#,
        yours: r#"{"z": 5}"#,
        new: r#"{"z": 1, "b": {}}"#,
        want: Some((r#"{"z": 5, "b": {}}"#, &["you: z = 5, not nothing"])),
    },
    Case {
        what: "a section only you have keeps its own version",
        file: "a.json",
        old: r#"{"z": 1}"#,
        yours: r#"{"z": 1, "mine": {"version": "1.2"}}"#,
        new: r#"{"z": 2}"#,
        want: Some((
            r#"{"z": 2, "mine": {"version": "1.2"}}"#,
            &["you: mine.version = \"1.2\", not nothing"],
        )),
    },
    Case {
        what: "an empty file is what a crash leaves",
        file: "a.toml",
        old: "a = 1\n",
        yours: "",
        new: "a = 1\n",
        want: None,
    },
    Case {
        what: "TOML: an empty section you added",
        file: "a.toml",
        old: "z = 1\n",
        yours: "z = 1\n\n# why\n[mine]\n",
        new: "z = 2\n",
        want: Some((
            "z = 2\n\n# why\n[mine]\n",
            &["you: mine = {}, not nothing"],
        )),
    },
    Case {
        what: "TOML: a name as only version 1.1 writes it",
        file: "a.toml",
        old: "z = 1\n",
        yours: "z = 1\n\"\\x6d\" = 1\n",
        new: "z = 2\n",
        want: None,
    },
    Case {
        what: "TOML of version 1.1, which mods cannot read",
        file: "a.toml",
        old: "z = 1\nr = []\n",
        yours: "z = 1\nr = [{ a = 1,\n b = 2 }]\n",
        new: "z = 2\nr = []\n",
        want: None,
    },
    Case {
        what: "a section the pack removed does not come back for what you added to it",
        file: "a.json",
        old: r#"{"a": 1, "mobs": {"cow": 1}}"#,
        yours: r#"{"a": 1, "mobs": {"cow": 1, "pig": 2}}"#,
        new: r#"{"a": 1}"#,
        want: Some((r#"{"a": 1}"#, &["pack: mobs.pig = nothing, not 2"])),
    },
    Case {
        what: "a setting became a section, and a section a setting",
        file: "a.json",
        old: r#"{"a": 1, "b": {"c": 1}}"#,
        yours: r#"{"a": 2, "b": {"c": 2, "d": 2}}"#,
        new: r#"{"a": {"x": 1}, "b": 3}"#,
        want: Some((
            r#"{"a": {"x": 1}, "b": 3}"#,
            &[
                "pack: a = nothing, not 2",
                "pack: b.c = nothing, not 2",
                "pack: b.d = nothing, not 2",
            ],
        )),
    },
    Case {
        what: "a setting missing from your file comes back, and is named",
        file: "a.json",
        old: r#"{"a": 1, "b": 1}"#,
        yours: r#"{"a": 1}"#,
        new: r#"{"a": 1, "b": 2}"#,
        want: Some((r#"{"a": 1, "b": 2}"#, &["pack: b = 2, not nothing"])),
    },
    Case {
        what: "the invisible mark at the start of the pack's file stays",
        file: "a.json",
        old: r#"{"a": 1}"#,
        yours: r#"{"a": 2}"#,
        new: "\u{feff}{\"a\": 1, \"b\": 1}",
        want: Some((
            "\u{feff}{\"a\": 2, \"b\": 1}",
            &["you: a = 2, not nothing"],
        )),
    },
    Case {
        what: "a setting that is there twice",
        file: "a.json",
        old: r#"{"a": 1}"#,
        yours: r#"{"a": 2, "a": 3}"#,
        new: r#"{"a": 1}"#,
        want: None,
    },
    Case {
        what: "a setting twice in the new file, inside a list",
        file: "a.json",
        old: r#"{"a": 1}"#,
        yours: r#"{"a": 2}"#,
        new: r#"{"a": 1, "b": [{"c": 1, "c": 2}]}"#,
        want: None,
    },
    Case {
        what: "JSON with comments",
        file: "a.json5",
        old: r#"{"a": 1}"#,
        yours: r#"{"a": 2}"#,
        new: "{\n  // why\n  \"a\": 1\n}",
        want: None,
    },
    Case {
        what: "a list instead of settings",
        file: "a.json",
        old: "[1]",
        yours: "[2]",
        new: "[3]",
        want: None,
    },
    Case {
        what: "your file was cut off",
        file: "a.json",
        old: r#"{"a": 1}"#,
        yours: r#"{"a": "#,
        new: r#"{"a": 1}"#,
        want: None,
    },
    Case {
        what: "a format nobody knows",
        file: "config/a.cfg",
        old: "a=1",
        yours: "a=2",
        new: "a=1",
        want: None,
    },
    Case {
        what: "TOML keeps its comments and order",
        file: "a.toml",
        old: "a = 1\n[s]\nb = 1\nc = 'x'\n",
        yours: "a = 2\n[s]\nc = 'y'\nb = 1\n",
        new: "# top\na = 1 # one\n\n#about s\n[s]\n\t#about c\n\tc = \"x\" # two\n\tb = 3\n# end\n",
        want: Some((
            "# top\na = 2 # one\n\n#about s\n[s]\n\t#about c\n\tc = 'y' # two\n\tb = 3\n# end\n",
            &["you: a = 2, not nothing", "you: s.c = 'y', not nothing"],
        )),
    },
    Case {
        what: "TOML in other words, and with Windows line ends",
        file: "a.toml",
        old: "s.a = 0x10\ns.b = 1.0\ns.c = 1\n",
        yours: "s = { c = 2, b = 1, a = 16 }\n",
        new: "[s]\r\na = 17\r\nb = 2.0\r\nc = 1 # c\r\n",
        want: Some((
            "[s]\r\na = 17\r\nb = 2.0\r\nc = 2 # c\r\n",
            &["you: s.c = 2, not nothing"],
        )),
    },
    Case {
        what: "TOML: what only you have is added with its comment",
        file: "a.toml",
        old: "[mobs]\ncow = 1\n",
        yours: "[mobs]\n#mine\npig = 2 # two\ncow = 1\n\n#more\n[mobs.deep]\nx = 1\n\n[other]\ny = [1,\n  2]\n",
        new: "[mobs]\ncow = 3\n\n[last]\nz = 1\n",
        want: Some((
            "[mobs]\ncow = 3\n#mine\npig = 2 # two\n\n#more\n[mobs.deep]\nx = 1\n\n[last]\nz = 1\n\n[other]\ny = [1,\n  2]\n",
            &[
                "you: mobs.deep.x = 1, not nothing",
                "you: mobs.pig = 2, not nothing",
                "you: other.y = [1,\n  2], not nothing",
            ],
        )),
    },
    Case {
        what: "TOML: a list of sections is one value, and stays in its place",
        file: "a.toml",
        old: "[[r]]\nx = 1\n[z]\na = 1\n",
        yours: "[z]\na = 1\n[[r]]\nx = 1\n[[r]]\nx = 2\n[r.s]\ny = 1\n",
        new: "# rules\n[[r]]\nx = 3\n\n[z]\na = 2\n",
        want: Some((
            "# rules\n[[r]]\nx = 1\n[[r]]\nx = 2\n[r.s]\ny = 1\n\n[z]\na = 2\n",
            &[
                "you: r = [{ x = 1 }, { x = 2, s = { y = 1 } }], not [{ x = 3 }]",
            ],
        )),
    },
    Case {
        what: "TOML: an empty list you filled, which the mod wrote as sections",
        file: "a.toml",
        old: "[s]\nr = []\nq = 1\n",
        yours: "[s]\nq = 1\n[[s.r]]\nx = 1\n",
        new: "[s]\n# rules\nr = [] # none\nq = 2\n\n[z]\na = 1\n",
        want: Some((
            "[s]\nq = 2\n# rules\n[[s.r]] # none\nx = 1\n\n[z]\na = 1\n",
            &["you: s.r = [{ x = 1 }], not nothing"],
        )),
    },
    Case {
        what: "TOML: a list of sections you emptied",
        file: "a.toml",
        old: "[[r]]\nx = 1\n",
        yours: "r = []\n",
        new: "a = 1\n# rules\n[[r]]\nx = 1\n",
        want: Some(("a = 1\n# rules\nr = []\n", &["you: r = [], not nothing"])),
    },
    Case {
        what: "TOML that has a setting twice",
        file: "a.toml",
        old: "a = 1\n",
        yours: "a = 2\na = 3\n",
        new: "a = 1\n",
        want: None,
    },
    Case {
        what: "properties: the date on top is no change, and lines stay as they are",
        file: "a.properties",
        old: "#Mon\na=1\nb=1\n",
        yours: "#Tue\nb = 1\na:2\n",
        new: "#Wed\n! note\nb = 3\na = 1",
        want: Some((
            "#Wed\n! note\nb = 3\na = 2",
            &["you: a = 2, not nothing"],
        )),
    },
    Case {
        what: "properties: escapes, a value over two lines, and one only you have",
        file: "a.properties",
        old: "a\\ b=x\nc=\\u00e9\n",
        yours: "a\\ b=x\\\r\n   y\r\nc=é\r\nmine: z\r\n",
        new: "a\\u0020b=x\nc=w",
        want: Some((
            "a\\u0020b=x\\\r\n   y\nc=w\nmine: z\n",
            &[
                "you: a b = x\\\r\n   y, not nothing",
                "you: mine = z, not nothing",
            ],
        )),
    },
    Case {
        what: "properties that have a setting twice",
        file: "a.properties",
        old: "a=1\n",
        yours: "a=2\n",
        new: "a=1\na=1\n",
        want: None,
    },
    Case {
        what: "properties with a line that is no setting",
        file: "a.properties",
        old: "a=1\n",
        yours: "a=2\n",
        new: "a=1\nhello there\n",
        want: None,
    },
    Case {
        what: "properties that stop in the middle of a value",
        file: "a.properties",
        old: "a=1\n",
        yours: "a=2\\",
        new: "a=1\nb=1\n",
        want: None,
    },
];
