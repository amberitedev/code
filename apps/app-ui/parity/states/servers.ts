// The servers page and its new-server flow.

import defaultWorld from '../fake/worlds/default.ts'
import { click, hover, type State } from '../flow.ts'

export default [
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
	{ name: 'servers-empty-page', world: defaultWorld, path: '/hosting/manage', area: 'page' },
	{
		name: 'servers-new-server-hover-page',
		world: defaultWorld,
		path: '/hosting/manage',
		steps: [hover('New server')],
		area: 'page',
	},
	{
		name: 'servers-choose-core-page',
		world: defaultWorld,
		path: '/hosting/manage',
		steps: [click('New server')],
		area: 'page',
	},
	// Picked by `--scrape` from servers-empty as what covers the most of the new-server flow.
	{
		name: 'servers-new-custom-fabric-hover',
		world: defaultWorld,
		path: '/hosting/manage/',
		steps: [
			click({ role: 'button', name: 'New server' }),
			click({
				role: 'button',
				name: 'Custom setup Start from scratch by picking a loader and game version.',
			}),
			hover({ role: 'radio', name: 'Fabric' }),
		],
	},
	{
		name: 'servers-new-from-instance',
		world: defaultWorld,
		path: '/hosting/manage/',
		steps: [
			click({ role: 'button', name: 'New server' }),
			click({
				role: 'button',
				name: 'From instance Use one of your instances. The server keeps following it.',
			}),
			hover({ role: 'button', name: 'Select' }),
		],
	},
] satisfies ReadonlyArray<State>
