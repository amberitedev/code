# Hosting in the App: one program that plays and hosts

Status: ilai approved the design on 2026-12-24 and steps 1 to 6 on 2026-12-25, step 6 as a plain
switch in the App's settings. Step 7 waits.

## Decided

- **One engine.** Playing an instance and hosting a server are nearly the same work, so one engine
  does both, in one process.
- **The App has hosting built in, off until it is set up.** While it is off, nothing for it starts,
  listens or runs.
- **Turning hosting on downloads nothing.** It is a switch. Creating a server downloads that
  server's files, and the Java its Minecraft version needs if the App does not have it yet. Whether the
  first time is called "set up" or "enable" is for the design (#408).
- **Turning it off never deletes anything.** Worlds, backups, settings and history stay. Only
  deleting a server removes it.
- **The Core stays, for a VPS or a spare machine.** It is the same engine and hosting code with no
  desktop features.
- **mcrun does the work any launcher would need**: Java, and starting, finding, commanding and
  stopping Minecraft. It lives in `packages/mcrun` and knows nothing about Amberite. Accounts,
  sharing and the instance list stay in Amberite.

Not a separate download of the Core: that is a second program with its own engine and updates. Not a
plugin the App loads: Rust plugins have to match the App's exact build.

## Order

1. Java comes from mcrun.
2. Servers run on mcrun. The Core starts a second copy of itself for each server today, which the App
   cannot do.
3. The hosting code moves out of `apps/core` into its own package.
4. One engine and one database hold instances and servers together.
5. Sign-in tokens move from the App's database to the system's secure storage.
6. The switch and the screens (#408).
7. Friends and the owner's other devices can connect.

## Must not go wrong

- At start, the Core deletes every instance that has no server (`remove_orphans` in
  `apps/core/src/servers/mod.rs`). In a shared database those are the player's own instances. Fix this
  before step 4 shares anything.
- Tokens are plain text in the App's database today. Step 5 comes before step 7.
- Synced options go through every instance, so they would write into servers. They have to ask for
  the player's instances only.

## Still open

- Whether servers keep running when the App closes, and whether it stays in the tray.
- Whether the Core runs as the user or as its own OS account.
- What a server does on a machine that cannot run the sandbox.
