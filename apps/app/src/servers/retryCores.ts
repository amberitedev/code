import { AccountCores } from '@amberite/client-runtime/queries/cores'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

/** Reads the account's Cores again. */
export class RetryCores extends Command.Service<RetryCores>()('servers/RetryCores', {
	args: {},
	success: Schema.Void,
	invalidates: () => [AccountCores.entry({})],
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.void))
}
