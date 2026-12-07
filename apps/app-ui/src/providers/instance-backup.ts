import { Local } from '@amberite/client-runtime/local'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Schema } from 'effect'
import { Command } from 'effect/ui'

import { install_duplicate_instance, installJobInstanceId } from '../helpers/install.ts'
import { edit, list } from '../helpers/instance.ts'
import type { GameInstance } from '../helpers/types.ts'

/** Whether the content tab offers a backup before a risky change: `provideAppBackup`'s `available`. */
export const instanceBackupAvailable = (instance: Pick<GameInstance, 'quarantined'>) =>
	!instance.quarantined

/** Copies an instance as "<name> - Backup #N", numbered after the backups it already has. */
// PORT: packages/ui `provideAppBackup` (UB04 owns its effect-ui contract); the content tab calls
// this in its place.
export class CreateInstanceBackup extends Command.Service<CreateInstanceBackup>()(
	'app/CreateInstanceBackup',
	{ args: { instanceId: Schema.String, name: Schema.String }, error: ApiCallError },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ instanceId, name }) =>
					Effect.gen(function* () {
						const prefix = `${name} - Backup #`
						const existingNumbers = (yield* list())
							.filter((candidate) => candidate.name.startsWith(prefix))
							.map((candidate) => Number.parseInt(candidate.name.slice(prefix.length), 10))
							.filter(Number.isFinite)
						const nextNumber = existingNumbers.length ? Math.max(...existingNumbers) + 1 : 1
						const backupInstanceId = installJobInstanceId(
							yield* install_duplicate_instance(instanceId),
						)
						if (backupInstanceId) {
							yield* edit(backupInstanceId, { name: `${prefix}${nextNumber}` })
						}
					}).pipe(Effect.provideService(Local, local)),
		),
	)
}
