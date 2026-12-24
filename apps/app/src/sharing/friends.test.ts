import type { Friend } from '@amberite/contracts/desktop'
import { describe, expect, it } from '@effect/vitest'

import { cardBatch, peopleToAdd, sections } from './friends.ts'

const friend = (username: string, rest: Partial<Friend> = {}): Friend => ({
	userId: username,
	username,
	displayName: null,
	avatarUrl: null,
	accepted: true,
	incoming: false,
	created: '2026-01-01T00:00:00Z',
	presence: null,
	...rest,
})

describe('sections', () => {
	const friends = [
		friend('cleo', { presence: { playing: 'Skyblock' } }),
		friend('ben', { presence: { playing: null } }),
		friend('ana'),
		friend('dan', { accepted: false }),
		friend('eve', { accepted: false, incoming: true, created: '2026-01-01T00:00:00Z' }),
		friend('Neo', { accepted: false, incoming: true, created: '2026-02-01T00:00:00Z' }),
	]
	const names = (search?: string) =>
		Object.values(sections(friends, search)).map((each) => each.map((f) => f.username))

	it('splits friends by what they are doing, and requests by who sent them, newest first', () => {
		expect(names()).toEqual([['Neo', 'eve'], ['cleo'], ['ben'], ['ana'], ['dan']])
	})

	it('narrows every section to the names that hold the search', () => {
		expect(names(' NE ')).toEqual([['Neo'], [], [], [], []])
	})
})

describe('peopleToAdd', () => {
	it('offers only accounts that match and are not the user, known, blocked or picked', () => {
		const user = (id: string) => ({ id, username: id, displayName: null, avatarUrl: null })
		const offered = peopleToAdd(
			{
				userId: 'alme',
				friends: [friend('alex')],
				blocked: [{ userId: 'alf', username: 'alf', displayName: null, avatarUrl: null }],
			},
			['alme', 'alex', 'alf', 'Alice', 'alma', 'bob'].map(user),
			'al',
			[user('alma')],
		)
		expect(offered.map((each) => each.username)).toEqual(['Alice'])
	})
})

describe('cardBatch', () => {
	it('is the same for every friend in a group of at most 100, whatever their order', () => {
		const friends = Array.from({ length: 120 }, (_, n) => friend(String(n).padStart(3, '0')))
		const first = cardBatch(friends, '000')
		expect(first).toHaveLength(100)
		expect(cardBatch([...friends].reverse(), '099')).toEqual(first)
		expect(cardBatch(friends, '119')).toHaveLength(20)
	})
})
