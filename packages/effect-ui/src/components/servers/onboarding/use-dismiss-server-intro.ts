import type { Server } from '@amberite/contracts/core'
import { Effect, Option, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command } from 'effect/ui'

import { GetServer } from '../../../composables/server-queries.ts'

const serverSchema = Schema.declare(
	(input: unknown): input is Server => typeof input === 'object' && input !== null,
)

export function dismissServerIntroOnServer(server: Server): Server {
	return { ...server, flows: { ...server.flows, intro: false } }
}

/**
 * Ends a server's intro in the panel (`useDismissServerIntro`). A Core ends it itself once the
 * server is installed, so this only patches the cached `GetServer` entry while the install runs.
 */
export class DismissServerIntro extends Command.Service<DismissServerIntro>()(
	'servers/DismissServerIntro',
	{
		args: { serverId: Schema.String },
		success: Schema.NullOr(serverSchema),
		writes: (result, { serverId }) => (result ? [GetServer.set({ serverId }, result)] : []),
	},
) {
	static readonly layer = this.toLayer(({ serverId }) =>
		GetServer.peek({ serverId }).pipe(
			Effect.map((current) => {
				const value = AsyncResult.value(current)
				return Option.isSome(value) ? dismissServerIntroOnServer(value.value) : null
			}),
		),
	)
}
