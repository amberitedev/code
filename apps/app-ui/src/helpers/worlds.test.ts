import type { ServerStatus } from '@amberite/contracts/engine'
import { Effect } from 'effect'
import { expect, it, vi } from 'vite-plus/test'

import { FakeError, fakeLocal } from '../testing/fake-local.ts'
import {
	handleDefaultInstanceUpdateEvent,
	normalizeServerAddress,
	refreshServers,
	resolveManagedServerWorld,
	type ServerWorld,
	type World,
} from './worlds.ts'

const server = (index: number, name: string, address: string): ServerWorld => ({
	type: 'server',
	index,
	name,
	address,
	pack_status: 'enabled',
	display_status: 'normal',
})

const ONLINE: ServerStatus = { description: 'A server', enforcesSecureChat: false }

it('normalizes server addresses to a lowercase host and a port', () => {
	expect(normalizeServerAddress(' Play.Example.com ')).toBe('play.example.com:25565')
	expect(normalizeServerAddress('play.example.com:25570')).toBe('play.example.com:25570')
	expect(normalizeServerAddress('play.example.com:nope')).toBe('play.example.com:25565')
	expect(normalizeServerAddress('[::1]:25570')).toBe('::1:25570')
	expect(normalizeServerAddress('')).toBe('')
})

it('finds the managed server by name and address, then by address alone', () => {
	const worlds = [
		server(2, 'Other', 'play.example.com'),
		server(1, 'Managed', 'PLAY.example.com:25565'),
	]
	expect(resolveManagedServerWorld(worlds, 'Managed', 'play.example.com')?.index).toBe(1)
	expect(resolveManagedServerWorld(worlds, 'Renamed', 'play.example.com')?.index).toBe(1)
	expect(resolveManagedServerWorld(worlds, 'Managed', 'elsewhere.com')).toBeNull()
})

it('pings each address once, and again as a legacy server when that fails', async () => {
	vi.spyOn(console, 'error').mockImplementation(() => {})
	const local = fakeLocal((route, request) => {
		if (route !== 'GET /server-status') return undefined
		const query = new URL(request.url).searchParams
		if (query.get('address') === 'up.example.com') return ONLINE
		return query.get('legacy') === 'true' && query.get('address') === 'old.example.com'
			? ONLINE
			: new FakeError(500, 'internal_error', 'No answer')
	})
	const worlds = [
		server(0, 'Up', 'up.example.com'),
		server(1, 'Up again', 'up.example.com'),
		server(2, 'Old', 'old.example.com'),
		server(3, 'Down', 'down.example.com'),
	]

	const data = await Effect.runPromise(
		refreshServers(
			worlds,
			{ 'down.example.com': { refreshing: false, lastSuccessfulRefresh: 5 } },
			{ version: 770, legacy: false },
		).pipe(Effect.provide(local.layer)),
	)

	expect(local.sent().toSorted()).toEqual(
		[
			'GET /server-status?address=up.example.com&protocol_version=770&legacy=false',
			'GET /server-status?address=old.example.com&protocol_version=770&legacy=false',
			'GET /server-status?address=old.example.com&protocol_version=74&legacy=true',
			'GET /server-status?address=down.example.com&protocol_version=770&legacy=false',
			'GET /server-status?address=down.example.com&protocol_version=74&legacy=true',
		].toSorted(),
	)
	expect(data['up.example.com']).toMatchObject({ refreshing: false, rawMotd: 'A server' })
	expect(data['old.example.com']).toMatchObject({ refreshing: false, status: ONLINE })
	expect(data['down.example.com']).toEqual({ refreshing: false, lastSuccessfulRefresh: 5 })
})

it('marks a joined server played now and sorts it first', async () => {
	const worlds: Array<World> = [
		{ ...server(0, 'Recent', 'recent.example.com'), last_played: '2026-01-02T00:00:00Z' },
		server(1, 'Joined', 'joined.example.com'),
	]
	const next = await Effect.runPromise(
		handleDefaultInstanceUpdateEvent(worlds, 'a', {
			instance_id: 'a',
			event: 'server_joined',
			host: 'joined.example.com',
			port: 25565,
			timestamp: '2026-02-01T00:00:00Z',
		}).pipe(Effect.provide(fakeLocal(() => undefined).layer)),
	)
	expect(next.map((world) => [world.name, world.last_played])).toEqual([
		['Joined', '2026-02-01T00:00:00Z'],
		['Recent', '2026-01-02T00:00:00Z'],
	])
	expect(worlds[1]?.last_played).toBeUndefined()
})
