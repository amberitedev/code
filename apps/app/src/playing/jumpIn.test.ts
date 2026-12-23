import { describe, expect, it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'

import { canQuickPlay, jumpItems, jumpRange, jumpTarget } from './jumpIn.ts'
import { motdRuns } from './motd.ts'
import { instance } from './testInstance.ts'

const day = (day: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, day))

const recent = (instanceId: string, name: string, played: number) => ({
	instanceId,
	iconUrl: null,
	world: {
		key: `singleplayer:${name}`,
		name,
		lastPlayed: day(played),
		icon: null,
		displayStatus: 'normal' as const,
		kind: {
			_tag: 'Singleplayer' as const,
			path: name,
			gameMode: 'survival' as const,
			hardcore: false,
			locked: false,
		},
	},
})

const names = (items: ReturnType<typeof jumpItems>) =>
	items.map((item) => (item._tag === 'World' ? item.recent.world.name : item.instance.name))

describe('jumpItems', () => {
	it('shows an instance played after its latest world in place of that world', () => {
		const survival = instance('Survival', { lastPlayed: day(5) })
		const worlds = [recent('Survival', 'Castle', 4), recent('Survival', 'Island', 3)]
		expect(names(jumpItems(worlds, [survival]))).toEqual(['Survival', 'Island'])
		expect(names(jumpItems(worlds, [{ ...survival, lastPlayed: day(2) }]))).toEqual([
			'Castle',
			'Island',
		])
	})

	it('offers three instances never played at most, and no world of a gone instance', () => {
		const fresh = ['A', 'B', 'C', 'D'].map((id) => instance(id, { lastPlayed: null }))
		expect(jumpItems([recent('Gone', 'Ruins', 9)], fresh)).toHaveLength(3)
	})
})

describe('the rows of Jump in', () => {
	it('keeps one full row and follows the kept count', () => {
		expect(jumpRange(5, 2, undefined)).toEqual({ min: 2, max: 5, shown: 5 })
		expect(jumpRange(5, 2, 1)).toEqual({ min: 2, max: 5, shown: 2 })
	})

	it('takes a last row that is not full away as one row', () => {
		expect(jumpTarget(5, -1, 2)).toBe(4)
		expect(jumpTarget(4, 1, 2)).toBe(6)
	})
})

describe('canQuickPlay', () => {
	const newestFirst = ['1.21', '23w14a', '1.19.4', 'a1.0.5_01', 'a1.0.4']

	it('is off for versions from before quick play only', () => {
		expect(canQuickPlay(newestFirst, '1.21', 'Singleplayer')).toBe(true)
		expect(canQuickPlay(newestFirst, '1.19.4', 'Singleplayer')).toBe(false)
		expect(canQuickPlay(newestFirst, '1.19.4', 'Server')).toBe(true)
		expect(canQuickPlay([], '1.19.4', 'Singleplayer')).toBe(true)
	})
})

describe('motdRuns', () => {
	it('reads codes, and components that hand their look down', () => {
		expect(motdRuns('§aHello §lworld§r!')).toEqual([
			{ color: '#55ff55', text: 'Hello ' },
			{ color: '#55ff55', bold: true, text: 'world' },
			{ text: '!' },
		])
		expect(motdRuns({ text: '', color: 'gold', extra: [{ text: 'A', bold: true }, 'B'] })).toEqual([
			{ color: '#ffaa00', bold: true, text: 'A' },
			{ color: '#ffaa00', text: 'B' },
		])
	})
})
