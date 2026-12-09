# Effect port

> For maintainers and agents.

Amberite is being rewritten in Effect. The App's UI moves to Effect UI, the backend moves onto
Effect and Effect's Cloudflare modules, and every contract is an Effect schema. Rust stays where
it earns its place (the engine, the Core, the desktop host), and
[rsfx](https://github.com/ilaigibb/rsfx) makes calling it feel the same as calling TypeScript, so
the repo feels like one language. Each part is **decided**, **leaning** (build against it, and say
so if the code proves it wrong) or **open**.

## Target layout

```
packages/contracts        Effect schemas and RPC groups, no logic. The one home of every contract
packages/shared           imported by everyone, with subpath exports and no barrel
packages/engine           Rust, what the App and a Core both do to an instance
packages/client-runtime   TypeScript, the Effect services the UIs call
packages/ui               Effect UI components, looks only
packages/connect          Rust, direct connections (unchanged)
packages/api-client       Modrinth's client, kept as upstream and wrapped in Effect
apps/backend              Cloudflare Workers on Effect
apps/desktop              Rust and Tauri host (today apps/app)
apps/core                 the Core
apps/app                  the Effect UI desktop app (today apps/app-frontend)
apps/web                  later: website and server control
```

Imports go one way: `contracts`, then `shared` and `engine`, then `client-runtime` and `ui`, then
the apps. Apps never import each other.

## Decided

**Everything TypeScript is Effect.** `effect/ui` for the App, with no Vue or React left. Effect on
the backend. Effect in `client-runtime`. Every `effect/ui` module is unstable, so `effect` is
pinned to an exact version and upgraded on purpose. Modrinth's packages stay upstream and get
wrapped in Effect, so they keep merging.

**Contracts are TypeScript.** Written once in `packages/contracts`. Rust imports them with
`rsfx::import!({ CoreRpcs } from "@amberite/contracts")`. There is no Rust copy to keep in sync:
changing a contract fails every Rust line that relies on it at compile time. The hand-written
Rust contracts and the checker that compares them are deleted.

**Everything is RPC.** Every call is `effect/rpc`, in both directions. No REST and no axum. The
UI calls the backend, the desktop host and a Core through the same kind of RPC client, and a Rust
handler cannot be told apart from a TypeScript one: typed errors, streams, cancel and tracing all
behave the same. rsfx is tested against real Effect to keep that true.

**The connection is a Layer.** Each place the UI talks to is an RPC client whose transport is a
swappable protocol Layer. The desktop host is reached over Tauri's IPC (`@rsfx/platform-tauri`),
the backend over HTTP, a Core over `connect` through the host. Nothing above `client-runtime`
knows which one it got.

**Engine stays Rust.** The database is handed in by the host, so the App, a Core and tests each
supply their own. No `Layer` type in Rust: plain traits and structs.

## Leaning

**Backend on Effect's Cloudflare modules.** The backend is rewritten onto what Effect already
ships, instead of the hand-written versions it has today:

- `HttpRouter.toWebHandler` for the Worker's `fetch`, and `HttpMiddleware.cors` for CORS.
- `@effect/platform-cloudflare` for Durable Objects and `CloudflareTracer`. It is experimental and
  peer-depends on `@alchemy.run/cloudflare`.
- `@effect/sql-d1` for D1, and `@effect/sql-sqlite-do` for a Durable Object's own SQLite.

Measure CPU time and bundle size against the free Workers limits before committing to each one.

**One trace, and DevTools that see Rust.** One click in the App is one trace through the UI, the
desktop host, a Core and the backend. Effect DevTools shows the Rust side's spans next to the
TypeScript ones, as if it were one program. This is the most wanted part after the port itself.

**Tests run both languages at once.** `rsfx/testing` replaces `scenarios:prove`. One
`@effect/vitest` test starts the Rust programs, drives them through their real RPC groups, waits
until both sides are idle, and controls Rust's timers with Effect's `TestClock`. Fixtures stay.

**SQL through `rsfx::sql`.** Rust stops using sqlx directly and goes through `rsfx::sql`, shaped
like `effect/sql`. Rows decode into contract types, every query is a span in the trace, and a
cancelled transaction finishes rolling back before the cancel completes. A table both the App and
a Core keep, such as `share_history`, is defined once.

**Rust writes refresh the UI.** An RPC stream from Rust plugs straight into an Effect UI
`Subscription`, so console output, downloads and server status are live with no extra code.
On top of that, when Rust changes data, the UI `Query` entries that show it refetch on their own,
the way `Reactivity` works inside TypeScript.

**Dev builds open in a browser.** In development the desktop host also serves its RPC server on a
local WebSocket, and the same UI opened in a normal browser uses it instead of Tauri's IPC. Native
actions (file dialogs, opening folders) are RPC calls the host carries out, so they work from the
browser too. Only the window frame differs. Agents use this to drive the real App. The window and
the browser mirror each other, so acting in one moves the other: an Effect UI app changes state
only through messages, and the host relays them.

**Sync between devices.** A Core's instances and their names are stored and shown while that Core
is offline, and sync when it is back. `effect/eventlog` holds them on the TypeScript side, and
rsfx gives it a Rust side so a Core takes part.

**Installs survive a crash.** Modpack installs and server setup run as `effect/workflow`
workflows, so a crash or restart resumes at the step it stopped on. Rust does the work steps.

**Shared rules.** Schema checks cross automatically, because Rust imports the schema with its
checks. The few rules that are logic, not schema (path checks, share carry rules, address checks,
tickets), keep one file of test cases that the Rust and the TypeScript version both run, until
rsfx can carry them across.

**Reaching a Core from the web.** A website cannot speak `connect`, so the Core gets a WebRTC
listener next to it and the web fills the same connection Layer.

## The UI port

- **New code sits beside the old.** `apps/app-ui` and `packages/effect-ui`, renamed at the end.
  `apps/app-frontend` and `packages/ui` stay untouched as the reference until the flip.
- **The old UI is the test.** A fixture seeds the real stack, the same route opens in both UIs,
  and the screenshots are compared pixel by pixel at one fixed window size in the default dark
  theme. The port is done when the new UI passes the list of pages and states.
- **Components** are ported only when a page needs one, checked against their Storybook stories.
- **Third-party widgets** (xterm, three, the code editors, charts, drag and drop) are hosted inside
  Effect UI views, not rewritten.
- **Translations.** Every string keeps the message id it has today, so the locale files and
  Modrinth's translations keep working.
- **Upstream.** The sync script keeps merging Rust and everything outside the old Vue paths. For
  upstream Vue changes it writes a summary to port, with the Modrinth commit it came from.

## Order of work

Everything lands on `refactor/effect` through pull requests. Main stays as the backup. The branch
keeps working at every merge: the stack runs and the checks pass.

1. **Port the App UI.** Same look, no redesign. Builds the app, the components, `client-runtime`
   and its part of `shared`.
2. **The rest of the TypeScript side.** All contracts as Effect schemas and the backend speaking
   Effect RPC ([#231](https://github.com/amberitedev/code/pull/231)), then the backend onto
   Effect's Cloudflare modules.
3. **Merge pass.** Joins the two. `client-runtime` switches to the shared contracts.
4. **The Rust side on rsfx.** rsfx 0.1 covers this: Rust imports the contracts, the Rust programs
   serve and call them over RPC, the hand-written Rust contracts and the checker go, and the
   desktop host moves onto `@rsfx/platform-tauri`. Where Amberite needs something rsfx lacks, rsfx
   gets fixed, not worked around.
5. **Clean up the UI.** Less code, better structure, same look. Needs its own checks, because the
   old UI is gone by then.
6. **Website with server control, and WebRTC.**

## Open

- Which tables, if any, the backend and the Rust side share. They mostly hold different data.
- Where the two-language rules live: in `contracts` or a package of their own.
- Final package and app names, and when the Rust folders move.
- Whether the App runs on Linux with a webview that lacks WebRTC, which only matters if the
  desktop window ever uses the web's connection path.
- Whether the backend fits the free Workers limits with Effect in it.
