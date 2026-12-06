// Every page and state the port must match. Each one passes on the old UI by definition; the port
// is done when the new UI passes all of them.

import { click, hover, type State } from './flow.ts'

export const STATES: ReadonlyArray<State> = [
	{ name: 'home', fixture: 'default', app: 'alice', path: '/' },
	{ name: 'servers-empty', fixture: 'default', app: 'alice', path: '/hosting/manage/' },
	{
		name: 'servers-new-server-hover',
		fixture: 'default',
		app: 'alice',
		path: '/hosting/manage/',
		steps: [hover('New server')],
	},
	{
		name: 'servers-choose-core',
		fixture: 'default',
		app: 'alice',
		path: '/hosting/manage/',
		steps: [click('New server')],
	},
]
