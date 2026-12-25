import '../styles.css'

import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { mountApp } from '../mount.ts'
import { ACCOUNT_STATES } from './account.ts'
import { BROWSE_STATES } from './browse.ts'
import { CONTENT_STATES } from './content.ts'
import { HOME_STATES } from './home.ts'
import { INSTANCE_STATES } from './instances.ts'
import { SERVER_STATES } from './servers.ts'
import { SETTINGS_STATES } from './settings.ts'
import { SHELL_STATES } from './shell.ts'
import { pretend } from './world.ts'

// The App on made-up data, for looking at a state a real Core seldom gives: with `vp dev` running in
// apps/app, `/states.html?server-offline` opens that state, and `/states.html` lists them.
const STATES = {
	...HOME_STATES,
	...INSTANCE_STATES,
	...CONTENT_STATES,
	...SERVER_STATES,
	...BROWSE_STATES,
	...SETTINGS_STATES,
	...ACCOUNT_STATES,
	...SHELL_STATES,
}
const name = location.search.slice(1)
const state = STATES[name]
if (state === undefined) {
	const list = document.createElement('ul')
	for (const each of Object.keys(STATES)) {
		const link = document.createElement('a')
		link.href = `?${each}`
		link.textContent = each
		const item = document.createElement('li')
		item.append(link)
		list.append(item)
	}
	document.getElementById('app')?.replaceWith(list)
} else {
	history.replaceState(null, '', state.at)
	Layer.launch(mountApp(pretend(state.world))).pipe(Effect.runFork)
}
