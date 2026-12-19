import type { InstanceWorld } from '@amberite/contracts/engine'
import * as DateTime from 'effect/DateTime'
import { describe, expect, it } from 'vitest'

import { shownWorlds } from './worlds.ts'

const world = (name: string, lastPlayed: string | null): InstanceWorld => ({
	key: `singleplayer:${name}`,
	name,
	lastPlayed: lastPlayed === null ? null : DateTime.makeUnsafe(lastPlayed),
	icon: null,
	displayStatus: 'normal',
	kind: { _tag: 'Singleplayer', path: name, gameMode: 'survival', hardcore: false, locked: false },
})

const server = (name: string, address: string): InstanceWorld => ({
	key: `server:${name}`,
	name,
	lastPlayed: null,
	icon: null,
	displayStatus: 'normal',
	kind: {
		_tag: 'Server',
		index: 0,
		serverId: null,
		source: 'userSynced',
		address,
		packStatus: 'prompt',
		projectId: null,
		contentKind: null,
	},
})

const all = [
	world('Old', '2026-01-01T00:00:00Z'),
	server('Hypixel', 'mc.hypixel.net'),
	world('New', '2026-06-01T00:00:00Z'),
]

describe('shownWorlds', () => {
	it('lists the last played first, then the never played by name', () => {
		expect(shownWorlds(all, '', 'all').map((w) => w.name)).toEqual(['New', 'Old', 'Hypixel'])
	})

	it("finds a server by its address, and keeps to the filter's kind", () => {
		expect(shownWorlds(all, 'hypixel.net', 'all').map((w) => w.name)).toEqual(['Hypixel'])
		expect(shownWorlds(all, 'hypixel.net', 'singleplayer')).toEqual([])
	})
})
