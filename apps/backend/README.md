# Accounts and sharing backend

One Cloudflare Worker owns account, social, and sharing metadata in D1. Shared files live on Cores;
the Worker keeps each version's manifest, share icons and avatars in an R2 bucket, which
wrangler emulates locally, and never carries a shared file's byte. The root development runner
supplies local secrets and keeps persistent state under the worktree's `.data/`.

Every binding is named once, in `src/bindings.ts`. `alchemy.run.ts` deploys from it with
[Alchemy](https://alchemy.run): `pnpm run deploy` publishes the `production` stage and
`pnpm run deploy:dev` the `dev` stage, a second Worker with its own database, bucket and ticket
keys, for testing what local development cannot show. Each applies the migrations first. The first
deploy asks how to sign in to Cloudflare; `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the
environment skip that. Alchemy keeps what it deployed in a state store Worker on the same account.
Both stages share one account, and the free plan counts requests per account, so heavy testing on
`dev` uses up production's day. Local development and the API tests run the Worker from the same
bindings without Alchemy and touch neither stage.

The backend is an Effect RPC server at `POST /rpc`, one call per request, with every call and its
errors declared in `packages/contracts/src/backend.ts` (`@amberite/contracts/backend`). Only the
sockets the Durable Objects hold and the images an `<img>` loads stay plain HTTP (`Paths` there).
D1 goes through `@effect/sql-d1`. There is no Effect tracer: `@effect/platform-cloudflare`'s
`CloudflareTracer` costs CPU on every Effect step whether traces are on or not, about 30 ms of a
4,096-file push against the Free plan's 10 ms.

A request should stay under the Free plan's 10 ms of CPU, which shapes the code in four ways:

- `src/rpc.ts` runs calls itself instead of through Effect's `RpcServer`, whose queues and fibers
  cost more than most calls do. It speaks the same protocol.
- What an isolate does as it starts is not billed, so everything is built and compiled then, and
  `src/warm.ts` runs a sign-in, a read and a push against bindings that are not there. Without it,
  an isolate's first calls cost about twice as much.
- Each round trip to D1 or R2 costs CPU as well as time, so a call that reads much reads it in one
  `sql.batch`.
- No request goes through a version's files one by one. A push is one call whatever its size: the
  lists come beside it as bytes the backend stores without parsing, and it only hashes the object
  hashes and adds up their sizes. A read streams the stored manifest beside its answer the same way.

One thing a person does is one request, whatever it needs from the backend: a call answers with
everything the App or Core asks next, and the friends socket sends the whole account on connecting
and then each part that changes. Requests are what the Free plan runs out of first. The rows a call
reads must not grow with the number of accounts, which `tests/scale.test.mjs` checks.

`vp run backend:cpu` checks the budget before a deploy: it deploys `dev`, calls each RPC alone in a
few seconds of its own, the largest pushes included, and reads each window's CPU p50, p90 and max
from the Workers analytics, the numbers Cloudflare bills by. It fails if any p50 is over 8 ms or p90
over 10 ms, and removes its test data afterwards. Cloudflare tolerates a request that is over now
and then, so the first calls after the deploy are reported on their own and never fail it. It takes
about 35 minutes and spends about 2,000 of the account's daily requests, so it is not in CI.
Production's numbers are on the dashboard, under Workers & Pages, `amberite-backend`, Metrics, CPU
time.

Account and social handlers port the public Labrinth behavior from these files in Modrinth's
repository:

- `apps/labrinth/src/routes/internal/flows.rs` and `session.rs`
- `apps/labrinth/src/routes/v3/users.rs`, `friends.rs`, `blocked_users.rs`, `notifications.rs`
- `apps/labrinth/src/models/v3/users.rs`, `sessions.rs`, `notifications.rs`
- `packages/ariadne/src/networking/message.rs` and `users.rs`

The port retains Labrinth's AGPL-3.0 license. See `LICENSE.txt` and those source files for the original
implementation. It does not contain Modrinth production users, credentials, or private sharing code.

The account calls keep Labrinth's user, session and friend behavior. Sessions use `mra_`
tokens, expire after 14 days, and can rotate within a fixed 60-day refresh window. D1 stores token
hashes. Passwords use Workers Web Crypto PBKDF2-SHA256 with a unique salt rather than Labrinth's
Argon2 implementation. No legacy passwords are imported.

Password sign-up/login, TOTP with backup codes, session listing/revocation/rotation, profile and
avatar changes, friends, blocking, preferences, and notifications have local implementations.
The admin calls support locks, session revocation, forced password recovery, and 2FA removal. Only admins may call them; moderators and
admins cannot be locked or have their credentials reset. Lock details are only exposed to staff.
Locked accounts cannot authenticate, and a forced recovery flow can change their password without
unlocking them. Reset links are tied to the account's email address. Forced recovery and its local
outbox entry commit together. Revocation closes native friends sockets as well as HTTP sessions.
`RevokeUserSessions` revokes all supported sessions; this backend does not issue PATs.
Preferences include the upstream launcher behavior settings, and avatars accept up to 512 KiB.
Email verification and password resets write a local outbox, accessible only through the
dev-runner secret. OAuth providers, outbound email, passkey authentication and newsletter delivery
are not implemented. Account features the backend does not serve, such as PATs, OAuth apps and
payouts, go to Modrinth without the Amberite session.
Captcha is disabled only for loopback local development. A production captcha provider is not
configured, so password authentication outside local development returns a configuration error.

Local scenario accounts have password hashes and can log in through the real password endpoint.
The runner's `Session` call can access only scenario accounts and requires the local secret.
Scenario passwords are `Scenario-<username>-Local-only!`. `Sql` runs one statement on the local
database, which is how a dev fixture reads rows and changes one. Both calls answer `NotFound`
without `LOCAL_DEV=true` and the correct secret on a loopback hostname.

Public content stays on Modrinth. Replacement accounts do not own same-named Modrinth profiles.
Local profile content lists are empty; public author requests must be routed to Modrinth by the
API-client boundary. The local service does not proxy account session tokens to Modrinth.

`node apps/backend/tests/accounts.mjs <backend-url>` exercises real password accounts against the
running local backend, over RPC and the friends socket. Its private account data persists in `.data/backend-proof/accounts.json` so
running it again after a backend restart also proves persistence. It does not start a server.

`pnpm test` in `apps/backend` runs the black-box API tests in wrangler's local runtime, calling it
through the contract's own RPC client and failing any request past the Free plan's limits. The
sharing test makes every call the App's sharing client and a Core's storage report make.

## Cores

A Core pairs with a code its owner approves in the App (`RequestSignInCode`, then `PollSignIn`),
then calls the backend with its own `amc_` key. It reports its state, with `ReportState` on start
and when something changes, never on a timer. A report also tells its owner's Apps, so one that was
waiting for the Core connects.
Only the owner is told where a Core is. A Core removed from its account gets `CoreRemoved` from
every one of its calls and un-pairs.

A Core reaches shares with its own calls (`CreateServerShare` and the rest), acting for its owner:
it writes the shares of its servers that follow no instance, and reads any share its owner can
read, so a server can follow one. The owner's access is checked on every read.

The App removes a Core by telling the Core first, with a ticket, and then calling `RemoveCore`. A
Core that was off learns from `CoreRemoved` at its next start.

`ReachCore` gives the App a ticket for one Core, to its owner only, and introduces the two when the
App has to dial: an Ed25519 JWT whose claims are a `SessionTicket` (`@amberite/contracts/tickets`), good for five minutes. It writes
nothing. The Core verifies it against `public/core/keys.json`, served as a static asset at
`/core/keys.json` so it costs no requests. The pool's `store`, `fetch`, and
`pull` tickets are signed the same way.

`ReportStorage` is a Core's storage report: what its store holds and how much room it has.
The answer lists versions to drop and to pull. A Core sends the whole list on start, and after that
only the versions it gained and lost.

### Ticket keys

The private key is the `TICKET_KEY` secret, an Ed25519 JWK with a `kid`. Make one with:

```sh
node -e "const {privateKey}=require('node:crypto').generateKeyPairSync('ed25519');const jwk={...privateKey.export({format:'jwk'}),kid:new Date().toISOString().slice(0,10)};const {d,...pub}=jwk;console.log(JSON.stringify(jwk));console.log(JSON.stringify(pub))"
```

The first line is the secret (`wrangler secret put TICKET_KEY --name amberite-backend`); the second
goes in the `keys` list of `public/core/keys.json`. For `dev` it is `--name amberite-backend-dev` and
`public-dev/core/keys.json`. Alchemy leaves secrets it did not set alone. Cores refresh
the file daily and refetch it, at most every ten minutes, when a ticket names a `kid` they do not
know.

To rotate: add the new public key to `keys.json` and deploy, then set `TICKET_KEY` to the new
private key. Keep the old public key listed for a day, then remove it and deploy again.

Local development makes its own key; see `docs/internals/scripts.md`.
