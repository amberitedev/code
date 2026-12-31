import type { ServerOnCore } from '@amberite/client-runtime/instanceList'
import type { Server } from '@amberite/contracts/core'
import { describe, expect, it } from 'vitest'

import { joinAddress, listed, playAddress } from './servers.ts'

const server = (overrides: Partial<Server>): Server =>
	({
		serverId: 'id',
		name: 'Survival',
		power: 'stopped',
		installing: false,
		needsSetup: false,
		net: { ip: null, port: 25565, outside: null, gamePort: 25565, onThisComputer: false },
		...overrides,
	}) as Server

const on = (overrides: Partial<Server>): ServerOnCore => ({
	coreId: 'core',
	coreName: 'Home',
	online: true,
	server: server(overrides),
})

describe('servers', () => {
	it('lists servers to set up first, then by name, matching the search', () => {
		const rows = [
			on({ serverId: 'b', name: 'Beta' }),
			on({ serverId: 'c', name: 'Creative', needsSetup: true }),
			on({ serverId: 'a', name: 'Alpha' }),
		]
		expect(listed(rows, '').map((row) => row.server.serverId)).toEqual(['c', 'a', 'b'])
		expect(listed(rows, ' al ').map((row) => row.server.serverId)).toEqual(['a'])
	})

	it('joins at the outside address when the Core has one', () => {
		expect(joinAddress(server({}))).toBeNull()
		expect(
			joinAddress(
				server({
					net: {
						ip: '1.2.3.4',
						port: 25565,
						outside: { ip: '5.6.7.8', port: 40000 },
						gamePort: 25565,
						onThisComputer: false,
					},
				}),
			),
		).toBe('5.6.7.8:40000')
	})

	it("plays at 127.0.0.1 on the Core's own computer, and where players join elsewhere", () => {
		const at = (onThisComputer: boolean) =>
			server({
				net: {
					ip: '192.168.1.20',
					port: 40000,
					outside: { ip: '5.6.7.8', port: 40000 },
					gamePort: 25570,
					onThisComputer,
				},
			})
		expect(playAddress(at(true))).toBe('127.0.0.1:25570')
		expect(playAddress(at(false))).toBe('5.6.7.8:40000')
		expect(joinAddress(at(true))).toBe('5.6.7.8:40000')
	})
})
