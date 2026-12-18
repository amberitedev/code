import type { Server, ServerPower } from '@amberite/contracts/core'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as AsyncResult from 'effect/reactivity/AsyncResult'

export type ServerOnCore = {
	readonly coreId: string
	readonly coreName: string
	readonly server: Server
}

const POWER_LABELS: Record<ServerPower, string> = {
	stopped: 'Offline',
	starting: 'Starting',
	running: 'Online',
	stopping: 'Stopping',
	crashed: 'Crashed',
	killed: 'Offline',
}

/** False once `CoreReachable` says the Core's socket dropped; true until it knows. */
export const reached = (
	watched: ReadonlyArray<{
		readonly args: { readonly coreId: string }
		readonly result: AsyncResult.AsyncResult<boolean, unknown>
	}>,
	coreId: string,
): boolean => {
	const result = watched.find((each) => each.args.coreId === coreId)?.result
	return result === undefined || !AsyncResult.isSuccess(result) || result.value
}

/** How the server's power reads in a badge. */
export const powerLabel = (server: Server): string =>
	server.installing ? 'Installing' : POWER_LABELS[server.power]

/** The badge's color class. */
export const powerTone = (server: Server): string =>
	server.installing || server.power === 'starting' || server.power === 'stopping'
		? 'text-orange'
		: server.power === 'running'
			? 'text-brand'
			: server.power === 'crashed'
				? 'text-red'
				: 'text-secondary'

/** Whether the server runs or is on its way up, so it can be stopped. */
export const isUp = (power: ServerPower): boolean => power === 'running' || power === 'starting'

/** Where players join: the address the Core found players can reach, else its own. */
export const joinAddress = (server: Server): string | null => {
	const outside = server.net.outside
	if (outside) return `${outside.ip}:${outside.port}`
	return server.net.ip === null ? null : `${server.net.ip}:${server.net.port}`
}

/** "Fabric 1.21.1", or null while nothing is installed. */
export const runs = (server: Server): string | null => {
	if (server.gameVersion === null) return null
	const loader = server.loader ?? 'vanilla'
	return `${loader.charAt(0).toUpperCase()}${loader.slice(1)} ${server.gameVersion}`
}

/** Every Core's servers in one list, matching `search` by name, running ones first. */
export const listed = (
	servers: ReadonlyArray<ServerOnCore>,
	search: string,
): ReadonlyArray<ServerOnCore> => {
	const query = search.trim().toLowerCase()
	return servers
		.filter(({ server }) => server.name.toLowerCase().includes(query))
		.toSorted(
			(a, b) =>
				Number(isUp(b.server.power)) - Number(isUp(a.server.power)) ||
				a.server.name.localeCompare(b.server.name),
		)
}

/** A failure's own message, as the contract words it. */
export const failureMessage = (error: unknown): string =>
	typeof error === 'object' && error !== null && 'message' in error && error.message
		? String(error.message)
		: 'Something went wrong. Try again.'

/** A command's message: `done` when it worked, else `failed` with why, a defect included. */
export const answer = <A, B>(done: () => A, failed: (message: string) => B) =>
	Effect.matchCause({
		onSuccess: done,
		onFailure: (cause) => failed(failureMessage(Cause.squash(cause))),
	})

/** "ServerCrashed" as "server crashed". */
export const actionWords = (tag: string): string =>
	tag.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
