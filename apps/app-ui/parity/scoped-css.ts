// Prints the old App's compiled CSS rules that mention a selector, from the newest old build the
// harness made: `node apps/app-ui/parity/scoped-css.ts .tauri-overlay`. A rule's `[data-v-…]` is the
// scope id a port keeps; `node apps/app-ui/parity/scoped-css.ts data-v-e274a1f1` prints all of that
// component's rules, as its `.css` file holds them.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const needle = process.argv[2]
if (!needle) throw new Error('Usage: node apps/app-ui/parity/scoped-css.ts <selector or data-v-id>')

const builds = join(process.env.LOCALAPPDATA ?? '', 'amberite', 'parity', 'builds')
const newest = readdirSync(builds)
	.filter((name) => name.startsWith('old-'))
	.map((name) => join(builds, name, 'assets'))
	.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]
if (newest === undefined) throw new Error(`No old build in ${builds}: run a parity state first`)

// A plain rule, or an at-rule holding plain rules.
const RULE = /@[^{}]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}|[^{}]+\{[^{}]*\}/g
for (const file of readdirSync(newest).filter((name) => name.endsWith('.css'))) {
	for (const [rule] of readFileSync(join(newest, file), 'utf8').matchAll(RULE)) {
		if (rule.includes(needle)) console.log(rule.trim())
	}
}
