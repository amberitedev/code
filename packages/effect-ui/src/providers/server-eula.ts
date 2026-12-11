import { Effect, Schema } from 'effect'
import { Command } from 'effect/ui'

import { makeQuestion } from './question.ts'

/** Shows the Minecraft EULA at `url` to a Core's owner. Resolves true when they accept it. */
export const serverEula = makeQuestion<string, boolean>('ServerEula', false)

export class AskServerEula extends Command.Service<AskServerEula>()('ui/AskServerEula', {
	args: { url: Schema.String },
	success: Schema.Boolean,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			serverEula.asker,
			(ask) =>
				({ url }) =>
					ask(url),
		),
	)
}
