# Accounts and sharing backend

One Cloudflare Worker owns account, social, and sharing metadata in D1. Shared files live on Cores;
the Worker keeps each version's manifest, share icons and avatars in an R2 bucket, which
wrangler emulates locally, and never carries a shared file's byte. The root development runner
supplies local secrets and keeps persistent state under the worktree's `.data/`.

`pnpm run deploy` applies the migrations to the production database and publishes the
`production` environment of `wrangler.jsonc`, signed in with `pnpm exec wrangler login`.
`pnpm run deploy:dev` does the same for `dev`, a second Worker on Cloudflare with its own database,
bucket and ticket keys, for testing what `wrangler dev --local` cannot show. The two share one
account, and the free plan counts requests per account, so heavy testing on `dev` uses up
production's day. Local development uses the top-level configuration and touches neither.

The backend is an Effect RPC server at `POST /rpc`, with every call declared in
`packages/contracts/schema/backend.ts` and checked there against the types generated from Rust.
The REST routes below are a shim (`src/rest.ts`) that decodes each route into the same call, so the
App and Cores keep working until they call over RPC. The shim keeps the REST status codes the Rust
clients read, which `ERROR_STATUS` and the shim's overrides give.

Wrangler is pinned to 4.113.0 to avoid the local ProxyWorker connection-loss regression observed
with 4.115.0. See the [upstream report](https://github.com/cloudflare/workers-sdk/issues/15002).

Account and social handlers port the public Labrinth behavior from:

- `apps/labrinth/src/routes/internal/flows.rs` and `session.rs`
- `apps/labrinth/src/routes/v3/users.rs`, `friends.rs`, `blocked_users.rs`, `notifications.rs`
- `apps/labrinth/src/models/v3/users.rs`, `sessions.rs`, `notifications.rs`
- `packages/ariadne/src/networking/message.rs` and `users.rs`

The port retains Labrinth's AGPL-3.0 license. See `LICENSE.txt` and those source files for the original
implementation. It does not contain Modrinth production users, credentials, or private sharing code.

The `/v2` and `/v3` routes preserve the user/session/friend response shapes. Sessions use `mra_`
tokens, expire after 14 days, and can rotate within a fixed 60-day refresh window. D1 stores token
hashes. Passwords use Workers Web Crypto PBKDF2-SHA256 with a unique salt rather than Labrinth's
Argon2 implementation. Password strength uses zxcvbn. No legacy passwords are imported.

Password sign-up/login, TOTP with backup codes, session listing/revocation/rotation, profile and
avatar changes, friends, blocking, preferences, and notifications have local implementations.
The upstream admin account endpoints under `/_internal/admin/user/:id` support locks, session
revocation, forced password recovery, and 2FA removal. Only admins may call them; moderators and
admins cannot be locked or have their credentials reset. Lock details are only exposed to staff.
Locked accounts cannot authenticate, and a forced recovery flow can change their password without
unlocking them. Reset links are tied to the account's email address. Forced recovery and its local
outbox entry commit together. Revocation closes native friends sockets as well as HTTP sessions.
The `/sessions` admin operation revokes all supported sessions; this backend does not issue PATs.
Preferences include the upstream launcher behavior settings, and avatars accept up to 512 KiB.
Email verification and password resets write a local outbox, accessible only through the
dev-runner secret. OAuth providers, outbound email, passkey authentication and newsletter delivery
are not implemented: any `/auth/` route the backend does not serve answers an explicit
unsupported-operation error rather than accepting an unverified identity. Account routes the
backend does not serve, such as PATs, OAuth apps, payouts, `user_email` and `user_discord`, go to
Modrinth without the Amberite session.
Captcha is disabled only for loopback local development. A production captcha provider is not
configured, so password authentication outside local development returns a configuration error.

Local scenario accounts have password hashes and can log in through the real password endpoint.
The runner's `/_dev/session` shortcut can access only scenario accounts and requires the local
secret. Scenario passwords are `Scenario-<username>-Local-only!`. `/_dev/sql` runs one statement on
the local database, which is how a dev fixture reads rows and changes one. Both paths are disabled
without `LOCAL_DEV=true` and the correct secret on a loopback hostname.

Public content stays on Modrinth. Replacement accounts do not own same-named Modrinth profiles.
Local profile content lists are empty; public author requests must be routed to Modrinth by the
API-client boundary. The local service does not proxy account session tokens to Modrinth.

`node apps/backend/tests/accounts.mjs <backend-url>` exercises real password accounts against the
running local backend. Its private account data persists in `.data/backend-proof/accounts.json` so
running it again after a backend restart also proves persistence. It does not start a server.

`pnpm test` in `apps/backend` runs the black-box API tests in wrangler's local runtime. The sharing
test sends every request the App's sharing client and a Core's storage report send.

## Cores

A Core pairs with a code its owner approves in the App (`POST /core/auth/code`, then
`POST /core/auth/poll`), then calls the backend with its own `amc_` key. It reports its state,
with `POST /core/state` on start and when something changes, never on a timer, and a report that
changes nothing writes nothing. Only the owner is told where a Core is. A Core removed from its
account gets `410 core_removed` from every one of its calls and un-pairs.

A Core reaches shares on its own routes, `/core/shares`, acting for its owner: it writes the shares
of its servers that follow no instance, and reads any share its owner can read, so a server can
follow one. The owner's access is checked on every read.

The App removes a Core by telling the Core first, with a ticket, and then calling
`DELETE /cores/:id`. A Core that was off learns from the 410 at its next start.

`POST /cores/:id/ticket` gives the App a ticket for one Core, to its owner only: an Ed25519 JWT
whose claims are a `SessionTicket` (`contracts::tickets`), good for five minutes. It writes
nothing. The Core verifies it against `public/core/keys.json`, served as a static asset at
`/core/keys.json` so it costs no requests. The pool's `store`, `fetch`, and
`pull` tickets are signed the same way.

`POST /core/storage` is a Core's storage report: what its store holds and how much room it has.
The answer lists versions to drop and to pull.

### Ticket keys

The private key is the `TICKET_KEY` secret, an Ed25519 JWK with a `kid`. Make one with:

```sh
node -e "const {privateKey}=require('node:crypto').generateKeyPairSync('ed25519');const jwk={...privateKey.export({format:'jwk'}),kid:new Date().toISOString().slice(0,10)};const {d,...pub}=jwk;console.log(JSON.stringify(jwk));console.log(JSON.stringify(pub))"
```

The first line is the secret (`wrangler secret put TICKET_KEY --env production`); the second goes in
the `keys` list of `public/core/keys.json`. For `dev` it is `--env dev` and
`public-dev/core/keys.json`. Without `--env` the secret lands on a Worker nothing uses. Cores refresh
the file daily and refetch it, at most every ten minutes, when a ticket names a `kid` they do not
know.

To rotate: add the new public key to `keys.json` and deploy, then set `TICKET_KEY` to the new
private key. Keep the old public key listed for a day, then remove it and deploy again.

Local development makes its own key; see `docs/internals/scripts.md`.
