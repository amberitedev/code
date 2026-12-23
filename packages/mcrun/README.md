# mcrun

Runs Minecraft servers and games from Rust, and does the hard parts for you.

```rust
use std::time::Duration;

use mcrun::{Java, Output, Server, Start};

let java = Java::install(21, "java".as_ref(), |done, total| println!("{done} of {total}"))?;
let run_folder = "servers/survival/run".as_ref();

let mut server = Start::new(java.path, "servers/survival", run_folder)
    .args(["-Xmx4G", "-jar", "server.jar", "nogui"])
    .start()?;

server.state()?; // Starting, then Ready
server.run("list")?; // "There are 0 of a max of 20 players online:"
server.stats()?; // who is online, ticks per second, memory, whether it is frozen
Output::last(run_folder, 100)?.read()?; // the last 100 lines, then whatever is new

server.pause_saving(Duration::from_mins(10))?;
// Copy the world.
server.resume_saving()?;

server.stop()?;

// Later, from another program:
let server = Server::find(run_folder)?;
let how = Server::ended(run_folder)?; // stopped, crashed, out of memory, ...
```

- **It holds nothing.** Your program can exit, crash or update. The server keeps running, and `find` picks it up again. A systemd service needs `KillMode=process` for that, or systemd ends the servers along with it.
- **Commands get their own answers**, over RCON that is on before Minecraft loads. It needs no settings, listens on this computer only and has a new random password every start.
- **Live players and lag**, read straight from Minecraft. It costs the server next to nothing, prints nothing, and still answers while the server is frozen. `stack_trace` then says what it is stuck on.
- **How it ended**, even when nobody was watching: stopped, crashed and where the report is, never got ready, out of memory, or killed.
- **All output, in a file that stays small.** `Output` reads the last lines and every new one.
- **Safe backups.** Blocks, animals and everything else in the world's chunks stay as they are while you copy them. Saving comes back by itself if your program does not.
- **Java**: finds what is installed, and downloads what is missing from [Azul](https://www.azul.com).
- **Nothing is forgotten.** A server saves and stops when no program has been connected for 10 minutes.
- **Games too.** `Start::game` runs one, finds it again and closes it.
- **Your sandbox.** With `start_with` you start Java yourself, such as in a sandbox or as another user, and the rest works the same.
- **Any version.** If Minecraft changes so much that commands no longer work, the server still runs and `state` says why. If only the stats no longer work, everything else does.

## How it works

`Start` adds a small Java agent, `agent/`, to the server. It finds the method Minecraft's own RCON uses to run a command, by what the code does instead of by its name, so one agent fits every version and mod loader. Who is online and how long ticks take come from lists Minecraft already keeps for itself, found the same way. Tested on Windows with:

|          |                                                        |
| -------- | ------------------------------------------------------ |
| Vanilla  | 1.8.9, 1.12.2, 1.16.5, 1.20.1, 1.21.1, 1.21.11, 26.4.1 |
| Paper    | 1.12.2, 1.16.5, 1.20.1, 1.21.1, 1.21.11, 26.4.1        |
| Fabric   | 1.16.5, 1.21.1, 26.4.1                                 |
| Forge    | 1.12.2, 1.20.1, 1.21.1                                 |
| NeoForge | 21.1, 26.4.1                                           |

The agent speaks normal RCON, so other RCON clients work too: the port is in `port` and the password in `agent.properties`, both in the run folder.

## Developing

`agent/mcrun-agent.jar` is committed, so using mcrun needs no JDK. After changing the agent, run `./gradlew shadowJar` in `agent/` and commit the jar.

`tests/servers.rs` and `tests/game.rs` run real servers and a real game. `tests/get.sh` downloads them, and CI runs some on Linux and macOS.

## License

[MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
