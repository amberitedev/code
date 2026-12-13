# Effect services

> For maintainers and agents. Adapted from T3 Code's Effect services page.

Features of our TypeScript are Effect services. Transports call them: the backend's RPC handlers
([`rpc.ts`](../../apps/backend/src/rpc.ts)), the Commands and Queries of the App's UI, the Rust hosts
through rsfx, scripts and tests. This page holds the rules for writing them. Two tools hold the
mechanical ones: the Effect language service, configured in [`tsconfig.effect.json`](../../tsconfig.effect.json)
and run by each package's `typecheck`, and the lint rules in
[`scripts/oxlint-plugin-t3code`](../../scripts/oxlint-plugin-t3code). A disabled directive of either
says why, after `--` or in a comment above it.

## Where a feature lives

A capability is a method on a service. Extend the service that owns the domain; add one only when
none does.

A transport handler does three things: decode the request, call one service method, and map the
service's typed errors to the transport's. Nothing else. Storage, files, processes, multi-step
dispatch, retries and rollback belong in the service.

The reason is reach. The same capability is triggered from an RPC, a Command in the UI, a script or
a Core, and logic written into one handler is missing from the others. Testing it there needs the
transport. Plain functions for pure work (a slug, a formatter) sit next to the service; the
capability itself is the method.

[`LoadLocale`](../../apps/app-ui/src/i18n.ts) is the shape in small: a `Command.Service` whose layer
takes the `HttpClient`, calls `loadLocale`, and turns a failure into `undefined`.

## Shape of a service

One module per service, in this order: imports, errors and schemas, the `Context.Service` class
with its interface inline, `make`, then `layer`. [`Session`](../../packages/client-runtime/src/session.ts)
and [`Modrinth`](../../packages/client-runtime/src/modrinth.ts) are references.

- **Imports.** Import Effect modules as namespaces from their subpaths:
  `import * as Effect from 'effect/Effect'`, not `import { Effect } from 'effect'`;
  `t3code/namespace-effect-imports` enforces it. Name platform namespaces `NodeFS`, `NodePath` and so on, which `t3code/namespace-node-imports`
  enforces. `namespaceImportPackages` in the config names the packages the language service
  offers namespace imports for.
- **Interface.** The interface goes inline in `Context.Service<Foo, { ... }>()`. No standalone
  `FooShape`; name the type `Foo['Service']`.
- **Key.** `@amberite/<package>/<file>`, or `/<Name>` when the file holds several; the
  `deterministicKeys` check fails any other.
- **Layer.** `static readonly layer` on the class, as `Session` has it. It comes from `make`, which
  stays private unless another module imports it. Don't write `make = Effect.succeed(...)` to force
  `Layer.effect`; use `Layer.succeed` or `Layer.sync`.
- **Dependencies** come from the environment (`yield* HttpClient.HttpClient`), never as parameters
  to `make`, so the types of `make` and `layer` show what they need. Never hide one in a module
  global or a closure over a singleton. Configuration and immutable values may be parameters, like
  `Modrinth.layer({ userAgent })`.
- **Moves.** Moving a service deletes the old files and updates every consumer. No re-export shims.
- **Tests** go through the service, with test layers only for external dependencies. Don't mock the
  logic under test.

## Effect functions and tracing

Reusable functions are `Effect.fn('Service.operation')(function* (...) { ... })`, not an arrow that
returns `Effect.gen`. The named form makes a span, which `t3code/prefer-effect-fn` and
`effectFnOpportunity` ask for. Keep `Effect.gen` for inline programs and layer construction.

`Effect.fnUntraced` is for per-chunk or per-event work, tight loops, and helpers the operation's
span already covers. Say why beside it. An outer operation with a loop in it still gets its own
span. Move an existing `withSpan` into `Effect.fn` instead of adding a second span, and annotate
the current span for attributes that depend on arguments.

Pass combinators after the generator body, as `Effect.fn('X')(function* () {}, Effect.provide(layer))`.
Keep generic parameters, laziness, scope and interruption as they were.

The backend runs on Workers, where spans cost CPU. We accept that for now.

## Runtime boundaries

`ManagedRuntime.make`, `runPromise` and `runPromiseExit` belong at the edges: the Worker's fetch
entry, the App's [`main.ts`](../../apps/app-ui/src/main.ts), a script's entry. Never in a service,
a repository or a constructor. Tests use `@effect/vitest` (`it.effect`, `it.live`, `it.layer`), not a
runtime of their own; `t3code/no-manual-effect-runtime-in-tests` enforces it.

Build a shared resource once in a layer and provide it. Don't create a runtime per feature to hand
it around. When acquiring can fail and callers fall back, keep the failure typed.

## Errors

- **Fields.** Failures are `Schema.TaggedError` classes with structured fields: the operation or
  stage, the resource or id, a category or status. A message-only error such as `NotFound` carries
  what was not found. The message is fixed or built from the fields, never from `cause`.
  The backend's wire errors (`packages/contracts/src/backend.ts`) keep `message` on the wire, since
  Rust and the API client read it, and carry the structured field next to it, a `reason` or `resource`.
  Build them with the class's static factory, `NotFound.of('share')`, which holds the one text each
  reason has.
- **Cause.** An error that wraps a failure keeps the immediate underlying error as `cause`.
  Validation and domain errors with nothing under them have none.
- **Safe values.** Fields and log annotations stay bounded: no raw payloads, command output, signed
  URLs, credentials or query strings. The exact value lives only in `cause`. Use a category, a
  count, or a URL's host instead.
- **Translation.** Build the error where the failure happens and map it to the transport's only in
  the transport. A boundary passes domain errors already in the target channel through and wraps
  only unknown or lower-level failures. Map each failure where its context is known, not the whole
  pipeline in one generic error.
- **One distinction, once.** Don't encode it as both a tag and a single-value `reason`, `kind` or
  `phase` field. Split classes when the distinction drives control flow or the user's message. A
  message that reaches RPC, persisted state or the UI is behavior; a refactor keeps it.
- **No constructor-only helpers.** Skip `(...args) => new SomeError({ ...args })`. A mapper stays
  when it normalizes, passes domain errors through, or adds context; one that belongs to the error is
  a static factory on its class.
- **Predicates** are `export const isFoo = Schema.is(Foo)`, hoisted to module scope
  (`t3code/no-inline-schema-compile`).
- **Catching.** Catch known tags with `Effect.catchTags({ ... })`, even for one tag
  (`t3code/prefer-catch-tags`). `Effect.catch` handles the whole channel; `catchIf` is for
  structural checks such as a platform error code.
- **Native errors.** No `extends Error`; use `Schema.TaggedError`. `Effect.tryPromise` takes
  `{ try, catch }` so the failure is typed.

## Before you push

- Does a handler you touched do more than decode, call and map errors?
- Could the Core, a script or a Command reach this capability? If not, is that deliberate?
- Did you extend the domain's service before adding one?
- Does every directive that disables a check say why?
