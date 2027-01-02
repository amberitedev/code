# copal-run

A Rust library for running Minecraft from your own program: a launcher, a server panel, a Discord bot, a script that hosts a world for your friends.

Starting Minecraft is one line in any language. The rest is hard: getting the right Java, still having the server after your program restarts, sending a command and getting its answer, knowing that it froze or why it crashed, and copying a world while people play on it. copal-run does those parts, the same way for every Minecraft version and mod loader.

```rust
use std::time::Duration;

use copal_run::{Java, Output, Server, Start};

let java = Java::install(21, "java".as_ref(), |done, total| println!("{done} of {total}")).await?;
let run_folder = "servers/survival/run".as_ref();

let server = Start::new(java.path, "servers/survival", run_folder)
    .args(["-Xmx4G", "-jar", "server.jar", "nogui"])
    .start()
    .await?;

server.state().await?; // Starting, then Ready
server.run("list").await?; // "There are 0 of a max of 20 players online:"
server.stats().await?; // who is online, ticks per second, memory, whether it is frozen
Output::last(run_folder, 100).await?.read().await?; // the last 100 lines, then whatever is new
server.events().await?.next().await; // somebody joined, it printed something, it stops, ...

server.pause_saving(Duration::from_mins(10)).await?;
// Copy the world.
server.resume_saving().await?;

server.stop().await?;

// Later, from another program:
let server = Server::find(run_folder).await?;
let how = Server::ended(run_folder).await?; // stopped, crashed, out of memory, ...
```

It is async, on [tokio](https://tokio.rs), and built with [rsfx](https://github.com/ilaigibb/effect-rs), which brings [Effect](https://effect.website)'s way of working to Rust. Each call says in its type what can go wrong. You can drop any call halfway, such as with a timeout of your own, without losing a server or mixing up answers.

## Why use it

- **It holds nothing.** Your program can exit, crash or update. The server keeps running, and `find` picks it up again. A server that you start this way never runs without a record: Minecraft waits until its process is written down, and Java ends itself when that does not happen. If that record is lost later, the server is still found, because it has its output open until it ends. Everything but `kill` works then. With its output gone too, such as in an emptied run folder, nothing says that it runs. When the computer does not say whether a server still runs, you get that as an error, and no second one starts on its world. The server also locks `copal-run.lock` in its own folder while it runs, so a second one there ends before it opens the world, even when the record of the first is lost. A record only means something on its own computer, so do not share a run folder between two of them or between containers. A systemd service needs `KillMode=process`, or systemd ends the servers along with it.
- **Commands get their own answers**, over a [connection](#how-your-program-reaches-a-server) that needs no setting up and also works in a sandbox.
- **Live players and lag**, read straight from Minecraft. It costs the server next to nothing, prints nothing, and still answers while the server is frozen. `stack_trace` then says what it is stuck on.
- **How it ended**, even when nobody was watching: stopped, crashed and where the report is, never got ready, out of memory, or killed.
- **All output, in a file that stays small.** `Output` reads the last lines and every new one.
- **Safe backups.** Blocks, animals and everything else in the world's chunks stay as they are while you copy them. Saving comes back by itself if your program does not.
- **Java**: finds what is installed, and downloads what is missing from [Azul](https://www.azul.com).
- **Nothing is forgotten.** A server saves and stops when no program has been connected for 10 minutes.
- **Games too.** `Start::game` runs one, finds it again and closes it.
- **Ping any server**, yours or not. `Ping` asks how it is doing as the server list in the game does: its message, version, players, and how long an answer takes. Servers older than 1.7 too.
- **Your sandbox.** With `start_with` you start Java yourself, such as in a sandbox or as another user, and the rest works the same. Java reads one folder of the run folder, `agent/`, and writes in another, `java/`. Keep it out of the rest, and no mod can choose which process your program ends.
- **Saved data survives a power cut.** Minecraft writes what mods, maps, scores and raids save right over the old file, so a power cut in the middle loses it. The agent has it write a new file beside the old one, force that to the disk, and only then put it in its place. NeoForge does this by itself. Players and the world's settings are forced to the disk too. It saves as it always did where this cannot work: in a version that does not fit, in a file that is a link, and on Windows while another program reads the old file.
- **No hang while Minecraft loads its data.** Versions 1.16 to 1.18.2 now and then never finish starting, because several threads change one list that is not made for it. The agent gives them one that is.
- **Any version.** If Minecraft changes so much that commands no longer work, the server still runs and `state` says why. If only the stats no longer work, everything else does.

## How your program reaches a server

The server connects to your program, not the other way around. On the same computer, no program can connect to one in a Windows sandbox, except from another sandbox. The setting that opens the way out does not change that.

- **A note asks for it.** Your program listens on 127.0.0.1 and leaves an empty file in `agent/` in the run folder, with its port in the name. The agent looks for notes five times a second, connects, and the note goes away.
- **Pipes for a Windows sandbox.** Without an administrator, a sandbox cannot reach 127.0.0.1 either. Say with `Start::sandbox` which one your server is in, and every connection goes over two named pipes instead, which only that sandbox and your own user can open.
- **Players for a Windows sandbox.** On the same computer they cannot connect to its port either. `Server::bring_in` takes a player who connected to your program to Minecraft, and `Server::relay_udp` does that for a voice mod. Each address becomes a made-up 127.x.y.z, always the same one, so `/ban-ip` works and mods never see where somebody lives. When your program ends, the players are disconnected, and the server runs on.
- **Nothing to remember.** Every connection has a note of its own. A program that was restarted leaves a new one, and a note that a crashed program left leads nowhere. Any number of programs can be connected at once.
- **Both sides prove who they are.** Every start makes a new random token, which is in `agent/agent.properties` in the run folder. Any program can take a port, so each side proves that it knows the token, without sending it. The token is never in Java's arguments, in the output or in a crash report.
- **Questions and events.** You can ask several things at once. Commands run one after the other, but a slow one never holds up `state`, `stats` or `stack_trace`. The server also tells by itself when it is ready or stops, who is online, how it keeps up, and that it printed something.
- **Always there.** It is on before Minecraft loads, so you can follow a server that is still starting, and stop one safely. `server.properties` stays as it is.

## How it works

`Start` adds a small Java agent, `agent/`, to the server. It finds the method Minecraft's own RCON uses to run a command, by what the code does instead of by its name, so one agent fits every version and mod loader. Who is online and how long ticks take come from lists Minecraft already keeps for itself, found the same way. Tested on Windows or Linux with:

|          |                                                                               |
| -------- | ----------------------------------------------------------------------------- |
| Vanilla  | 1.6.4, 1.7.10, 1.8.9, 1.12.2, 1.16.5, 1.20.1, 1.21.1, 1.21.11, 26.4.1         |
| Paper    | 1.7.10, 1.8.8, 1.9.4, 1.11.2, 1.12.2, 1.16.5, 1.20.1, 1.21.1, 1.21.11, 26.4.1 |
| Fabric   | 1.16.5, 1.21.1, 26.4.1                                                        |
| Forge    | 1.7.10, 1.12.2, 1.20.1, 1.21.1                                                |
| NeoForge | 21.1, 26.4.1                                                                  |

Before 1.8 it cannot tell who is online or how the server keeps up. The rest works.

## Where it lives

copal-run is for anyone, and becomes its own tool later. For now it is developed in the repository of [Amberite](https://github.com/amberitedev/code), a Minecraft launcher that will be just one of its users. It is not on crates.io yet.

So that it can move out at any time, it stands alone:

- It uses no crate from that repository but rsfx, which has a repository of its own. That counts for its tests and build too.
- It reads no file outside this folder. Only its manifest takes versions and lints from the workspace, and Cargo writes those out when it packs the crate.
- Nothing in it is about Amberite: not a name, not an option, not a behavior.

CI checks the first two by building and testing the packed crate outside the repository, with only rsfx beside it.

## Developing

`agent/copal-run-agent.jar` is committed, so using copal-run needs no JDK. After changing the agent, run `./gradlew shadowJar` in `agent/` and commit the jar.

`tests/servers.rs` and `tests/game.rs` run real servers and a real game, so they start only by name: `cargo test -p copal-run --test servers`. `tests/get.sh` downloads them, and CI runs some on Linux and macOS.

## License

[MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
