# UI port tracker

The working plan for porting the App UI from Vue (`apps/app-frontend` + `packages/ui`) to Effect UI
(`apps/app-ui` + `packages/effect-ui` + `packages/client-runtime` + `packages/shared`). The goal and
constraints live in `D:\worktrees\amberite\t3-89e9912d-cf4e303cabae1ad3\.plans\effect-port.md`
("The UI port"); this file tracks how it gets done. Orchestrator: the main agent in worktree
`D:\worktrees\amberite\t3-3e54d62e-c775afc9310b121c`, branch `feat/port-app-ui-effect`, based on
`origin/refactor/effect`. The PR targets `refactor/effect`, never `main`, and is never merged by us.

## Rules every agent follows

- Looks and behaves exactly like the old UI. The parity harness (`apps/app-ui/parity`) is the judge.
- Old Vue code (`apps/app-frontend`, `packages/ui`, `packages/api-client`) is never edited: it is
  the reference. No Rust, contracts or wire changes.
- TS 7 strict (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`) in new packages. No `any`.
- Effect UI is Elm-style. Primer: `docs` below. Every component: Schemas + `init`/`update`/`view`.
- Imports go one way: `contracts` -> `shared` -> `client-runtime`, `effect-ui` -> `app-ui`.
  `effect-ui` never imports `client-runtime`.
- Commits: conventional, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
  Subagents in the shared worktree do not commit; the orchestrator does.
- Machine is shared: never kill processes by name. Parity runs go through the machine's parity
  server, which waits for free memory before opening tabs.

## Decisions

- **API client.** `api-client` stays upstream Modrinth. Amberite's contract client
  (`api-client/src/contracts`) is re-homed in `client-runtime` as Effect-native code; the old copy is
  deleted at the flip. Modrinth's modules get wrapped in a small Promise-to-Effect helper when a page
  needs them. Contract types become opaque Schemas (`Schema.declare`) so Effect UI queries and
  commands use the generated TS types directly.
- **Page vs shell.** Page states compare only the page area, so pages and the shell port in
  parallel. The shell has its own states.
- **Vue transitions.** One helper in `effect-ui` reproduces Vue's enter/leave class timing.
- **Council** only for opinionated, non-mechanical design (runtime shape, transitions, routing,
  data loading). Not for each page.

## Docs for agents

- Effect UI primer: `C:\Users\ilai\AppData\Local\Temp\claude\ecd1eff37fff5674\f82e5e69-6364-46d7-a433-aa755b25ad50\scratchpad\effect-ui-primer.md`
- Effect UI source and examples: `node_modules/effect/src/ui`, `node_modules/effect/ai-docs/src/90_ui`
  (resolve from `apps/app-ui`).
- Porting and testing guide: `apps/app-ui/PORTING.md` (phase A writes it).

## Phases

### A. Foundation (parallel, shared worktree, disjoint files)

| Task | Owner files | Status |
| --- | --- | --- |
| A1 client-runtime: Effect contract client, transports, endpoint Query/Command helpers | `packages/client-runtime/**` | |
| A2 harness: page-area compare, machine build queue | `apps/app-ui/parity/*.ts` except `fake/worlds`, `states.ts` | |
| A3 fake world trim + porting guide | `apps/app-ui/parity/fake/worlds/**`, `apps/app-ui/PORTING.md` | |
| A4 styles + icons in effect-ui | `packages/effect-ui/src/styles/**`, `packages/effect-ui/src/icons/**`, `apps/app-ui/src/styles.css`, `apps/app-ui/vite.config.ts` | |
| A5 Vue transition helper | `packages/effect-ui/src/transition.ts` (+ test) | |
| A6 inventory: features, routes, packages/ui usage, fan-out order | `.plans/ui-port-inventory.md` | |

### B. Fan-out

From A6's inventory. Each feature agent: scrape its states, write its fake world, port, pass parity.
Base components first (one agent per group), then shell and pages in parallel.

### C. Integrate

Full parity suite, `vp run check:changed`, council on design, rebase, PR, babysit.

## Log

- Harness, scraper and a minimal Effect UI root are committed (`b582ea5176`, `63c887c847`,
  `d448977c89`).
- Phase A agents hit the 5-hour rate limit mid-task. A1, A2, A3 and A6 were resumed, and A4 and A5
  relaunched from scratch (01:35).
- A3 done, committed `f83011cce2`. The default world is 706 lines, and self-test passes 6/6.
- A1 done, committed `c73df951c5`. Open item: vue-query retry and refetch defaults belong to the
  conventions agent.
- A6 done: `.plans/ui-port-inventory.md`. 168k old lines in 79 units and 4 waves.
- The conventions and reference slice agent is running. It writes `.plans/ui-port-conventions.md`
  and ports the servers page plus base components. Council reviews it before the fan-out.
- A2 done, cherry-picked as `d71fdaa87b` (page area, build queue). Follow-up `c4eb01022b`: in page mode,
  new requests must be a subset of the old ones, and body teleports count as page area.
- A5 transition helper committed `d2ab5ab222`. It patches removeChild on the parent: a council topic.
  A5 added a browser test (4/4, sensitive). effect 4.2.0 has no hook to defer removal and no
  class tokens the renderer leaves alone, so the patch stays. Out-in becomes wait-to-render.
- A4 styles and icons are verified: 5,230 class cases match and 586 SVGs. Switching to Tailwind 3
  with the old preset, which deletes `tailwind3.ts` and `theme.css`.
- A4 committed `952287d7ad` (Tailwind 3, icons). Harness page-mode storage subset, ±1 px and corner
  mask committed `6d93992db4` (sensitivity 34/34). Reference slice committed `b3106da9e7`
  (servers-empty-page and servers-new-server-hover-page pass).
- A5 committed `9f34249a29`: 5 browser tests and an enter-order fix. Out-in stays `display: none`.
  Wait-to-render lands a frame late, because effect 4.2.0 can't deliver a message synchronously.
  Missing effect APIs: deferred removal, renderer-safe class tokens, a synchronous message.
- Council round 1 is running on the conventions, slice, transition design and page mode (Opus 5.5
  high, Gemini 4 Neon high).
- Council round 1: Opus 6/10, Gemini 5/10. Accepted fixes are in the scratchpad file
  `council/round1-decisions.md`.
  - Tracks running: A (root on body, Teleport, modals, routing; conventions agent), B (data and global
    actions, notifications), C (harness, A2's worktree), D (transition.ts cleanup).
  - Then council round 2, then wave 0a fan-out.
- Fan-out plan: one Agent per unit with `isolation: worktree`. It commits in its own branch, rebases
  onto `feat/port-app-ui-effect` at the end, reruns its states and reports the SHA. The orchestrator
  cherry-picks. About 10-16 at once; the parity server and build queue gate memory.
- The git hook in Git Bash breaks on the `D:` path in PATH. Commit with `vp staged && VP_GIT_HOOKS=0 git commit`.
- Weekly rate limit stopped track A mid-work. Resumed it. Started a twin harness agent (own worktree):
  a vitest browser check that renders a `packages/ui` Vue component and its port with the same inputs
  and compares DOM and computed styles, so base batches (UB01-UB48) are verified before pages use them.
- Tracks A and B committed `36a2e30b1d`. Memory queue `parity/slot.ts` committed `4f205910d0`. Twin check
  cherry-picked `73070cd321` (Button, EmptyState, LoadingBar; sensitivity 3/3).
- Track A follow-up running: modal states fail only on the hover of the button under the cursor.
- Agent worktrees start at `main`; the unit brief resets them to `feat/port-app-ui-effect`.
- Unit brief: scratchpad `unit-brief.md`. Wave 0 first batch: UB01-UB03 (level 0), A1-A5.
- Machine RAM: Optimize Drives (`defragsvc`) leaked 6.9 GB. Waiting on ilai to stop it.
- defragsvc stopped; 6.4 GB free. Wave 0 batch 1 launched (8 agents, own worktrees): UB01, UB02, UB03,
  A1, A2, A3, A4, A5. Next as they land: UB04-UB07 (level 1), then UB08-UB16, then 0b.
- devbox1 split agreed with the rsfx thread: rsfx gets ~3 GB and one Rust job; the port gets ~6 GB for
  1-2 unit agents working entirely there (needs the branch pushed so the devbox can fetch it).
- Update from rsfx: they moved all builds to devbox1. Desktop RAM is ours. Use devbox1 only as overflow
  when the memory gate stalls desktop agents, and keep to about 5 GB there.
- A2 landed `52896b3143`, A1 landed `64ce422802` (package.json conflict resolved, lockfile regenerated).
  Harness blur-edge mask `3eda8ac6ba` (servers page states 7/7, self-test 12/12, sensitivity 225/225).
- Root `npx tsc` is TS 5.9 and reports a false TS2589 in choose-core-modal.ts; packages use TS 7. Brief fixed.
- For later units:
  - The User page must send `/v3/user/x` like the old client (A1 used the contract route `/user/x`).
    Wire calls match the old App exactly.
  - `@modrinth/api-client` fails app-ui's strict tsconfig. A1 wrote a small `labrinth` fetch instead;
    the council should look at this.
- Usage: Claude weekly is about 28% (one session is about 14%). Fan-out moves to Gemini 4 Neon via
  Antigravity `delegate_task`; Claude only orchestrates.
- Landed: A3 `b1fb55bc4a`, A4 `e99f9da593`, UB01, UB03 (`93d2816b3b`, `06a82bbc49`). Twin Vue compiler
  gets root TS 5 (`ab1c43d593`). Brief gained "Decisions from units that already landed".
- UB04 started on Gemini 4 Neon (Antigravity delegate, own worktree): first non-Claude unit.
- Running on Claude: UB02, A5. When UB02 lands: UB05 (needs UB01-03), then UB06/UB07 after UB04.
- UB02 landed `4a46cecfca` (twin.ts merge with UB03 fixed by hand; 107/107 browser tests). UB05 started
  on Gemini. Running: A5 (Claude), UB04 and UB05 (Gemini). Next: UB06, UB08 and UB09 after UB04;
  UB10 and UB11 after UB05.
- A5 landed `5a9cafa1ef`. Wave 0 app units (A1-A5) are all in. 0a left: UB04, UB05 (Gemini, running), UB06-UB16.
- UB04 (Gemini) landed clean: no type escapes, typecheck clean, 36 tests. Gemini quality is fine for
  mechanical units. UB06 and UB08 started on Gemini. UB05 still running. Next: UB07 after UB06, UB09/10/11 after UB05.
- UB05 `7464654ff5`, UB08 `0cd6e3d06b` landed (Gemini, clean).
- Switched to per-feature fan-out (ilai's call): 8 Orchestrator (Neon) delegates, each splitting its
  feature internally, port everything first then verify in big passes. Kit lands in groups; features
  import kit paths and verify once the kit lands.
  kit (port/kit), shell+settings+root (port/shell), servers+hosting (port/servers),
  instance (port/instance), home (port/home), browse+project+user (port/browse), skins (port/skins),
  screenshots (port/screenshots). UB06 still running (part of the kit).
- Orchestrator (Neon) fan-out cancelled: it would burn the $20 Antigravity plan. Approved split:
  kit, shell and instance on Opus; servers and browse on Sonnet; home, skins and screenshots on Gemini 4 Neon.
  If usage runs out, resume after the reset; don't hand over a partial PR.
- Orchestration moves to a T3 Code workflow (`~/.t3/workflows/*.ts`, beta). It is durable, runs in
  the T3 server and auto-resumes paused agent steps, so it survives my Claude limit. A Sonnet agent
  is extracting the API to scratchpad `t3-workflows-api.md`.
- UB06 landed `f234133f1f`. The base layer (UB01-UB06, UB08) is done.
- T3 workflows are not used. Agent steps that pause never auto-resume, and a resume restarts the agent in a
  new thread, so it loses context. Plain agents continue with a message instead.
- 8 features launched (own worktrees, port first then verify, commit as they go):
  - Opus agents: kit (port/kit, lands in groups and messages main), shell (port/shell), instance (port/instance).
  - Sonnet agents: servers (port/servers), browse (port/browse).
  - Gemini 4 Neon delegates: home (port/home), skins (port/skins), screenshots (port/screenshots).
- If usage runs out: after the reset, resume each agent with SendMessage (Claude) or t3_thread_send (Gemini).
- Gemini is nearly out. Home, skins and screenshots moved to Sonnet agents (branches port/home-2,
  port/skins-2, port/screenshots-2). The stale port/{home,skins,screenshots}(-1) worktrees are cleaned up at the end.
- All 8 features stopped on the 5-hour limit (resets 2pm). Resumed all 8 with SendMessage, keeping their context.
- Resumed agents with big contexts stop early. Servers committed only its foundation (`7a8e163cd7` on
  port/servers-host). The rest is split across 3 fresh Sonnet agents from that commit:
  servers-1 (list, manage layout, layers, overview, world), servers-2 (console, backups, access, history),
  servers-3 (files, content, settings, modals). Rule from now on: an agent that stops with work left gets
  fresh agents for the rest (they build on its commit). Resume only agents with small contexts.
- Skins: told to keep going, and to add a parity `mask` option (selectors) for the WebGL canvas.
- Kit group 'base inputs' landed (cherry-picked through 81fd61bd75).

## Paused 2026-12-07 (usage)
Integrated on feat/port-app-ui-effect: kit base inputs + modals part 1 (head after 154b66f324 cherry-pick).
WIP branches to resume (each agent's worktree under D:\amberite\.claude\worktrees\agent-<id>):
- kit: port/shared-kit 3fbcc93a22 (next: ErrorInformationCard, CollapsibleAdmonition, TabbedModal, UnknownFileWarningModal, ShareModal, MultiStageModal, update-all; then menus/nav, notifications, creation flow). Agent a43d8ac877927a075.
- shell/settings/root: port/shell-1 e89d2dbd7e. Agent ac2a429dbf0f12df9.
- instance: port/instance-a6eb 8f55d12353. Agent a6eb8ebbb6ed6f46d.
- browse/project/user: port/browse-ui 81e50296b6. Agent af2de9e9a09d320cf.
- home: port/home-2 c0ae2002ed. Agent af9bb95f84ebfe004.
- skins: port/skins-2 e6d1e63928. Agent a385f72ed8578b648.
- screenshots: port/screenshots-2 a63576b20e. Agent af9ddc7061d314df6.
- servers 1 (list/layout/overview/world): port/servers-1 13acfdd100 (untypechecked wip). Agent a69145a463e699f28.
- servers 2 (console/backups/access/history): port/servers-2 16760ef7b7. Agent a7d2d86de21f5e7f3.
- servers 3 (files/content): port/servers-3 7e48468efe. Agent ae47ac88608af9d23.
- servers 4 (settings modal + server modals): not started, base port/servers-4 b5add1297e.
