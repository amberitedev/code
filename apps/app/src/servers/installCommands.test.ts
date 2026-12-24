import type { ContentRow } from '@amberite/contracts/engine'
import { expect, it } from 'vitest'

import { addonsToDisable } from './installCommands.ts'

const row = (path: string, version_id: string | null, disabled_player = false) =>
	({
		path,
		version_id,
		server: { disabled_server: false, disabled_player },
	}) as unknown as ContentRow

const rows = [
	row('mods/fits.jar', 'v1'),
	row('mods/old.jar', 'v2', true),
	row('mods/own.jar', null),
]

it('turns off nothing when content is kept', () => {
	expect(addonsToDisable(rows, 'keep', new Set())).toEqual([])
})

it('turns off what does not fit the new version, files from outside Modrinth included', () => {
	expect(addonsToDisable(rows, 'disableIncompatible', new Set(['v1']))).toEqual([
		{ projectPath: 'mods/old.jar', side: 'server' },
		{ projectPath: 'mods/own.jar', side: 'server' },
		{ projectPath: 'mods/own.jar', side: 'player' },
	])
})

it('turns off everything still on', () => {
	expect(addonsToDisable(rows, 'disableAll', new Set(['v1']))).toHaveLength(5)
})
