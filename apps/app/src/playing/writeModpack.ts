import { Desktop } from '@amberite/client-runtime/desktop'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

import { ActionFailed } from './commands.ts'

export const ModpackExport = Schema.Struct({
	instanceId: Schema.String,
	/** Where the `.mrpack` goes. */
	path: Schema.String,
	name: Schema.String,
	versionId: Schema.String,
	description: Schema.NullOr(Schema.String),
	include: Schema.Array(Schema.String),
})

/** Writes an instance as a Modrinth modpack. */
export class WriteModpack extends Command.Service<WriteModpack>()('playing/WriteModpack', {
	args: ModpackExport.fields,
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => (pack) =>
				desktop.ExportModpack(pack).pipe(
					Effect.asVoid,
					Effect.mapError((error) => new ActionFailed({ reason: error.message })),
				),
		),
	)
}
