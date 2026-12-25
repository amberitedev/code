# Scripts

> For maintainers and agents.

## First checkout

Amberite uses [Vite+](https://viteplus.dev/guide/). Install the global `vp` command, install
dependencies, then start the development stack:

```bash
curl -fsSL https://vite.plus | bash # Windows: irm https://vite.plus/ps1 | iex
vp i
vp run dev
```

You need:

- Node 24.22.3 or newer.
- Rust through [rustup](https://rustup.rs). `rust-toolchain.toml` pins the version and rustup installs
  it on the first build.
- JDK 17 or newer. The engine's build runs Gradle 9, which uses `JAVA_HOME` when it is set and
  `java` on `PATH` otherwise.
- Tauri's [system packages](https://tauri.app/start/prerequisites/) for your platform.

This repository is commonly worked on through [T3 Code](https://github.com/pingdotgg/t3code), a
coding-agent app that gives each task an isolated Git worktree. When T3 Code creates a worktree, it
runs `node scripts/setup-worktree.ts` from `t3.json`. The script installs dependencies (retrying once,
because two worktrees set up at the same time can collide on the shared Git config). It copies no
data: the first dev start applies the default
[fixture](fixtures.md). It does not overwrite anything already in the worktree, so it is safe to run
again. `.data/setup.json` records
whether it is `running` (with its `pid`), `done`, or `failed` (with an `error`). Any exit,
including Ctrl+C, writes the final state; a hard kill cannot, so a `running` file whose `pid` is
gone means setup died. Once it is `done`, the same process downloads the App and Core CI built for
this Rust, which the first `dev` then finds or waits for. Setup never compiles Rust.

An agent often checks out a branch while setup is still installing for the commit the worktree was
made from. So setup installs again when `HEAD` names another lockfile or rsfx commit than the one it
installed, and `dev` checks the same before it starts. `dev` leaves rsfx alone when it is on a
branch, because setup never puts it on one.

## Dev

| Command                                      | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vp run dev [app\|core] [fixture]`           | Starts the stack in the foreground and holds it: when this command ends, every program of the stack stops. With a [fixture](fixtures.md) (a file in `packages/fixtures/fixtures`, or the path of any fixture file) it applies it as it starts. Without one it starts on the checkout's data, and a checkout with none gets the `default` fixture. It builds the App and Core first, however long that takes, and prints each App's `tab:` URL when the stack is ready; when the build or the fixture fails, it stops and exits non-zero saying why. `dev` runs the backend, the Cores and the first App; `dev app` leaves the Cores stopped, and `dev core` the Apps and the frontend. `--apps <count\|all>` runs more Apps. A fixture needs every program, so it starts them all, the Apps the mode leaves out hidden, and stops what the mode leaves out once it is applied. With windows shown and a Core running, it opens the [dev shell](#dev-shell) once the stack is ready, unless it was started without a terminal, as an agent's background task is. `--hide-windows` keeps App windows off the desktop and runs every App, for agents. `--open-tabs` opens each App's tab in the default browser once the stack is first ready. |
| `vp run dev:web [fixture]`                   | `dev` with `--hide-windows --open-tabs`: the Apps run without windows and their tabs open in the default browser.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `vp run fixture [name]`, `vp run reset`      | Type-checks the fixture, replaces the running stack's data with what it builds, waits until everything answers, and prints the tab URLs. `default` when left out. Fails at once when no stack is running, and waits for a fixture already being applied. `reset` applies the last fixture again, or `default`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `vp run status`                              | Prints what is running, whether it is ready, each program that is stopped or has failed, and each App's tab URL. Exits non-zero when the stack is not ready. `--wait` first waits for a stack that is starting, up to 9 minutes, and fails when it stops.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `vp run stop <name>`, `vp run rs <name>`     | Stops one program, or starts it again. See [Process ownership](#process-ownership).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `vp run app [name\|+]`                       | Starts an App with its window, the next one that is down when none is named. `+` adds an App signed in to a new account and keeps it in `.data/stack.json`. Stopping it, or closing its window, puts it back to what the mode runs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `vp run rebuild`                             | Starts every Core and App that runs again, building first when their Rust changed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `vp run tab [name]`                          | Opens each running App's tab, or the named one's, in the default browser.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `vp run approve [code] [--as <account>]`     | Approves the code `copal login` shows, as that account would in the App: the first Core's code and the first App's account when left out.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `vp run shell`, `vp run logs`                | Opens the [dev shell](#dev-shell), or a terminal that follows `.data/dev.log`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `vp run down`                                | Stops this checkout's stack from another terminal. The data stays.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `vp run scenarios [file]`                    | Runs a [scenario](testing.md#scenarios) on the running stack, replacing its data, or on one it starts and stops when it finishes. With no file, runs them all.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `vp run scenarios:prove <file>`              | Runs one scenario here and on the merge base with `origin/main`, and passes only when it fails there and passes here.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `vp run sqlx:prepare`                        | Writes `packages/engine/.sqlx` and `apps/desktop/.sqlx` again from each crate's migrations, after a query or a migration changed. It checks in this checkout's `target`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `vp run modrinth:dev [ref] [--port 1420]`    | Runs Modrinth App's UI at a branch, tag or commit of Modrinth's (`main` by default), without Rust: [modrinth-ui-dev](modrinth-ui-dev.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `vp run check:changed [ref]`                 | CI's fast checks for the files changed since the merge base with `origin/main` (or `ref`): lint, typos, TOML, knip, typecheck and [tests](testing.md#which-tests-run) of what the changes reach, and for Rust `rustfmt`, the test rules and `cargo check`. Clippy, the Rust tests and the program builds are left to CI. Rust edits that change only comments or layout compile nothing. The steps run at once, each one's output printed whole when it finishes. A vp step that passed on exactly these files, installed packages and environment is not run again; `.data/check-passed.json` holds what passed. typos and tombi are skipped when not installed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `node scripts/dev-runner.ts build`           | Gets the App and Core for this checkout's Rust without starting anything, compiling them when no finished build matches.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `node scripts/dev-runner.ts test <crate>...` | One `cargo test` of the given crates in the checkout's build folder, with the programs' packages and features, so it compiles only the tested crates' own tests. A run whose inputs and environment match one that passed is not run again. Doc tests are left to CI.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `node scripts/dev-runner.ts check`           | `cargo check` of the App, the Core and the crates named after it, their tests included, in the checkout's build folder. It builds no program and runs nothing. `check:changed` runs it when Rust changed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `node scripts/dev-runner.ts clippy`          | Clippy with warnings as errors over the crates named after it and their tests, or the whole workspace, in the checkout's build folder.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

A stack belongs to whoever started it. On Windows, `vp run` keeps its command and everything it
starts in a job that ends with it and that no process may leave, so Ctrl+C, killing the runner,
killing its process tree, or stopping the background task that runs it all stop every program,
the Core's Minecraft servers included (their shim asks to leave the job, is refused, and stays).
That guarantee is `vp run` on Windows. Elsewhere, or without `vp run`, the runner stops its
programs on Ctrl+C, `SIGTERM` and `SIGHUP`, but not when it is killed outright. So start a stack
through `vp run`, and never start one that outlives its terminal. The runner also writes everything it
prints to `.data/dev.log`, which other commands point at.

`fixture` waits until every service answers, every App's rsfx dev server answers, and the frontend
serves the App's page. In a new checkout the frontend spends a minute or two preparing its
dependencies; that happens inside the wait. It fails when a program is still compiling after 9
minutes; the build goes on, and applying again starts the fixture over. It fails at once when a
Rust build fails, or when the App's entry module does not compile, printing the compiler error;
the stack keeps running. While `dev` is still on its first start, `fixture`, a scenario and
`status --wait` wait for it, since that start would replace what they put in.

Apps sign themselves in to their fixture account, so no sign-in website runs. A hidden App never
shows, raises or focuses a window; agents use it from its browser tab.

`check:changed` checks Rust through `node scripts/dev-runner.ts check`, which compiles in the
checkout's `target/dev` like every start does.

## Dev shell

The dev shell is a PowerShell terminal, [`scripts/dev-shell.ps1`](../../scripts/dev-shell.ps1),
whose `copal` is the one the stack's Core runs, with every copal command working without `copal`
in front (`prefix off` stops that). `core start|stop|restart` and the runner's commands drive the
stack from there, and `help` lists them. It is a terminal of its own, not the runner's: Ctrl+C on
`copal logs -f` there would otherwise reach every program of the stack.

The shell runs copal, and only copal, with `COPAL_DEV_STACK` set to the checkout's `.data`, so
`cargo test` there sees no dev stack. copal then asks the runner's `runtime.json`, not the OS
service manager, whether its Core is set up and running
([`daemon/dev.rs`](../../apps/core/src/daemon/dev.rs)). `copal setup` and `copal uninstall` refuse
there: they change the machine for real.

## Fixtures

What a fixture is and how to write one: [fixtures](fixtures.md).

## Rust programs

The runner builds the App and Core through [prewarm](../../packages/prewarm/src/index.ts), with one
`cargo build`, and never runs them from the build output.
Both programs are copied to the primary checkout's `target/dev-bin/<key>/` and run from there;
every worktree shares those programs. Built apart, Cargo
picks dependency features for each on its own and compiles about 250 crates twice, the engine
among them. The build also passes `--examples`, which builds nothing here but turns on the features
dev-dependencies add, exactly as a test run does. So tests reuse every crate the programs
compiled.
The key is a hash of everything that goes into the build:

- The root `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`, `.cargo`, the Cargo arguments,
  and the folders of both programs' crates and every local crate they build with, as
  `cargo metadata` reports them. Crates they do not use, such as `server-meta`, can change without
  a rebuild.
- All of a submodule holding one of those crates (rsfx). Git lists a submodule as one commit, so its
  own files are hashed, edits included.
- The TypeScript packages that `rsfx::import!` names in those crates, since Rust compiles their
  contracts in.
- `AMBERITE_ENV` and the variables named in the settings file it picks, which the engine's build
  compiles in. The file is the committed `packages/engine/.env.<AMBERITE_ENV>`, `.env.prod` unless
  set, so every checkout of a commit builds with the same settings. There is no untracked `.env`.
- `apps/app/package.json` (the App's version) and `apps/desktop/tauri-local.conf.json`.

Files are hashed by content as Git would store it, including edits and new files that are not
committed, so the same Rust in two checkouts gives the same key. When the key already has a program,
the runner starts it without Cargo. That is the usual case in a worktree that does not touch Rust.
The six most recently used keys are kept, and always the one a checkout of `origin/main` has, so
edit builds never push out the programs a new checkout starts with.

When the key has no program here, the runner looks for one CI built before it compiles. The
[Dev Build](../../.github/workflows/dev-programs.yml) workflow builds every Rust change on `main`,
and the newest push of every branch, for Windows. It keeps both programs in an artifact named after
the key, which `gh` downloads: `main`'s for 90 days, a branch's for 14. So a checkout whose Rust is
`main`'s or its pushed branch's compiles nothing, even on a machine that never built it. A
downloaded program's backtraces name functions but not lines, which keeps the download small.
Nothing waits for GitHub: when no finished build has the key, the checkout compiles its own.

`main` also keeps its whole build output, the compiler's incremental data included, as an artifact
each Dev Build run starts from. It is an artifact and not a cache because GitHub's 10 GB of caches
hold the Rust checks' build, which pushed this one out. `ci-restore-mtimes.ts` gives unchanged files
the time they had, or Cargo would compile every crate.
Two traps:

- The key only matches CI's when `AMBERITE_ENV` is unset and no `.env.local` or environment
  variable overrides a setting. Other settings give another key, and that checkout compiles its own.
- Only an artifact that workflow made in this repository, on a push or a manual run, for a commit
  that is on `main` or in the checkout's own history, is taken. A pull request can upload one under
  any name, and the runner runs what it downloads. A branch's build is as trusted as the branch's
  code, which the checkout runs anyway.

Nothing in the build depends on ports. The App is told where its frontend is, and whether to keep
its window hidden, in `--amberite-dev-config` when it starts.

Nothing watches Rust files. After a Rust edit, apply a fixture again, restart `dev`, or restart one
program with `vp run rs app:1` or `vp run rs core:1`; the key has changed, so
the runner builds first. If a build fails, the process stays stopped until the next restart.

A crate's tests should need nothing compiled that the programs do not already compile. Any
difference in features gives a crate a second copy, and every crate above it too. A crate that
names itself as a dev-dependency breaks that: Cargo then compiles its library a second time with
that dependency's features, before its tests can start.

`target/dev/passed-tests.json` keeps the keys of the last test runs that passed: the inputs the
test build is keyed by, plus the environment the tests ran in. A run with a key in it passes
without Cargo.

Each checkout compiles into its own `target/dev`, so builds never wait on each other or replace
each other's output, and Cargo runs in the checkout itself. They run at below-normal priority on
half the cores, so several at once stay behind what the person is doing. A new `target/dev` starts
as a copy of the build output (`deps`, `build` and `.fingerprint`) of another checkout, with rsfx's
cache (`rsfx`), the generated Rust the `rsfx` crate compiles in. Of all checkouts it takes the one
that leaves the fewest crates to compile, however long ago it ran Cargo, so a worktree of a long
branch starts from that branch's build and not from a newer one near `main`. One that built both
programs wins over one that only ran tests, which never compiled what only the programs use, such as
tauri's build-time crates. When the closest one is running Cargo, the copy waits up to three minutes
for it before taking the next, and longer when there is no other. So only what differs from it
compiles.

The copy brings the newest incremental data of each crate too, so the first edit of a crate compiles
only what it changed. rustc ignores that data in another folder unless its options and output paths
name no folder, which `rustc-wrapper.rs` sees to in local builds, never in CI. It uses an unstable
flag, so it is tried on an empty crate first; a compiler that refuses it builds without.
`rustc-wrapper.test.ts` fails when nothing is reused.

One Rust version reuses nothing another compiled. So after `rust-toolchain.toml` changes, a build
output from the version before is removed and starts again as a copy of one the new version compiled.
Only the first checkout to use the new version compiles every crate.

On a ReFS Dev Drive each
copied file is a block clone, which takes no disk space until one side changes. A source that runs Cargo
during the copy may be half written, so the runner marks each Cargo run in progress
(`cargo-running.<pid>.*`) and drops the copy when a run started meanwhile. One runner at a time
starts a checkout's copy (`seed.lock`); when nothing could be copied it starts empty, so a
waiting runner compiles into it too. A plain `cargo` run uses `target` as usual.

Cargo rebuilds a crate when a file it read is newer than its last build, and the copy keeps the
times of the source's build. So each Rust file whose content is the same in the source, and each
folder whose entries are, takes its time there, as `ci-restore-mtimes.ts` does in CI. Every other
Rust file, edited or not, takes the current time, so it compiles even when the source built after
it was written. A file a local crate's build script watches outside the crates, such as a contract
rsfx generates Rust from, takes the source's time when its bytes are the same there: it may be
untracked, as what an install writes is. Left new, rsfx's build script runs again, and every crate
above it compiles. Absolute paths in the copy are pointed at this checkout: those build scripts
record, such as the App's icons and tauri's permission files, and the files Cargo records a crate
reading outside its folder, such as the workspace `Cargo.toml` and the App's `packages/assets`
models. Left pointing at the source, every crate compiles again once the source checkout is
deleted. Those outside files take the source's times like the Rust files. So code compiled for a
dev build must not keep an absolute path to its checkout, as `env!("CARGO_MANIFEST_DIR")` does:
the copy runs it against the source's files. So rsfx's macros name the files they open from the
workspace root, where Cargo runs rustc. Tests use paths relative to their crate, where
`cargo test` runs them.

The App signs in to a Core with a ticket and keeps that session in the OS keychain.

The Worker runs through `wrangler dev --local`, with a config the runner writes from
`apps/backend/src/bindings.ts`; D1, Durable Objects, and the R2 bucket that holds
shared version manifests persist in `.data/backend`. Shared files themselves are in a Core's
store, `.data/cores/<n>/store`.
A fixture gives the Worker a database with every migration applied and no rows, made once per
schema by `wrangler d1 migrations apply` and kept in the primary checkout's
`target/dev-shared/fixtures`; a start on existing data applies the migrations to it instead, when
they changed since that data last had them. The
runner generates a persistent secret in
`.data/backend/dev-secret` and passes it through `.data/backend/.dev.vars`, never command-line
arguments. It also makes a local ticket key in `.data/backend/ticket-key.json`, passes it as
`TICKET_KEY`, and serves its public half from `.data/backend/assets/core/keys.json` in place of the
production keys. No Cloudflare account, billing, remote D1, or remote R2 is used.

Fixture users have no real Minecraft account, so the runner also serves a stand-in for the Mojang
endpoints that sign-in reads ([`scripts/dev/mojang.ts`](../../scripts/dev/mojang.ts)). Debug builds
of the App ask it, and not Mojang, about a launcher account whose token starts with `dev:`. It signs
with a key in `.data/backend/mojang-key.pem`, which the Worker trusts beside Mojang's through
`TEST_MOJANG_KEY`. Never set that variable on the production Worker: whoever holds the key can sign in
as anyone.

## Dev state

Each checkout owns a gitignored `.data/`:

```text
.data/
├── backend/         persistent local D1, Durable Objects, manifests (R2), and dev secrets
├── cores/
│   ├── 1/           one complete Core installation
│   └── ...
├── apps/
│   ├── 1/           one complete App installation
│   ├── 2/
│   └── ...
├── stack.json       the Apps and Cores the last applied fixture declared
├── runtime.json     the last dev runner plan
└── dev.log          everything the last runner printed
```

Every App has its own local database, settings, Minecraft instances, credentials, WebView data,
and session state, and every Core its own database, servers and store. They share that checkout's
account backend. A folder is numbered by the program's place in the stack, not named after its
account, so the game files in it serve whatever the next fixture calls that App.

`runtime.json` holds the runner's PID, the ports, the state of every program, and each App's
`tabUrl` and each Core's address while the stack is running. The PID and URLs are removed when it
stops.

## Ports and multiple instances

Base ports are App `1420`, Worker `8787`, and Core `16662`. Linked worktrees
derive a stable preferred offset from their path and add it to every port. That Core port is the
first Core's; each further Core takes a free port when the stack starts.

Offset resolution, in order:

1. `PORT_OFFSET`, which must be a non-negative integer.
2. `DEV_INSTANCE`. A number is used directly; any other non-empty value is hashed.
3. `0` for the primary checkout, or a stable hash of the linked worktree path.

A run shifts the three ports together. When one is occupied, the runner advances the set until it
finds an available one. To start Apps separately from
an existing backend, use the same `PORT_OFFSET` if that backend shifted from its preferred
offset; read the ports in the runner output first.

Treat the `[dev-runner]` output and `.data/runtime.json` as authoritative. The preferred ports are
stable, but an occupied port can shift the actual run.

## Process ownership

The dev runner stops its child processes when it receives Ctrl+C or the `quit` input command.
`vp run down` asks this checkout's runner to stop, and kills the PID recorded in `.data/runtime.json`
only when the runner does not answer. Never kill by a broad process name, command
match, or worktree path: several worktrees may be running Node, Core, and Tauri at the same
time, and a pattern can also match the agent doing the work.

Every program follows one rule. An exit nobody asked for is a crash: the runner starts the program
again, waiting twice as long each time, and after five exits in a minute it leaves the program down
and prints why. One program going down never stops the others, the backend included, except
during `dev`'s first start: a stack that cannot become ready then is stopped. A stop someone
asked for is not a crash: `vp run stop <name>` keeps a program down until `vp run rs <name>`, which
starts or restarts it and rebuilds first when its Rust changed. Closing an App's window counts as
asking. `<name>` is a label from `vp run status`: `backend`, `core:1`, `app:2`, or an App's account
name. This is how a fixture's state gets a Core that is offline or a backend that is down, without
killing a process by PID.

The runner takes the same commands on its terminal, as `stop <name>`, `rs <name>`, `app`, `tab`,
`rebuild`, `approve`, `fixture <name>` and `reset`; `help` lists them.

Commands reach the runner over a socket of its checkout (a named pipe on Windows), an Effect RPC
server in [`scripts/dev`](../../scripts/dev). The runner pushes its status to whoever listens, so
`status --wait` and fixtures wait on it without polling. What a client holds lasts as long as its
connection: a fixture's turn, and the stack a scenario starts with `dev --held`, which stops once
the last connection holding it closes, however its holder ended. `runtime.json` is still written
for the dev shell and copal.

The combined terminal removes repetitive progress output. Vite+ forwards App console
errors and warnings to the same terminal; error and warning notifications are logged there too.

## Check, format, and test

- `vp fmt <files>`: Formats specific files.
- `vp lint <files>`: Lints specific files.
- `vp test run <files>`: Runs specific Vite+ tests.
- `vp run --filter <workspace> typecheck`: Typechecks one workspace.
- `vp check`, `vp run -r test`, and `vp run -r typecheck`: Repository-wide checks owned by CI. Run
  them locally only when the developer asks.
- `vp run build`: Builds the repository. Do not run it unless the developer asks.

## Upstream sync

`node scripts/upstream-sync.ts` merges Modrinth and prints what is left to settle. Its header
lists the other commands.

## Timings

Setup, every Rust build and test run, every `dev` start on the checkout's data, and every applied
fixture (the one a `dev` with a fixture applies too) append one JSON line to the primary checkout's
`.data/timings.jsonl`, shared by all checkouts. Each line has `kind` (`setup`, `build`, `test`, `dev`,
`fixture`), the worktree, the result, and milliseconds per step: `install` for setup, `lookup` (asking for a download) and `total` for a build, or `download` alone when CI's programs were fetched, `compile` and `test` plus the tested crates for a test run, and the wait until ready for `dev`
and `fixture`. It records what happened, under whatever else the machine was doing. Build and test
lines also carry Cargo's `--timings` seconds per repo crate, and third-party crates as one total.

To check whether a change to the dev setup made it faster, run `node scripts/dev-bench.ts`. It
times the agent loop (a new worktree's setup, `dev` until the App is usable, `check:changed`) for a
cold start, one-line UI, App, App and Core, and contracts edits, an edit-and-restart in a running
worktree, and two worktrees at once. It benchmarks this checkout's files in a clone at
`<primary>-bench` with its own build folders and empty data, so it never touches shared builds.
Scenarios start from the snapshot already built, tested and typechecked, as agents keep `main`
warm in practice. The default run is the quick scenarios (about 10 minutes); `--full` runs all
(about 40 minutes, most of it the cold start). The score is 100 when every scenario meets its
target and is the harmonic mean, so the slowest scenario dominates it.
