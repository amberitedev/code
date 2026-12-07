import { Local } from '@amberite/client-runtime/local'
import { AppBackup } from '@amberite/effect-ui/providers/app-backup'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Layer, Schema } from 'effect'
import { Command } from 'effect/ui'

import { install_duplicate_instance, installJobInstanceId } from '../helpers/install.ts'
import { edit, list } from '../helpers/instance.ts'
import type { GameInstance } from '../helpers/types.ts'

/** Whether the content tab offers a backup before a risky change: `provideAppBackup`'s `available`. */
export const instanceBackupAvailable = (instance: Pick<GameInstance, 'quarantined'>) =>
	!instance.quarantined

const createInstanceBackup = (instanceId: string, name: string) =>
	Effect.gen(function* () {
		const prefix = `${name} - Backup #`
		const existingNumbers = (yield* list())
			.filter((candidate) => candidate.name.startsWith(prefix))
			.map((candidate) => Number.parseInt(candidate.name.slice(prefix.length), 10))
			.filter(Number.isFinite)
		const nextNumber = existingNumbers.length ? Math.max(...existingNumbers) + 1 : 1
		const backupInstanceId = installJobInstanceId(yield* install_duplicate_instance(instanceId))
		if (backupInstanceId) {
			yield* edit(backupInstanceId, { name: `${prefix}${nextNumber}` })
		}
	})

/** Copies an instance as "<name> - Backup #N", numbered after the backups it already has. */
export class CreateInstanceBackup extends Command.Service<CreateInstanceBackup>()(
	'app/CreateInstanceBackup',
	{ args: { instanceId: Schema.String, name: Schema.String }, error: ApiCallError },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ instanceId, name }) =>
					createInstanceBackup(instanceId, name).pipe(Effect.provideService(Local, local)),
		),
	)
}

/** Provides `AppBackup` for an instance page subtree (`provideInstanceBackup`). */
export const appBackupLayer = (instance: Pick<GameInstance, 'id' | 'name' | 'quarantined'>) =>
	Layer.effect(
		AppBackup,
		Effect.map(Local, (local) => ({
			available: instanceBackupAvailable(instance),
			createBackup: () =>
				createInstanceBackup(instance.id, instance.name).pipe(Effect.provideService(Local, local)),
		})),
	)
