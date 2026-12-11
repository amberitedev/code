// The servers page and its new-server flow.

import defaultWorld from '../fake/worlds/default.ts'
import twoCoresWorld from '../fake/worlds/two-cores.ts'
import { click, hover, mouse, press, type State, wait } from '../flow.ts'

export default [
	{ name: 'servers-empty', world: defaultWorld, path: '/hosting/manage/' },
	{
		name: 'servers-new-server-hover',
		world: defaultWorld,
		path: '/hosting/manage/',
		steps: [hover('New server')],
	},
	// With one Core, New server goes straight to setup; the Core is asked for with two.
	{
		name: 'servers-choose-core',
		world: twoCoresWorld,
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
		world: twoCoresWorld,
		path: '/hosting/manage',
		steps: [click('New server')],
		area: 'page',
	},
	{
		name: 'servers-choose-core-hover-page',
		world: twoCoresWorld,
		path: '/hosting/manage',
		steps: [
			click('New server'),
			hover({ role: 'button', name: 'BASEMENT-NAS https://core1.amberite.test' }),
		],
		area: 'page',
	},
	// Mid-leave: the modal is still in `body`, fading out.
	{
		name: 'servers-choose-core-closing-page',
		world: twoCoresWorld,
		path: '/hosting/manage',
		steps: [click('New server'), press('Escape'), wait(100)],
		area: 'page',
	},
	// Closed by Escape with the mouse off the New server button. Clicking the X captures the old
	// "Close" tooltip under the mouse before it can move away (PORT: v-tooltip, a base unit).
	{
		name: 'servers-choose-core-closed-page',
		world: twoCoresWorld,
		path: '/hosting/manage',
		steps: [click('New server'), mouse(400, 150), press('Escape'), wait(400)],
		area: 'page',
	},
	{
		name: 'servers-choose-core-reopen-page',
		world: twoCoresWorld,
		path: '/hosting/manage',
		steps: [click('New server'), press('Escape'), wait(400), click('New server')],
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
