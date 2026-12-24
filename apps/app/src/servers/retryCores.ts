import { Desktop } from '@amberite/client-runtime/desktop'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

/** Asks the backend for the account now. Its Cores then list themselves. */
export class RetryCores extends Command.Service<RetryCores>()('servers/RetryCores', {
	args: {},
	success: Schema.Void,
}) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => () => desktop.RefreshAccount().pipe(Effect.ignore)),
	)
}
