# mcrun

Runs Minecraft servers from Rust, and does the hard parts for you.

```rust
use mcrun::{Server, Start};

let mut server = Start::new("java", "servers/survival", "servers/survival/run")
    .args(["-Xmx4G", "-jar", "server.jar", "nogui"])
    .start()?;

server.state()?; // Starting, then Ready
server.run("list")?; // "There are 0 of a max of 20 players online:"
server.stats()?; // who is online, ticks per second, tick times, memory
server.stop()?;

// Later, from another program:
let server = Server::find("servers/survival/run".as_ref())?;
```

- **It holds nothing.** Your program can exit, crash or update. The server keeps running, and `find` picks it up again.
- **Commands get their own answers**, over RCON that is on before Minecraft loads. It needs no settings, listens on this computer only and has a new random password every start.
- **Live players and lag**, read straight from Minecraft. It costs the server next to nothing, prints nothing, and still answers while the server is frozen.
- **Nothing is forgotten.** A server saves and stops when no program has been connected for 10 minutes.
- **Any version.** If Minecraft changes so much that commands no longer work, the server still runs and `state` says why. If only the stats no longer work, everything else does.

## How it works

`Start` adds a small Java agent, `agent/`, to the server. It finds the method Minecraft's own RCON uses to run a command, by what the code does instead of by its name, so one agent fits every version and mod loader. Who is online and how long ticks take come from lists Minecraft already keeps for itself, found the same way. Tested on Windows with:

| | |
| --- | --- |
| Vanilla | 1.8.9, 1.12.2, 1.16.5, 1.20.1, 1.21.1, 1.21.11, 26.4.1 |
| Paper | 1.12.2, 1.16.5, 1.20.1, 1.21.1, 1.21.11, 26.4.1 |
| Fabric | 1.16.5, 1.21.1, 26.4.1 |
| Forge | 1.12.2, 1.20.1, 1.21.1 |
| NeoForge | 21.1, 26.4.1 |

The agent speaks normal RCON, so other RCON clients work too: the port is in `port` and the password in `agent.properties`, both in the run folder.

## Developing

`agent/mcrun-agent.jar` is committed, so using mcrun needs no JDK. After changing the agent, run `./gradlew shadowJar` in `agent/` and commit the jar.

A Minecraft server that crashes ends with exit code 0, the same as one that was stopped. Look for a new file in `crash-reports` instead.

`tests/servers.rs` runs real servers and says how to point it at them.

## License

[MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
