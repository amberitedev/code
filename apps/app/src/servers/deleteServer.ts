import { Backend } from '@amberite/client-runtime/backend'
import { Cores } from '@amberite/client-runtime/core'
import { dangerous } from '@amberite/client-runtime/servers'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

import { causeMessage } from '../causeMessage.ts'
import { ActionFailed } from '../playing/commands.ts'
import { onCore } from './onCore.ts'

/** Deletes a stopped server with its world, files and backups. */
export class DeleteServer extends Command.Service<DeleteServer>()('servers/DeleteServer', {
	args: { coreId: Schema.String, serverId: Schema.String },
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const cores = yield* Cores
			const backend = yield* Backend
			return ({ coreId, serverId }) =>
				onCore(cores, coreId, (core) =>
					Effect.flatMap(dangerous(coreId), (ticket) => core.DeleteServer({ serverId }, ticket)),
				).pipe(
					Effect.asVoid,
					Effect.provideService(Backend, backend),
					// A Core stops deleting when its caller leaves, which would leave backups behind.
					Effect.forkDetach,
					Effect.flatMap(Fiber.join),
					Effect.catchCause((cause) =>
						Effect.fail(new ActionFailed({ reason: causeMessage(cause) })),
					),
				)
		}),
	)
}
