# Porting a feature to the Effect UI

The old Vue UI is the answer key. The parity harness (`apps/app-ui/parity`) opens the old UI and the new one in Chromium, feeds both the same fake data, and fails on any difference. You are done when your states pass.

## The loop

1. **Scrape.** Find the states worth checking (below). Paste the ones it prints into your feature's own file, `parity/states/<feature>.ts`.
2. **Write fake data.** Fill the world for your feature so the pages show real content, not errors.
3. **Add states.** One state per look a user can see: the page, a hover, an open dialog, an empty list.
4. **Port.** Build the feature in `apps/app-ui`. Look at the old code in `apps/app-frontend` and `packages/ui`, but never edit it.
5. **Run parity** on your states. Read the report, fix, repeat until every state passes.

## Commands

Run from the repo root.

- `node apps/app-ui/parity/run.ts --scrape <state> [--budget N --depth N --pick N]` explores the old UI from a state (clicks, hovers) and prints the states that cover the most. `--budget` is how many tabs it may open (default 40), `--depth` how many clicks deep (2), `--pick` how many states to print (10).
- `node apps/app-ui/parity/run.ts --self-test` drives the old UI three times and fails on any difference. Run it after every world or state change. A failure here is the harness or the world, not your port: usually something random or time-based on the page.
- `node apps/app-ui/parity/run.ts [filters...]` is a parity run: old UI twice, new UI once. A filter keeps the states whose name contains it, so `run.ts servers-new` runs every `servers-new*` state.
- `--final` judges every page state on the whole window: the gate once the shell is ported.
- `npx tsc -p apps/app-ui/parity` type-checks worlds and states.

Old UI runs are cached by world, so the first run after a world change is slow and the next ones are fast.

## Reading a run

Each run writes `.data/parity/<time>-<mode>/`.

- `index.html` shows every capture side by side: old, new, and the differing pixels in red. Failed states are open. Start here.
- `summary.json` has the same result for tools: per state, per capture, a list of differences with a `kind` (`pixels`, `tree`, `aria`, `wire`, `animations`, `storage`, `effects`, `errors`, `page`) and a message.
- `<state>/NN-<step>.old.png`, `.new.png` and `.json` are one capture each (after each step, and again 100ms later for hovers). The `.json` has the full render tree the comparison used.

`tree` and `aria` differences name the node, so you can find it in the old markup. `wire` means the two UIs sent different requests. `errors` means the new UI logged something the old one did not.

## Writing fake answers

A world (`parity/fake/world.ts`) is plain typed data: `now`, `answers`, `external`, `appEvents`, `coreEvents`. Both UIs get the same one.

`answers` is keyed by route, named after the contracts: file, group, name, such as `app.settings.getSettings` or `engine.instances.ListInstances`. Each key holds a list; the first entry whose parts fit the request is used.

```ts
'engine.instances.GetInstances': [
	{
		query: { ids: '["local:abc"]' }, // optional: must equal the request's query
		answer: [instance],              // typed from the contract
	},
],
'app.friends.listFriends': [
	{ status: 500, error: { error: 'internal_error', description: 'Down' } }, // a failure
],
```

- `params`, `query` and `body` are each optional and, when given, must equal the request's whole value. Query values are strings, so a JSON list is text. Leave a part out to match anything.
- `core: 0` answers for the first Core instead of the App.
- `external` answers hosts outside Amberite, keyed `METHOD url` with `status`, `type` and a text `body`.
- `appEvents` are what the App's event socket sends when it opens. `coreEvents` is per Core index: for a subscribed topic, the events to send back. Both are typed from the contracts.

Do not hand-copy responses. Copy from the old UI: the scrape and `fake/seed.ts` (`node apps/app-ui/parity/fake/seed.ts <fixture> <name> [paths]`) can record a real dev stack's answers into a starting world.

## A feature world

`worlds/default.ts` is a fresh App: no instances, no servers, no friends. Bulky Modrinth data (game versions, loaders, skins, manifests) lives in `worlds/reference/` and is imported. Keep the default small.

Your feature gets its own file, `worlds/<feature>.ts`, built from the default plus what it needs:

```ts
import type { World } from '../world.ts'
import defaultWorld from './default.ts'

export default {
	...defaultWorld,
	answers: {
		...defaultWorld.answers,
		// Replaces every answer for this route.
		'engine.instances.ListInstances': [{ answer: [survival] }],
		// Adds one answer in front of the default's, which still answers everything else.
		'engine.instances.GetInstances': [
			{ query: { ids: '["local:survival"]' }, answer: [survival] },
			...defaultWorld.answers['engine.instances.GetInstances'],
		],
	},
} satisfies World
```

Keep `satisfies World` so a wrong shape fails to compile. Put the example data in a `const` at the top of the file, and any big recorded data in `worlds/reference/`. Then use the world in your states: `{ name: 'instances-list', world: instancesWorld, path: '/library' }`.

## Unanswered requests

A scrape ends with "The world has no answer for these". Each line is a request the UI sent that your world cannot answer: `app.skins.listSkins {"params":{},"query":{}}` is a route key with the request's core, params, query and body; a bare `GET https://...` is an external URL. The UI got a 501 and probably shows an error.

Fix: add an answer for that route key (matching the printed params and query), or an `external` entry for the URL, then scrape again. A state that sends unanswered requests is not a good state to keep.

## Page area

Page states use `area: 'page'`. They compare only the page area, so a page can be ported before the shell around it is. Shell states leave `area` off and compare the whole window.

- The page area is the `.router-view` element plus what pages teleport out of it: every child of `body` outside `#app` (modals, menus) and the children of the shell's `#sidebar-teleport-target` and `#teleports`. Their render tree, accessibility tree and animations are compared.
- Pixels are compared only inside the `.router-view` box, give or take one per channel, and not in its 12px corners, where the shell shows through. Where an element with a backdrop `blur(r)` crosses the box's edge, a band 3r wide inside that edge is masked too, since the blur mixes in the shell; the report counts the differing pixels it hid. A teleport's pixels outside that box (a modal's backdrop over the shell) are left to window states.
- Mount into `#app`, put the class `router-view` on exactly one element, and give it the old box's size: 916×753 in the default 1280×800 window. Its position may differ.
- The old `.router-view` also holds shell parts: the loading bar, `#background-teleport-target` and the OverlayScrollbars scrollbars. A page state passes only once those match too.
- Teleport what the old UI teleports to the same target, in the same structure.
- Every read (GET) the new UI sends must also be sent by the old UI, and no more often. Writes and storage must match exactly, except what only the old shell writes, listed in `SHELL_ONLY` in `parity/compare.ts`. That list goes when the shell lands.
- Errors, history and other effects are checked across the whole page.

## Twin tests for base components

Parity judges whole pages, so a `packages/ui` component ported into `packages/effect-ui` is checked by a twin test before any page uses it. `twin` (`packages/effect-ui/src/testing/twin.ts`) mounts the Vue original and the port side by side in Chromium, with the App's global CSS and English i18n, and fails unless they match in tags, attributes (scope ids included), class sets, text, boxes and every computed style. It checks once mounted and again after each step.

Put `<Name>.twin.test.ts` next to the port:

```ts
import OldButton from '@modrinth/ui/src/components/base/buttons/Button.vue'

test('a colored Button matches the original', () =>
	twin({
		vue: { component: OldButton, props: { type: 'colored' }, slots: { default: 'Save' } },
		effect: (h) => Button(h, { type: 'colored' }).children('Save'),
		steps: [{ hover: 'button' }, { click: 'button' }],
	}))
```

- Run it with `vp test run --project effect-ui-browser <files>`.
- A failure lists each differing node by path, such as `/div[1]/span[2] <span class="text-2xl ...">`, then one line per difference. Fix the first one: the rest often follow from it.
- Steps are `hover`, `unhover`, `click` and `type` (with `text`). Each one takes a selector, which runs inside each side.
- A slot is a string, or a function that returns Vue nodes (`() => h(OldButton, ...)`). `vue.setup` installs anything else the original injects.
- The Vue file is compiled with the scope id the old build gave it, so the port must copy `data-v-*` exactly. Each side is read with only its own component CSS on, so the original's styles can't hide a rule the port forgot.
- Transitions and animations are read at their end. `transition.browser.test.ts` checks timing.
- Not covered: content teleported out of the root (modals, menus), keyboard focus (`:focus-visible`), async work beyond two frames, Vue prop types (the `.vue` import is untyped), and locales other than English.

## Memory etiquette

The machine is shared with other agents.

- Runs go through one machine-wide parity server that holds a queue and waits for free memory before opening tabs, and builds wait for a machine-wide build slot. Expect a wait when others are running. Do not retry or start a second run to speed it up.
- Do not start your own browsers or Playwright sessions for parity work.
- Never kill a process by name or path. Another worktree may own it. Stop only what you started.
- Scrape with a small `--budget` first. Do not run the whole suite: filter to your states, and leave the full run to CI and the orchestrator.
