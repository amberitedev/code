import type { Server } from '@amberite/contracts/core'
import { Query } from 'effect/ui'

const SERVER_NAMES_KEY = 'server-names'

/**
 * The last name each server had, kept on disk: a Core that is off cannot say what its servers are
 * called. Every read of a server from its Core writes it.
 */
export function serverNames(): Record<string, string> {
	try {
		const stored: unknown = JSON.parse(localStorage.getItem(SERVER_NAMES_KEY) ?? '{}')
		return typeof stored === 'object' && stored !== null ? { ...stored } : {}
	} catch {
		return {}
	}
}

/** Keeps the names of a fetched list. When every Core answered, a server that is not listed is gone. */
export function rememberServerNames(list: {
	readonly servers: ReadonlyArray<Pick<Server, 'server_id' | 'name'>>
	readonly offline_cores: ReadonlyArray<string>
}): void {
	const names = {
		...(list.offline_cores.length > 0 ? serverNames() : {}),
		...Object.fromEntries(list.servers.map((server) => [server.server_id, server.name])),
	}
	try {
		localStorage.setItem(SERVER_NAMES_KEY, JSON.stringify(names))
	} catch {}
}

/** Every query about servers on Cores, as the `['servers']` key prefix of `serverKeys` was. */
export const ServersTag = Query.Tag('servers')
