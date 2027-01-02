Library for sandboxing Minecraft instances for modded game launchers

This began as [`modrinth-sandbox`](https://github.com/modrinth/code/tree/main/packages/modrinth-sandbox), by Rinth, Inc.

```rust,no_run
use anyhow::{Context, Result};
use copal_sandbox::{minecraft::MinecraftCommand, SandboxEnv};

#[tokio::main]
async fn main() -> Result<()> {
	// Handle sandbox setup when this executable is launched as a helper.
	if copal_sandbox::helper::run_default()? {
		return Ok(());
	}

	// Create the sandbox.
	let sandbox_env = SandboxEnv::new()
		.await
		.context("creating sandbox environment")?;
	let mut command = MinecraftCommand::default();
	command.jre_path = "/path/to/the/jre".into();
	command.classpath = vec!["/path/to/minecraft.jar".into()];
	command.instance_path = "/path/to/instance".into();
	command.label = "the-instance-id".into();
	command.app_container_name = "MyLauncherSandbox".into();
	command.private_dir = "/path/to/private/the-instance-id".into();
	// etc.

	// Spawn Minecraft.
	let command = copal_sandbox::minecraft::setup_minecraft_command(command)
		.await
		.context("creating Minecraft sandbox command")?;
	let mut minecraft_process = sandbox_env
		.spawn(command)
		.await
		.context("running Minecraft")?;
	// Minecraft is now running in a sandbox.

	// Wait for the user to close the game.
	minecraft_process.wait().await?;
	Ok(())
}
```

The goal of this crate is to make it stupid simple to run a Minecraft instance inside a sandbox _the right way_. Sandboxing isolates the game process from the user's real machine, so that mods and other game code is unable to access sensitive user resources, like browser cookies or login tokens; this prevents malicious mods from reading such information, or performing other sensitive actions.

Sandboxing aims to be minimally invasive to the game, so most mods should continue working fine. This means we generally do not restrict access to the network, microphone, controller, or other hardware. Mods which read files outside of the instance directory may require changes to work properly.

# Architecture

We use OS-specific primitives to perform sandboxing, that is:

- Windows [AppContainers]
- macOS [Seatbelt]
- Linux
  - In Flatpak: the [`org.freedesktop.portal.Flatpak`] portal
  - Outside of Flatpak: [Bubblewrap]

Each platform has its own specific capabilities, but we abstract over that using the `SandboxCommand`, which is a platform-independent way to configure:

- What command you want to run in a sandbox
- What capabilities you allow inside the sandbox
- What files are exposed inside the sandbox

The general flow of spawning a sandboxed process is:

- Call `helper::run_default`

  This handles sandbox setup when the application is relaunched as a helper process. If it returns `true`, exit without continuing normal application startup.

- Create a `SandboxEnv`

  This ensures that we have the right dependencies to actually perform sandboxing. On most platforms this should always be successful, but on Linux we may be missing `bwrap` - this is our chance to inform the user that they're missing dependencies.

  A service has no desktop, so it uses `SandboxEnv::without_desktop`. On Linux that needs only `bwrap`, which can be one of your own, and no `XDG_RUNTIME_DIR` or `xdg-dbus-proxy`.

- Create a `SandboxCommand`

  This sets up the sandboxing configuration and describes what we actually want to run.

- Run `SandboxEnv::spawn`

  This starts the sandboxed process, and gives us back a `SandboxChild`, which we can use to wait for process termination, or kill the process, or anything else we need to do.

# What a sandbox may do

`SandboxRules` is the whole answer, and a rule that isn't set allows nothing. What games and servers get by default is in one file, [`default_rules.rs`](src/default_rules.rs), with a reason next to what isn't obvious. When a mod turns out to need something, that is the place to add it.

The backends only translate the rules. Each one names every rule, so a new one doesn't compile until all of them say what it means there, and `backend/tests.rs` until it has a test. What a system can't do:

- Windows can't keep a sandbox from the `desktop`, and `this_computer` is only for Java. See below.
- Linux can't tell `internet` from `this_computer`, so a start with only one of them fails.
- macOS can't keep a program with `internet` from `this_computer` when it writes the address as `::ffff:127.0.0.1`, as Java does. Only a rule against all of IPv6 would.

# One sandbox cannot reach another

On Linux and macOS each process gets its own rules. macOS lets programs of one account share a port, so name the ports of your launcher and of other servers in `SandboxRules::never_listen`, or a server could take their visitors. On Windows every sandbox has the same AppContainer identity, because two identities can't connect to each other and a game could then not join a server on the same computer. What keeps them apart is a label per game or server:

- Folders are given to the label.
- The process, its threads, its token and the processes it starts can be opened only by its label.
- Home, app data and temporary files are in a folder of its own.

Windows writes the right to a folder on every file in it, which takes seconds for a large server, and each start takes the rights of ended sandboxes back. For folders in `keep_access` they stay, and later starts only look for files without it. Such a folder gets a random label of its own in place of the sandbox's, and only the same label with the same folder at the same path gets that one again. So what is left after a server is deleted or its id is used again opens nothing. Something copied out of such a folder with its permissions, or moved out of it, stays open to that sandbox: call `SandboxEnv::take_back_access` on it before anything else uses it. That also takes the rights on the folder itself away.

What every sandbox on Windows still shares:

- The identity's own folder in `%LOCALAPPDATA%\Packages` and its registry. Nothing we set points there, but a program that asks Windows for its app data folder gets it.
- The names of the files next to a granted folder, and next to each folder above it, except at the top of a drive, in `C:\Users`, and in a folder that only an administrator can open up.
- Objects in memory that have a name, such as a mutex or a shared piece of memory. Another sandbox that knows the name can open them.
- Window messages and the clipboard. Not tested. A program without a desktop, such as a service, gives each sandbox a hidden one of its own, without the clipboard. What they still share there is Windows' list of names for window messages. One sandbox can fill it until the computer restarts, and then no program of a service can make windows with Java. They do still start.
- Read-only files passed as shared, such as Java and the game's libraries.
- Folders that are given to several of them, such as the skins every Minecraft instance downloads into.

A sandbox often can't connect to a program outside of it on the same computer: not without `this_computer`, and on Windows also not by the computer's network address. For the few it needs, such as the launcher itself, put them in `local_programs` and use the address that `LocalPrograms::allow` returns. Our Java agent listens at that address inside of the sandbox, and passes each connection on over pipes that only this sandbox can open. So when the launcher closes while a game runs, another game can't take its place and hear what this one says. Another sandbox can connect to that address too if it knows it, so let these programs check who they talk to. This works only for a program with `is_jvm`, and for as long as the program that started the sandbox runs. The next run of that program can only make its own service work again, with `SavedSandbox::resume`. In a Flatpak, where no game outlives the launcher, these are plain addresses of the computer.

On Linux and macOS the pipes are named pipes in a folder, and not Unix sockets, which Java 8 can't open. The sandbox can't change the folder, and only asks the launcher for new ones.

Another sandbox can learn the token that stands for the player's real one in a game, such as when a mod starts Minecraft again. So the service takes it only at the address of that game, which has a key of its own in it. Minecraft writes that address in its log, but it opens nothing without the token.

# Secrets are never on a command line

Other programs can read the command line of a game, on macOS even from a sandbox, and no rule changes that. Java also writes it down when it crashes. So `secret_options`, the main class and what that gets are in a file, which our class `CommandLine` reads before it starts the real main class:

- In a sandbox, which needs `local_programs` for this on Linux and macOS, it is where only that sandbox can read: with the pipes on Linux and macOS, and in `private_dir` on Windows and in a Flatpak. It stays until the sandbox ends, because a mod can start the game again with the same options.
- Without a sandbox the player's real token is in there. It is then in `secrets_dir`, where only this person and no sandbox can read, and `CommandLine` deletes it as soon as it has read it. Call `minecraft::forget_secrets` when your launcher starts, for games that never got that far.

What a game puts on the command line of a program that it starts itself is not hidden.

On Windows, with `SandboxRules::this_computer`, Java in a sandbox reaches every other program on the computer too, over TCP and UDP. Our agent changes the places in Java that connections and packets go through, and asks a process of ours beside the sandbox about each connection to this computer, over such a pipe too. A program that Java talks to over UDP has an address inside of the sandbox that stands for it, and Java still hears the real one. That process:

- is a copy of the launcher's own program in `helper_dir`, started with `helper::run_default`. It is a copy because Windows can't replace a program that runs. It runs from the start of the sandbox to its end, so connections stay when the launcher closes. When it crashes, only these connections stop.
- decides alone, because mods run in the same Java as the agent. It never connects to another computer, nor to one of `closed_programs`. It looks up who listens for each connection, and every second for UDP, as a program can come back on another port.
- lets Java connect to itself and to other sandboxes directly, which Windows allows.

Not for `AsynchronousSocketChannel`, native code, or programs that the sandbox starts and that are not Java. Not for UDP to a program that listens only at the computer's network address, from a socket that connected before anyone listened or that is bound to one address which does not start with 127, or in Java 8 from a `MulticastSocket` or with `java.net.preferIPv4Stack`. A port that Windows itself passes on without a program that listens, as WSL can do, counts as closed.

We don't use Windows' own permission for this (`CheckNetIsolation LoopbackExempt`). It needs an administrator, and is for all sandboxes with the same `app_container_name`, so one can't be kept from it.

An administrator has to allow one thing: reading something shared, such as Java or the libraries, when it belongs to an administrator and is not in `Program Files`. Rare. Nobody is asked for what is in `must_reach`: `repair` puts other files in its place, or the start fails.

No sandbox is let into the top of a drive or `C:\Users`, and nobody is asked for a folder above the sandbox's own that belongs to an administrator, such as a `D:\Games` that an installer made. Java looks in all of them to resolve a path, so on Windows every program with `is_jvm` gets our Java agent. It is told exactly which folders above this sandbox's paths are closed, resolved again at every start, and takes those from there instead of looking. This gives no access: Windows still refuses everything else in them. What is below is resolved and checked by Java as before, links too. What still works differently in a sandbox:

- A link inside a folder that a sandbox was given can't be resolved, so give it real paths. An administrator's permission does not help.
- Java can't look at the top of a drive itself. Our agent gives `File.getUsableSpace` and `Files.getFileStore` the right space, but the drive has no name and is always called NTFS and writable, and a disk in a folder of another drive counts as that drive.
- Windows refuses WMI and performance counters. Minecraft's crash reports ask both through OSHI, which then works out the processor ID itself and knows nothing about the page file's use or about processes. Our agent keeps it from warning about that, and from asking where OSHI has a setting.
- `File.getCanonicalPath` keeps upper and lower case as they were typed. So does `Path.toRealPath` for the name directly in a closed folder, also when it is a short one such as `RUNNER~1`.

# Ending a sandbox after the launcher restarted

A program in a sandbox can close its processes to everybody, also to the person they run as, and a hostile mod may do so. On Windows only the job of the sandbox can end them then. Windows forgets the name of a job with the last handle to it, so a sandbox without `die_with_parent` gets a second process of ours from `helper_dir`, which holds the job until nothing is left in there. When that process can't start, neither does the sandbox. `SavedSandbox::kill` opens the job by its name, which Windows allows to this person and to no sandbox.

It is not the process for `this_computer`, because that one listens to the sandbox, and a mistake there would take the job with it. It never ends a sandbox by itself.

# License

This crate is dual-licensed under either the MIT or Apache License version 2.

[AppContainers]: https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation
[Seatbelt]: https://theapplewiki.com/wiki/Dev:Seatbelt
[`org.freedesktop.portal.Flatpak`]: https://docs.flatpak.org/en/latest/libflatpak-api-reference.html#gdbus-org.freedesktop.portal.Flatpak
[Bubblewrap]: https://github.com/containers/bubblewrap
