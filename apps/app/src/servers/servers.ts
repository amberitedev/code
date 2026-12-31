import type { ServerOnCore } from '@amberite/client-runtime/instanceList'
import type { Server, ServerPower } from '@amberite/contracts/core'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import * as Effect from 'effect/Effect'

import { causeMessage } from '../causeMessage.ts'

/** Whether the server runs or is on its way up, so it can be stopped. */
export const isUp = (power: ServerPower): boolean => power === 'running' || power === 'starting'

/** Nothing of the server runs: it was stopped, or it crashed. */
export const isOff = (power: ServerPower): boolean => !isUp(power) && power !== 'stopping'

/** Where Minecraft joins when an address names no port. */
const DEFAULT_PORT = 25565

/** Where players join: the address the Core found players can reach, else its own. See `playAddress`. */
export const joinAddress = ({ net }: Pick<Server, 'net'>): string | null => {
	const { ip, port } = net.outside ?? net
	if (ip === null) return null
	return port === DEFAULT_PORT ? ip : `${ip}:${port}`
}

/**
 * Where this computer joins. On the Core's own computer that is not where the other players do: few
 * routers let a computer reach itself at its address on the internet.
 */
export const playAddress = ({ net }: Pick<Server, 'net'>): string | null =>
	net.onThisComputer ? `127.0.0.1:${net.gamePort}` : joinAddress({ net })

/** "Fabric 1.21.1", or null while nothing is installed. */
export const runs = (server: Server): string | null => {
	if (server.gameVersion === null) return null
	return `${formatLoaderLabel(server.loader ?? 'vanilla')} ${server.gameVersion}`
}

/** Every Core's servers in one list, matching `search`, ones still to be set up first. */
export const listed = (
	servers: ReadonlyArray<ServerOnCore>,
	search: string,
): ReadonlyArray<ServerOnCore> => {
	const query = search.trim().toLowerCase()
	return servers
		.filter(({ server }) =>
			[server.name, runs(server)].some((text) => text?.toLowerCase().includes(query)),
		)
		.toSorted(
			(a, b) =>
				Number(b.server.needsSetup) - Number(a.server.needsSetup) ||
				a.server.name.localeCompare(b.server.name),
		)
}

/** A command's message: `done` when it worked, else `failed` with why, a defect included. */
export const answer = <A, B>(done: () => A, failed: (message: string) => B) =>
	Effect.matchCause({
		onSuccess: done,
		onFailure: (cause) => failed(causeMessage(cause)),
	})
