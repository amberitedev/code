import { Engine } from '@amberite/client-runtime/engine'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command } from 'effect/ui'

import { ShareFailed, shareFailed } from './share-errors.ts'

/** Asks again whether the instance's share has a newer version. Offline, it answers that it has none. */
export class CheckShare extends Command.Service<CheckShare>()('sharing/CheckShare', {
	args: { instanceId: Schema.String },
	success: Schema.Boolean,
	error: ShareFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					navigator.onLine
						? engine.WatchSharedInstanceUpdatePreview({ instanceId }).pipe(
								Stream.runHead,
								Effect.map((preview) => Option.getOrNull(preview)?.updateAvailable === true),
								Effect.mapError(shareFailed),
							)
						: Effect.succeed(false),
		),
	)
}
