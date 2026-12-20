import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

/** Puts text on the clipboard. */
export class CopyText extends Command.Service<CopyText>()('app/CopyText', {
	args: { text: Schema.String },
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(({ text }) =>
			Effect.promise(() => navigator.clipboard.writeText(text)).pipe(Effect.ignore),
		),
	)
}
