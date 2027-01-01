import { Backend } from '@amberite/client-runtime/backend'
import { Cores } from '@amberite/client-runtime/core'
import { dangerous } from '@amberite/client-runtime/servers'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command, UiSchema } from 'effect/ui'

import { coreCauseMessage } from '../causeMessage.ts'
import { onCore } from './onCore.ts'

const Outcome = UiSchema.TaggedEnum({ Succeeded: {}, Failed: { message: Schema.String } })

/** Retry a failed backup or restore, dismiss an operation that ended, or drop a queued one. */
export const BackupStep = Schema.TaggedUnion({
	Retry: { backupId: Schema.String },
	RetryRestore: { backupId: Schema.String, operationId: Schema.Int },
	Dismiss: { operationId: Schema.Int },
	Cancel: { operationId: Schema.Int },
})

export class StepServerBackup extends Command.Service<StepServerBackup>()('servers/StepBackup', {
	args: { coreId: Schema.String, serverId: Schema.String, step: BackupStep },
	success: Outcome,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const cores = yield* Cores
			const backend = yield* Backend
			return ({ coreId, serverId, step }) =>
				onCore(cores, coreId, (core) =>
					BackupStep.match(step, {
						Retry: ({ backupId }) => core.RetryBackup({ serverId, backupId }),
						// A Core only makes a failed backup again, so this is a new restore of the same one.
						RetryRestore: ({ backupId, operationId }) =>
							dangerous(coreId).pipe(
								Effect.flatMap((ticket) => core.RestoreBackup({ serverId, backupId }, ticket)),
								// The restore is on its way: the old failure staying on screen is no failure of it.
								Effect.andThen(Effect.ignore(core.AckOperation({ serverId, operationId }))),
							),
						Dismiss: ({ operationId }) => core.AckOperation({ serverId, operationId }),
						Cancel: ({ operationId }) => core.CancelOperation({ serverId, operationId }),
					}),
				).pipe(
					Effect.provideService(Backend, backend),
					Effect.as(Outcome.Succeeded()),
					Effect.catchCause((cause) =>
						Effect.succeed(Outcome.Failed({ message: coreCauseMessage(cause) })),
					),
				)
		}),
	)
}
