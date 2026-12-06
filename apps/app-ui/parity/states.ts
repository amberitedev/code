// Every page and state the port must match. Each one passes on the old UI by definition; the port
// is done when the new UI passes all of them.

import defaultWorld from './fake/worlds/default.ts'
import { click, hover, type State } from './flow.ts'

export const STATES: ReadonlyArray<State> = [
	{ name: 'home', world: defaultWorld, path: '/' },
	{ name: 'servers-empty', world: defaultWorld, path: '/hosting/manage/' },
	{
		name: 'servers-new-server-hover',
		world: defaultWorld,
		path: '/hosting/manage/',
		steps: [hover('New server')],
	},
	{
		name: 'servers-choose-core',
		world: defaultWorld,
		path: '/hosting/manage/',
		steps: [click('New server')],
	},
]
