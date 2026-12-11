// The home page.

import defaultWorld from '../fake/worlds/default.ts'
import type { State } from '../flow.ts'

export default [
	{ name: 'home', world: defaultWorld, path: '/' },
	// The library on it writes the shared library cache: a write of a page's own.
	{ name: 'home-page', world: defaultWorld, path: '/', area: 'page' },
] satisfies ReadonlyArray<State>
