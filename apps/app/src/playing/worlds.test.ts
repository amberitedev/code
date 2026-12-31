import { describe, expect, it } from 'vitest'

import { onCore } from './testInstance.ts'
import {
	addressToShare,
	nameMatches,
	oncePerAddress,
	sameServerKey,
	type ServerWorld,
	worldName,
} from './worlds.ts'

const server = (name: string, address: string): ServerWorld => ({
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

describe('a server by its address', () => {
	it.each([
		['Play.Example.net', 'play.example.net:25565'],
		['[::1]:25565', '::1:25565'],
		['play.example.net:25570', 'play.example.net:25570'],
	])('%s is %s', (address, key) => {
		expect(sameServerKey(address)).toBe(key)
	})

	it('shows once, as the preferred of two entries', () => {
		const shown = oncePerAddress(
			[server('Mine', 'a.net'), server('Project', 'a.net:25565'), server('Other', 'b.net')],
			({ name }) => name === 'Project',
		)
		expect(shown.map(({ name }) => name)).toEqual(['Project', 'Other'])
	})
})

it("gives other players the server's own address, not where this computer joins", () => {
	const servers = [
		onCore('mine', {
			net: {
				ip: '5.6.7.8',
				port: 40000,
				outside: null,
				gamePort: 25570,
				onThisComputer: true,
			},
		}),
	]
	expect(addressToShare('127.0.0.1:25570', servers)).toBe('5.6.7.8:40000')
	expect(addressToShare('127.0.0.1:25565', servers)).toBe('127.0.0.1:25565')
})

describe("a name with Minecraft's color codes", () => {
	it('is shown and found without them, and falls back to the address', () => {
		expect(worldName(server('§6Gold §lrush', 'a.net'))).toBe('Gold rush')
		expect(worldName(server('§6', 'a.net'))).toBe('a.net')
		expect(nameMatches('§6Gold §lrush', 'gold rush')).toBe(true)
		expect(nameMatches('Gold rush', 'a.net')).toBe(false)
	})
})
