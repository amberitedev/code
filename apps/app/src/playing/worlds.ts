import type { ServerOnCore } from '@amberite/client-runtime/instanceList'
import { InstanceWorld } from '@amberite/contracts/engine'
import type { WorldKind } from '@amberite/contracts/engine'
import * as Schema from 'effect/Schema'

import { joinAddress, playAddress } from '../servers/servers.ts'

/** A world or server with its icon as a URL the page can load. */
export const WorldWithIcon = Schema.Struct({
	...InstanceWorld.fields,
	iconUrl: Schema.NullOr(Schema.String),
})
export type WorldWithIcon = typeof WorldWithIcon.Type

export type ServerWorld<W extends InstanceWorld = InstanceWorld> = W & {
	readonly kind: Extract<WorldKind, { readonly _tag: 'Server' }>
}
export type SavedWorld<W extends InstanceWorld = InstanceWorld> = W & {
	readonly kind: Extract<WorldKind, { readonly _tag: 'Singleplayer' }>
}

export const isServer = <W extends InstanceWorld>(world: W): world is ServerWorld<W> =>
	world.kind._tag === 'Server'
export const isSaved = <W extends InstanceWorld>(world: W): world is SavedWorld<W> =>
	world.kind._tag === 'Singleplayer'

const withoutCodes = (text: string) => text.replaceAll(/§[0-9a-fk-orx]/gi, '').replaceAll('§', '')

/** What a world is found by: its folder, or a server's address. */
export const worldId = ({ kind }: Pick<InstanceWorld, 'kind'>) =>
	kind._tag === 'Server' ? kind.address : kind.path

/** Its name without Minecraft's color codes, or where it is when nothing is left. */
export const worldName = (world: Pick<InstanceWorld, 'name' | 'kind'>) =>
	withoutCodes(world.name).trim() || worldId(world)

/** Whether the name holds `search`, with its color codes or without. */
export const nameMatches = (name: string, search: string) => {
	const query = search.trim().toLowerCase()
	return [name, withoutCodes(name)].some((text) => text.toLowerCase().includes(query))
}

/** The address as host and port, so two ways to write one server's compare equal. */
export const sameServerKey = (address: string) => {
	const text = address.trim().toLowerCase()
	const [, bracketed, bare, port] =
		/^(?:\[([^\]]+)\]|([^:]*))(?::(\d+))?$/.exec(text) ?? ([null, undefined, text] as const)
	return `${bracketed ?? bare}:${port ?? 25565}`
}

/**
 * What to give other players for an address this computer joins at: a server on a Core of this
 * computer is at 127.0.0.1 only here.
 */
export const addressToShare = (address: string, servers: ReadonlyArray<ServerOnCore>): string => {
	const key = sameServerKey(address)
	const here = servers.find(
		({ server }) => server.net.onThisComputer && sameServerKey(playAddress(server) ?? '') === key,
	)
	return (here && joinAddress(here.server)) ?? address
}

/** The last played first, the never played last. */
export const byLastPlayed = (a: InstanceWorld, b: InstanceWorld) =>
	(b.lastPlayed?.epochMilliseconds ?? 0) - (a.lastPlayed?.epochMilliseconds ?? 0)

/**
 * The servers once per address. Of two at one address the one `preferred` picks stays, else the
 * first.
 */
export const oncePerAddress = <W extends ServerWorld>(
	servers: ReadonlyArray<W>,
	preferred: (server: W) => boolean,
): ReadonlyArray<W> => {
	const byAddress = new Map<string, W>()
	for (const server of servers) {
		const key = sameServerKey(server.kind.address)
		const held = byAddress.get(key)
		if (held === undefined || (preferred(server) && !preferred(held))) byAddress.set(key, server)
	}
	return [...byAddress.values()]
}

/** What a game starts into to play the world. */
export const quickPlayInto = (kind: WorldKind) =>
	kind._tag === 'Singleplayer'
		? { _tag: 'World' as const, world: kind.path }
		: { _tag: 'Server' as const, address: kind.address }
