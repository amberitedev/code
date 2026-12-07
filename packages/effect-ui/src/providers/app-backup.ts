import { ApiCallError } from '@amberite/shared/errors'
import { Context, Effect, Layer } from 'effect'
import { Command } from 'effect/ui'

export interface AppBackupContext {
	readonly createBackup: () => Effect.Effect<void, ApiCallError>
	readonly available?: boolean
}

/** Capability for creating a local app backup of the active instance (`provideAppBackup`). */
export class AppBackup extends Context.Service<AppBackup, AppBackupContext>()('ui/AppBackup') {
	static readonly unavailable = Layer.succeed(AppBackup, {
		available: false,
		createBackup: () => Effect.void,
	})
}

export class CreateAppBackup extends Command.Service<CreateAppBackup>()(
	'ui/app-backup/CreateAppBackup',
	{ error: ApiCallError },
) {
	static readonly layer = this.toLayer(
		Effect.map(AppBackup, (backup) => () => backup.createBackup()),
	)
}
