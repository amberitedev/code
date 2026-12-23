# Modrinth UI dev

`vp run modrinth:dev [ref]` serves `apps/app-frontend` of any Modrinth version in a browser, signed in,
with a few instances and hosted servers. Nothing in Modrinth's source is edited, and no Rust is built.
[`packages/modrinth-ui-dev`](../../packages/modrinth-ui-dev/src/server.ts) answers what the Rust side
and the paid APIs would.

## Modrinth's types are the contract

Modrinth adds commands and routes every week, so a list of them kept here would always be behind.
The package reads them, with their argument and answer types, from the chosen version's own source
each time ([`contract.ts`](../../packages/modrinth-ui-dev/src/contract.ts)). That gives three things:

- Anything without a handler answers with an empty value of the right type, so a new screen opens.
- A handler returns only the fields that matter; the rest are filled in from the type.
- An answer that no longer fits its type, or a handler reading an argument the app stopped sending,
  is printed in the terminal and fails the live test.

Empty has the right type but can have the wrong meaning: a limit of `0` closes the screen it is on.
So everything answered empty is printed and fails the live test as well, unless
[`accepted-gaps.txt`](../../packages/modrinth-ui-dev/src/accepted-gaps.txt) says empty is right.

So write no full responses, and never copy a type of Modrinth's here.

## Who answers

- **Public content** comes from Modrinth's real API, without credentials, and is kept on disk until
  someone deletes it.
- **Writes, and anything of the signed-in account's**, never leave the machine.
- **Account, instances and hosting** are small stateful handlers in
  [`handlers`](../../packages/modrinth-ui-dev/src/handlers/index.ts). They cover what a person does on
  a screen, not every command.

## Reaching something new

The terminal names each command or route the UI used that has no handler, with the empty answer it
got. If that is right, add the line up to the bracket to `accepted-gaps.txt`. If not, add an entry under that name in the matching file of `handlers`. Look at the frontend's use
of it in `.repos/modrinth`, return only what the screen needs, and keep changes in the state that is
already there.

## When Modrinth changes

`vp test run --project live packages/modrinth-ui-dev` runs the real app at Modrinth's `main`, opens
its pages in Chrome, and names what no longer fits: every handler Modrinth stopped asking for, and
every wrong or empty answer it meets. It runs all the reads but few of the writes, so a write whose
arguments changed is only reported when someone uses it. Beyond handlers, the package relies on three seams: the
script injected before the app's entry, the replaced `@tauri-apps/plugin-http` and event decoder, and
the environment variables Modrinth reads its API addresses from. The same test covers those.

Versions and API answers are kept in the primary checkout's `.data/modrinth-ui`, shared by all
worktrees. A restart starts over: the worktree's `.data/modrinth-ui/<port>` only holds the files of
the running app and Vite's cache.
