import type { Server } from '@amberite/contracts/core'
import { ApiCallError } from '@amberite/shared/errors'
import { Schema } from 'effect'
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

const storeServerNames = (names: Record<string, string>) => {
	try {
		localStorage.setItem(SERVER_NAMES_KEY, JSON.stringify(names))
	} catch {}
}

/** Keeps the names of a fetched list. When every Core answered, a server that is not listed is gone. */
export function rememberServerNames(list: {
	readonly servers: ReadonlyArray<Pick<Server, 'server_id' | 'name'>>
	readonly offline_cores: ReadonlyArray<string>
}): void {
	storeServerNames({
		...(list.offline_cores.length > 0 ? serverNames() : {}),
		...Object.fromEntries(list.servers.map((server) => [server.server_id, server.name])),
	})
}

/** Keeps the name of one server read from its Core. */
export function rememberServerName(server: Pick<Server, 'server_id' | 'name'>): void {
	storeServerNames({ ...serverNames(), [server.server_id]: server.name })
}

/**
 * Every query about servers on Cores, as the `['servers']` key prefix of `serverKeys` was. The
 * longer keys are each a query's service and args, invalidated with `X.invalidate(args)`.
 */
export const ServersTag = Query.Tag('servers')

const serverSchema = Schema.declare(
	(input: unknown): input is Server => typeof input === 'object' && input !== null,
)

/**
 * A server, from the Core that has it (`serverDetailQueryOptions`). Its Core's `server_changed`
 * event invalidates it. The App provides the layer: a plain call, as a Core that does not answer
 * is offline and is not retried, and `rememberServerName` on success.
 */
export class GetServer extends Query.Service<GetServer>()('servers/GetServer', {
	args: { serverId: Schema.String },
	success: serverSchema,
	error: ApiCallError,
	staleTime: '30 seconds',
	tags: [ServersTag],
}) {}

/**
 * The id of the Core that has a server (`serverCoreQueryOptions`). Fails `not_found` when no
 * listed Core has it. The App provides the layer, with no retry.
 */
export class GetServerCore extends Query.Service<GetServerCore>()('servers/GetServerCore', {
	args: { serverId: Schema.String },
	success: Schema.String,
	error: ApiCallError,
	staleTime: 'Infinity',
	tags: [ServersTag],
}) {}
