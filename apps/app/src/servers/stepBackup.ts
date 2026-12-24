import { Cores } from '@amberite/client-runtime/core'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command, UiSchema } from 'effect/ui'

import { answer } from './servers.ts'

const Outcome = UiSchema.TaggedEnum({
	Succeeded: {},
	Failed: { title: Schema.String, message: Schema.String },
})

/** Retry a failed backup, dismiss an operation that ended, or drop a queued one. */
export const BackupStep = Schema.Union([
	Schema.TaggedStruct('Retry', { backupId: Schema.String }),
	Schema.TaggedStruct('Dismiss', { operationId: Schema.Int }),
	Schema.TaggedStruct('Cancel', { operationId: Schema.Int }),
])

const FAILED = {
	Retry: 'Could not retry the backup',
	Dismiss: 'Could not dismiss that',
	Cancel: 'Could not cancel',
} as const

export class StepServerBackup extends Command.Service<StepServerBackup>()('servers/StepBackup', {
	args: { coreId: Schema.String, serverId: Schema.String, step: BackupStep },
	success: Outcome,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId, step }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) =>
							step._tag === 'Retry'
								? core.RetryBackup({ serverId, backupId: step.backupId })
								: step._tag === 'Dismiss'
									? core.AckOperation({ serverId, operationId: step.operationId })
									: core.CancelOperation({ serverId, operationId: step.operationId }),
						),
					).pipe(
						answer(
							() => Outcome.Succeeded(),
							(message) => Outcome.Failed({ title: FAILED[step._tag], message }),
						),
					),
		),
	)
}
