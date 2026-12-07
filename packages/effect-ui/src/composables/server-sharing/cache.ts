import type { Server } from '@amberite/contracts/core'
import { Effect, Option, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command } from 'effect/ui'

import { GetServer } from '../server-queries.ts'

const serverSchema = Schema.declare(
	(input: unknown): input is Server => typeof input === 'object' && input !== null,
)

export function clearServerShareOnServer(server: Server, sharedInstanceId: string): Server {
	return server.shared_instance_id === sharedInstanceId
		? { ...server, shared_instance_id: null }
		: server
}

/**
 * Forgets the server's own share once it is unpublished (`clearServerSharedInstance`).
 * Patches the cached `GetServer` entry without forcing a refetch.
 */
export class ClearServerSharedInstance extends Command.Service<ClearServerSharedInstance>()(
	'server-sharing/ClearServerSharedInstance',
	{
		args: { serverId: Schema.String, sharedInstanceId: Schema.String },
		success: Schema.NullOr(serverSchema),
		// PORT: packages/ui/src/composables/server-sharing/query-options.ts adds share-diff and
		// shared-instance query invalidation once those Query.Service entries land in UB12.
		writes: (result, { serverId }) => (result ? [GetServer.set({ serverId }, result)] : []),
	},
) {
	static readonly layer = this.toLayer(({ serverId, sharedInstanceId }) =>
		GetServer.peek({ serverId }).pipe(
			Effect.map((current) => {
				const value = AsyncResult.value(current)
				return Option.isSome(value) ? clearServerShareOnServer(value.value, sharedInstanceId) : null
			}),
		),
	)
}
