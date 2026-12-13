# Effect port

> For maintainers and agents.

Everything in Amberite moves onto Effect, built the way Effect apps are built. This is a rebuild,
not a copy: today's code shows what Amberite does, not how the result should look. The App stays
recognizable to a user; its code does not need to resemble the old one.

The port lands on `refactor/effect`. It is done when one pull request into `main` holds all of it:
no Vue, no REST, the final names, and every check passing.

## Layout

```
packages/contracts        TypeScript. Effect schemas and RPC groups for every program. No logic
packages/shared           TypeScript and Rust. Anything shared, inside one language or between
                          the two
packages/engine           Rust. What the App and a Core both do to an instance
packages/connect          Rust leaf. Direct connections to a Core
packages/sharing-storage  Rust leaf. A Core's storage for shares
packages/(Modrinth's)     Rust leaves such as ariadne and modrinth-content-management
packages/client-runtime   TypeScript. The Effect services the App and the website call
packages/ui               Effect UI components. Looks only
packages/api-client       Modrinth's client, as upstream, plus one file that wraps it in Effect
apps/backend              Effect on Cloudflare Workers
apps/desktop              Rust and Tauri host (today apps/app)
apps/core                 the Core
apps/app                  the Effect UI App (today apps/app-frontend)
apps/web                  later: website with server control
```

Imports go one way, and apps never import each other. Everything imports `contracts`, and
almost everything imports `shared`.

- **Rust:** `shared`, then the leaves, then `engine`, then `desktop` and `core`.
- **TypeScript:** `shared`, then `ui` and `client-runtime`, then `app` and `web`. The `backend`
  imports only `contracts` and `shared`.

- **`client-runtime` exists for the website.** The website will control servers too, so
  everything both UIs need (the clients for the backend, the desktop host, Cores and Modrinth,
  sign-in, queries and commands) lives here, not in the App.
- **`ui` never imports `client-runtime`.** Components take values and send messages. Logic sits at
  the adapter boundary, in `client-runtime` and the App's pages.
- **A rule both languages run lives in `shared`, written in both.** One file of cases (input and
  expected answer) is read by both test suites, so the two cannot drift apart. Effect checks in
  `contracts` already reach Rust through rsfx.
- **`sharing-client` splits** into `shared` and `engine`.

## How a call works

Calls are `effect/rpc` by default, with typed errors and streams, and each transport is a Layer.
Use something else where it fits better, for example HTTP for large files.

- **Desktop host:** the Tauri pipe (`@rsfx/platform-tauri`). No hand-written `invoke`.
- **A Core:** an RPC client over `TauriSocket`. The host's Rust opens the `connect` tunnel and
  the bytes pass through unchanged. The website will swap in its own transport later.
- **Backend:** HTTP.
- **Modrinth:** our own `HttpApi` of the calls we use (`contracts/src/modrinth.ts`), which the page
  calls straight, not through the host. `vp run test:live` checks it against Modrinth's live spec.

Rust implements the TypeScript contracts through `rsfx::import!`, so a contract change fails
every Rust line that relies on it at compile time. Live data, such as console output, downloads
and server status, is an RPC stream. In development, the desktop host also serves the App to a
normal browser tab.

## Decided

- **The UI** is Effect UI with Tailwind 4. Page state is Effect UI models and messages; data comes
  through `client-runtime`. No Effect Atom. `packages/ui` gets much smaller and simpler.
- **The App should look the same, not identical.** No redesign, but cleanups that move pixels are
  right, such as snapping a near-duplicate color to a theme color. Message ids for translations
  stay.
- **The backend** uses Effect's Cloudflare support and stays inside the free Workers limits.
- **Databases:** one per program, holding the engine's tables plus that program's own. The App's
  and the Core's both live in the settings folder. Rust reaches them through `rsfx::sql`.
- **Settings** are sections in `contracts/src/settings.ts`, each with one get, set and watch. A
  write goes through the program's one `SqliteClient` (the engine's `pool()`) and invalidates its
  section's key; a watch, the screen's or Rust's, is `sql.reactive` on that key. A write straight
  to the sqlx pool, or through another client, reaches no watcher.
- **Lists and live values are streams,** not "something changed" events the screen refetches
  on (#279). A list is `LiveMap.Change(Row, Id)`: a snapshot, then an `Upsert` or `Remove` per
  change, and a fresh snapshot on reconnect. The engine keeps a list only while someone watches it
  ([`live.rs`](../../packages/engine/src/live.rs)), so leaving a screen stops its work on a Core.
  A row sent between machines carries Modrinth ids and state only; the screen names it from its
  Modrinth cache. A single value is a `SubscriptionRef`, streamed whole. The engine's in-process
  events stay as the signals a list reads again on; a write that changes a row must send one.
- **Where data lives:** Does Rust need the data? Keep it in Rust. If not, does it need to
  outlive the window (minimised, closed or restarted)? Keep it in Rust. Otherwise, keep it in the
  webview.
- **Removed:** Vue, REST, axum, `tauri-plugin-http`, the loopback proxy, `ts-rs`, the hand-written
  Rust contracts and the checker that compared them.
- **Modrinth's packages stay where they are, our additions included,** so their changes keep
  arriving. Nothing has to match upstream exactly. `assets` is wrapped for Effect UI the way
  `api-client` is wrapped in Effect, so Modrinth's icon changes still reach us.
- **Everything that crosses the wire is in `contracts`,** including Modrinth's Rust types, such
  as `ariadne`'s `UserStatus` and `modrinth-content-management`'s `IconConfig`. Their crates get
  `#[derive(Schema)]` where they have `ts-rs` tags today, and `contracts` imports and re-exports
  them, so a Modrinth change reaches TypeScript on its own.
- **Installs are Effect workflows** (`contracts/src/engine/workflows.ts`), which rsfx runs and
  stores in the program's database. A run the program's end stopped continues when it starts
  again, a failed one waits for a resume or a cancel, and only a cancel undoes it. Effect has no
  list of runs, so `WatchWorkflows` adds one. Each step must be safe to run twice. Cancel drops
  the step in progress with nothing stored, and only stored steps compensate, so a workflow
  registers the compensation that undoes a step before that step runs, and the compensation must
  clean up a half-done step too (`workflows/new_instance.rs`). A compensation retries its
  cleanup a few times, then dies. Install workflows set rsfx's `SuspendOnCompensationFailure`,
  so the run waits as failed for another cancel instead of finishing with its cleanup undone.
  A finished run's key answers its stored result, so a workflow that changes an existing
  instance is keyed by a `runId` its caller makes, reused only to retry the same request.
  One that changes its files first backs up what it can change (`install/recovery.rs`, never
  worlds), which a cancel or a retry restores. The instance does not launch while its run waits.
- **`effect` stays on 4.2.0**, the version rsfx supports. Upgrades are deliberate.
- **The old Vue App stays only as a reference** while the port runs. How to check the new one
  against it is up to whoever does the work.
- **Renames happen last**, in the final pull request.
- **AGENTS.md's "Built on Modrinth" section does not apply during the port.** It will be
  rewritten.

## rsfx

rsfx is how TypeScript and Rust meet. Rust imports TypeScript types with `rsfx::import!`, and
TypeScript imports Rust types that have `#[derive(Schema)]`. When the port needs something from
the Tauri platform that it lacks, add it to `@rsfx/platform-tauri` as Effect would build that
service for any platform, never as an Amberite-only shortcut. Anything else rsfx lacks goes to ilai before it is built.

## Moving an area onto typed errors

Engine calls move one area at a time, the Files tab first (`contracts/src/engine/files.ts`,
`engine/src/rpc/files`), then worlds, instances, the store, uploads and the icon. Copy them.

- **Errors are per call, never a shared bag.** A call's `error` is a union of the access errors
  (`SessionEnded`, `Forbidden`, `InstanceNotFound`) and only what that call can fail with. Errors
  are `Schema.TaggedError`s with structured fields and a `message` getter built from them; one
  class per distinction the UI or the message needs. Keep what went wrong underneath in
  `cause: Schema.Defect()`.
- **A bug is a defect, not an error.** The database failing, an I/O error no call names, a join
  error: `Failure::die`. Interruption stays interruption. The engine's servers send a defect as
  that call's failure (`disable_fatal_defects` in `engine::rpc::handlers`), so one bad call never
  ends the connection and the streams on it.
- **Let the compiler check the union.** A handler returns `Result<_, Failure<{Call}Error>>`. A
  helper that can raise an error is generic over the call's error and asks for exactly that:
  `fn io_error<E: From<LinkRefused> + From<FileBusy>>(..) -> Failure<E>`. A call that does not
  declare an error a helper raises does not compile. Access goes through `Handlers::on_instance`, or `on_caller` and `on_host` for a call with no
  instance.
- **Dispatch on the instance's kind, not the engine's side.** Moved calls join `InstanceRpcs`.
  What a player's instance and a server do differently goes behind a method of
  `engine::kinds::Kind`, reached with `engine.kinds.of(&engine.kind_of(id))`. A call only one
  kind does answers `NotForThisKind` for the other, and declares it. `Handlers::on_played_instance`
  does that check for the calls only a player's instance does (worlds and the server list).
- **Calls not moved yet stay on `EngineError`.** Where one shares a moved helper, convert at its
  edge instead of keeping two copies.

Before calling an area done:

1. Its calls have their own unions, and a contract test lists each call's error tags.
2. A Rust test makes each declared error happen over the RPC client, plus `NotForThisKind` where a
   call declares it. An error the disk cannot produce on demand gets a unit test of its mapping.
3. The UI's `catchTag`s name the new classes, and nothing matches on a message.
4. One real call on a fixture, over the Core's socket.

## Not in the port

Rust that already works stays as it is unless the port changes what crosses between programs.
`rsfx::sql` is the one exception. Also later:

- the website, and reaching a Core from it (WebRTC);
- syncing a Core's data while it is offline;
- one trace across TypeScript and Rust.

## Open

- Which tables, if any, the backend and the Rust programs share.
