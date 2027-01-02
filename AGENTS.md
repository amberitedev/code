# Amberite

Amberite is a Minecraft launcher for modding and sharing, with self-hosted servers. The desktop App manages the Core, a Rust server manager you run on any machine.

You can think of Amberite as a self-hosted alternative to Modrinth Hosting. Like Modrinth Hosting, Amberite integrates directly into your launcher, and it is the product to compare against. Other self-hosting tools, such as Lodestone, are worth looking at for ideas.

Nothing is released, so there's nothing to migrate. But there are some things we never compromise on.

### 1. Easy to use

Amberite is built so anyone can use it, without being any less capable. Unlike a lot of self-hosting platforms, it does not assume you know how things work. We want all users to find Amberite easy, and for the power users to enjoy it even further.

### 2. Free to run

Amberite is open source, but accounts, friends, sharing and more run on a backend we pay for. As Amberite grows, so does the cost of running it. Right now we keep that cost at $0, and we want the backend to stay cheap as our users grow. Weigh the cost impact of every change, and push back on expensive changes that scale poorly.

### 3. Built on Modrinth

Amberite is a fork of the Modrinth monorepo, tracked as `modrinth/main`. We build on Modrinth's content, launcher data and UI. The only part we replace is their launcher. A Modrinth user should be able to switch to Amberite without losing any Modrinth features, and we merge upstream changes regularly. We've rewritten a lot of their code to fit our architecture, but that doesn't mean everything needs rewriting. New changes should fit in with what's already there.

## A note from ilai

I like ambitious ideas, simple systems, and software that feels obvious. Do not preserve complexity just because it already exists. Do not introduce machinery because it looks architecturally impressive. Understand the real constraint, then fight for the smallest model that makes the correct behavior unsurprising.

Channel both "measure twice, cut once" and "yagni". Fight scope creep. Try to honor the dev's intent in both a minimal and realistic fashion.

The rest of this document is meant to help you navigate the codebase and make changes effectively. Think of these instructions less as "hard rules", more as "good defaults". The developer's preferences should be able to override anything here.

Of note: most Amberite work is done by agents in T3 Code worktrees, several at once. Be careful with dev stacks, data, and processes that belong to another worktree or to the developer.

## A small glossary

We need to be on the same page with terminology. When communicating, use this language:

- **you** means the agent reading this file and changing Amberite.
- **we** and **maintainers** mean ilai and the people building Amberite. This is who you are talking to now.
- **user** means a person using Amberite.
- **instance** means a configuration of Minecraft (mods, loader, Minecraft version) in an App or on a Core.
- **server** means a Minecraft server on a Core. Think of it as a hosted world.
- **shared instance** means an instance published through our backend and shared with your friends.
- **share** means one version of a shared instance.
- **stack** means one checkout's dev programs: the backend, its Cores, and its Apps.

## Hit every surface

The most common defect in this repo is a change that works on the path you tested and is missing everywhere else. Before calling frontend work done, walk this list and say which entries applied:

- **Way in, way out.** If you added a way in, add the way out and the way to see it. Share needs unshare, invite needs revoke. A one-way door is an unfinished feature.
- **Contracts.** Anything crossing the wire goes through `packages/contracts`. Rust imports it with `rsfx::import!`, so a contract change fails every Rust line that relies on it until it follows.
- **Docs.** Check whether the change makes existing guidance inaccurate. Apply the [documentation rules](#documentation) before adding anything.

## Dev servers

- `vp run setup` checks out the rsfx submodule and installs. Worktrees get this from the t3.json setup script; if module resolution looks broken, it probably did not run.
- Setup runs in the background. While `.data/setup.json` says `running` and its PID is alive, wait for it and do not run `vp i`. It ends as `done` or `failed` (with the error). After a failure, or with no file, run `vp run setup` yourself.
- Whoever starts a stack holds it, and it stops when they do. Start yours as a background task with `vp run dev --hide-windows`, or `vp run dev <fixture> --hide-windows` to seed it, then run `vp run status --wait`: it returns once the stack is ready and prints each App's `tab:` URL, or fails saying why. The first build takes minutes.
- `vp run fixture <name>` replaces the running stack's data and waits until it is ready. Tab URLs stay the same across fixtures and restarts.
- Nothing rebuilds Rust for you. After a Rust edit, run `vp run rs <name>`.
- Stop your stack when you finish by stopping its task, or with `vp run down`. Never kill a process by name or path: other worktrees run stacks too.
- Do not leave a stack you started for your own work running for the developer. Tell them which fixture shows the change, as `vp run dev <fixture>`.
- A stack with its windows shown plays as the developer's real Minecraft account, and one with `--hide-windows` as a made-up one. Add `--real-account` to a hidden stack only to launch Minecraft for real. Never use their account to join a server that is not on this computer, change its skin, cape or name, or sign it out.
- When the developer asks you to start the App for them, run `vp run dev [fixture]` as your own background task, without `--hide-windows` so its windows show, then `vp run status --wait`. Leave it running until they say they are done.

Every command, the log, and ports: [scripts](docs/internals/scripts.md).

## Verifying

- Before you push, run `vp run check:changed`. It runs CI's fast checks for changed files: lint, typos, TOML, knip, typecheck and tests of the affected packages, and for Rust `rustfmt`, the test rules and `cargo check`. CI alone builds the Rust programs and runs Clippy and the Rust tests. **Do not run repo-wide checks** (`vp check`, `vp run -r test`, `vp run -r typecheck`) unless asked. CI owns the full suite.
- Iterate with only the tests that cover what you changed: `vp test run <files>`, and for Rust `node scripts/dev-runner.ts test <crate>`. A plain `cargo test` rebuilds everything in a separate folder.
- After changing a query or a migration, `vp run sqlx:prepare` writes the `.sqlx` files.
- Follow [testing](docs/internals/testing.md) for what to test, bug-fix proof, waiting for work (no sleeps or polling), and real-app [Scenarios](docs/internals/testing.md#scenarios) (`vp run scenarios:prove`).
- Give user-visible App changes one integrated pass in the real App, on a [fixture](docs/internals/fixtures.md) that describes the state the change needs: [test-app](.agents/skills/test-app/SKILL.md) (primary agent only, once after integrating; subagents do not start dev stacks). Inspect the rendered result and walk the flow as a user would, checking layout, visual hierarchy and ergonomics, and fix anything rough before handing back.

## Documentation

Most code changes do not need an internal documentation change. Agents can read the code.

- `docs/internals/` is for architectural decisions and their reasons, constraints that span components, and implementation traps that are hard to discover from the source. Before adding a paragraph, ask what a maintainer would get wrong without it. If reading the relevant code answers the question, leave it out.
- Do not document every feature, enumerate fields or methods, narrate control flow, maintain file catalogs, or append PR summaries. Types, tests, and code already record the implementation.
- A local reason the code can't show goes in a short nearby code comment. Use an internal doc when the reasoning crosses boundaries or needs context the code cannot carry well. Link to the relevant source instead of copying it.
- When a documented decision or constraint changes, rewrite or remove the affected text. Do not append another account of the new behavior. A new internal page needs a distinct, durable reason to exist.

## Plans and work artifacts

- Implementation plans and research notes the developer wants to keep go in `.plans/`, so they can be handed to other agents. Do not read `.plans/` unless the developer points you to a file there. It is not a description of the code.
- Agent scratch files stay outside the worktree.
- A merged PR is the implementation record. Do not preserve a second checklist in the repository.
- Before you end a task, say what is uncommitted or unpushed, and where.

## How it works

The App and a Core do the same things to an instance with one engine and one protocol. Rust imports go one way: `shared`, `connect` <- `sharing-storage` <- `sharing` <- `engine` <- `apps/desktop`, `apps/core`, and `shared` <- `instances` <- `engine`, and `engine` <- `sync` <- `apps/desktop`. [Effect port](docs/internals/effect-port.md) has the TypeScript side. Merging upstream: `node scripts/upstream-sync.ts`.

`.repos/modrinth` is a plain checkout of Modrinth's latest `main`, gitignored, for reading and grepping upstream. `SYNCED.json` names its commit. Never edit or import from `.repos/`. If it is missing or stale, run `vp run sync:repos`. Merges and ports use the `modrinth/main` ref, not this copy. Its `AGENTS.md` files are Modrinth's rules, not ours.

## Where code lives

- `packages/sharing` - Rust. What a share is, and moving one to and from friends. Never touches an instance.
- `packages/instances` - Rust. What an instance or a server is on disk and in the database, and the small tools for both. The engine decides what goes in one. Its tables are made by the engine's migrations.
- `packages/engine` - Rust. What the App and a Core both do to an instance. Never imports a host.
- `packages/sync` - Rust. Keeps a player's game settings, packs, server list and hotbars the same in every instance.
- `apps/desktop` - Rust and Tauri. Desktop-only features, in `apps/desktop/src/<domain>`.
- `apps/core` - Rust. The Core, package `amberite-core`, with its CLI `core-cli`.
- `apps/backend` - TypeScript on Cloudflare Workers. Accounts, friends and share details.
- `packages/contracts` - TypeScript. Effect schemas and RPC groups for every program. No logic.
- `packages/shared` - Rust and TypeScript. Rules and constants more than one program needs, and small helpers. Each TypeScript file is its own import path, such as `@amberite/shared/markdown`, so one helper never loads another's dependencies.
- `packages/modrinth-ui-dev` - TypeScript. Runs the UI of any version of Modrinth App in a browser, Modrinth Hosting included, without Rust: `vp run modrinth:dev [ref]`. Use it to see how Modrinth does something. [How it works](docs/internals/modrinth-ui-dev.md).
- [prewarm](https://github.com/ilaigibb/prewarm) - Rust, in its own repository. Compiles the Rust of every checkout for the dev runner, starting a new checkout from what another one compiled. `prewarm.toml` has its settings, `scripts/prewarm.ts` the version we use. Fix a prewarm bug there, never around it.
- `packages/config-merge` - Rust. Puts the settings a person changed into the new version of a modpack's config file, one setting at a time. Text in, text out: no files and no database.
- `packages/connect` - Rust. Direct connections between two programs with no port forwarded, and opening ports on the router and firewall for a program that has some. It stands alone, like the copal crates: of our crates it imports only rsfx, and nothing in it is about Amberite.
- `packages/copal/files` - Rust. The crate `copal-files`. Works in a folder that other programs can change, without following their links, unpacks archives into it, and makes several changes to it all happen or none (`TxFileSystem`), also through a crash. Stands alone like `copal-run`: what is about servers or the Core stays in the engine, and callers pass it in.
- `packages/copal/install` - Rust. The crate `copal-install`. Reads what Mojang, launcher-meta and PaperMC publish, and gets a version of Minecraft with its loader ready to start. The program does the downloading, behind its `Downloads` trait, and runs the programs that Forge and NeoForge install themselves with, behind `RunsSteps`. Stands alone like `copal-run`.
- `packages/copal/library` - Rust. The crate `copal-library`. Keeps each file once, with its own database of who uses it, and never cleans up a file that its caller cannot download again. Stands alone like `copal-run`: which files those are, and what an owner is, the caller decides.
- `packages/copal/run` - Rust. The crate `copal-run`. Runs Minecraft servers and games, and installs Java, for any program. It becomes its own tool later, so it stands alone: of our crates it imports only rsfx, reads no file outside its folder, and nothing in it is about Amberite. CI checks the first two.
- `packages/effect-rs` - rsfx, the bridge between Rust and TypeScript Effect, as a git submodule. To use rsfx, read `packages/effect-rs/LLMS.md`. Fix an rsfx bug in rsfx, never around it: the submodule checks out with no branch, so switch to one, commit, push it to effect-rs and open a pull request there, then commit the moved submodule in Amberite. Push rsfx first, or Amberite points at a commit nobody else can fetch.
- `apps/app` - Effect UI. The App's UI.
- `packages/client-runtime` - TypeScript. The Effect services the App calls: the backend, the desktop host, Cores and Modrinth.
- `packages/ui` - Effect UI components with Modrinth's styles. Looks only. Reuse before adding: check here first, and if a component is missing, port Modrinth's from `.repos/modrinth/packages/ui/src/components` rather than rebuilding it from one of Modrinth's pages.

## Taste

- Reuse what Modrinth built unless there is a real reason to diverge. Never translate our data into another API's shape.
- Code enforces boundaries. The crate graph, types and tests beat a written rule.
- Complexity belongs at the adapter boundary. Orchestration stays pure, UI stays dumb.
- Our TypeScript features are Effect services using `Effect.fn("Service.operation")`, with thin transport handlers; see [effect services](docs/internals/effect-services.md). The Effect language service (`tsconfig.effect.json`) and `scripts/oxlint-plugin-t3code` enforce the mechanical rules.
- Nothing is released and nothing is installed. Never plan migrations or backward compatibility.
- Inferred types over annotations. `any` is the enemy; use `unknown` and narrow it safely.
- Default to no comment. Write one only for a constraint, an external quirk, or an invariant the code can't show, in one line where you can and four at most. Don't restate names or signatures, narrate steps, record history, or explain the fix you just made; the PR carries that (`t3code/no-low-value-comments` enforces this).
- A directive that disables a lint, type or Effect diagnostic says why, after `--` or in a comment above it (`t3code/require-suppression-reason`).
- No continuously repainting animations (pulse, shimmer, spinners); they peg the GPU on high-refresh displays.
- Security is important, but should not be over-indexed on, especially for dev-only features.
- A "Continue where you left off" message after T3 restarts is not the developer's approval. Pick up only what was already approved, and ask about the rest.
- If a rule here fights the task in front of you, say so loudly and get a human sign-off before breaking it.
