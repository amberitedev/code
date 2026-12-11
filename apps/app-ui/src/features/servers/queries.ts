import {
	type ProtocolVersion,
	type ServerStatus as Status,
	worlds,
} from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'
import { wire } from '@amberite/client-runtime/wire'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Option, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Query } from 'effect/ui'

const ServerStatusArgs = {
	address: Schema.String,
	protocolVersion: Schema.NullOr(Schema.Struct({ version: Schema.Number, legacy: Schema.Boolean })),
}

/**
 * A Minecraft server's status, as a ping answers it. A modern ping that fails is tried again as a
 * legacy one. Kept 10 minutes after its last reader, and never retried.
 */
// The old key held `normalizeServerAddress(address)` but pinged the address as typed. Args are the
// key here, so each spelling is its own entry: pinging `host:25565` for `host` would skip its SRV lookup.
export class ServerStatus extends Query.Service<ServerStatus>()('servers/ServerStatus', {
	args: ServerStatusArgs,
	success: wire<Status>(),
	error: ApiCallError,
	staleTime: '30 seconds',
	idleTimeToLive: '10 minutes',
}) {
	static readonly layer = this.toLayer(
		Effect.map(Local, (local) => ({ address, protocolVersion }) => {
			const ping = (version: ProtocolVersion | null) =>
				local.call(worlds.GetServerStatus, {
					query: {
						address,
						protocol_version: version?.version ?? null,
						legacy: version?.legacy ?? false,
					},
				})
			return protocolVersion?.legacy
				? ping(protocolVersion)
				: ping(protocolVersion).pipe(Effect.catch(() => ping({ version: 74, legacy: true })))
		}),
	)
}

/**
 * The cached status of a server, without asking it. Undefined when none is cached; an entry goes
 * 10 minutes after its last reader, as the old freshness check did.
 */
export const getFreshCachedServerStatus = (
	address: string,
	protocolVersion: ProtocolVersion | null = null,
) =>
	Effect.map(ServerStatus.peek({ address, protocolVersion }), (result) =>
		Option.getOrUndefined(AsyncResult.value(result)),
	)

/**
 * The status of a server, from the cache while it is fresh. The old App kept this read fresh for
 * 10 minutes, and without the legacy fallback; it shares `ServerStatus`'s entry here.
 */
export const fetchCachedServerStatus = (
	address: string,
	protocolVersion: ProtocolVersion | null = null,
) => ServerStatus.get({ address, protocolVersion })
