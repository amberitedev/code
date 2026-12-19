import type { Friend } from '@amberite/contracts/desktop'
import { describe, expect, it } from '@effect/vitest'

import { incomingRequests, searchMatches, sections } from './friends.ts'

const friend = (username: string, rest: Partial<Friend> = {}): Friend => ({
	userId: username,
	username,
	avatarUrl: null,
	accepted: true,
	incoming: false,
	created: '2026-01-01T00:00:00Z',
	presence: null,
	...rest,
})

describe('sections', () => {
	it('splits friends by what they are doing, and keeps requests apart', () => {
		const { active, online, offline, pending } = sections([
			friend('cleo', { presence: { playing: 'Skyblock' } }),
			friend('ben', { presence: { playing: null } }),
			friend('ana'),
			friend('dan', { accepted: false }),
			friend('eve', { accepted: false, incoming: true }),
		])
		expect([active, online, offline, pending].map((each) => each.map((f) => f.username))).toEqual([
			['cleo'],
			['ben'],
			['ana'],
			['dan'],
		])
	})

	it('lists the requests others sent, newest first', () => {
		const requests = incomingRequests([
			friend('old', { accepted: false, incoming: true, created: '2026-01-01T00:00:00Z' }),
			friend('new', { accepted: false, incoming: true, created: '2026-02-01T00:00:00Z' }),
			friend('sent', { accepted: false }),
		])
		expect(requests.map((each) => each.username)).toEqual(['new', 'old'])
	})
})

describe('searchMatches', () => {
	it('offers to add only accounts that are not the user, a friend or blocked', () => {
		const matches = searchMatches(
			{
				friends: [friend('alex')],
				blocked: [{ userId: 'alf', username: 'alf', avatarUrl: null }],
			},
			['me', 'alex', 'alf', 'alice'].map((id) => ({ id, username: id, avatarUrl: null })),
			'al',
			'me',
		)
		expect(matches.friends.map((each) => each.username)).toEqual(['alex'])
		expect(matches.people.map((each) => each.username)).toEqual(['alice'])
	})
})
