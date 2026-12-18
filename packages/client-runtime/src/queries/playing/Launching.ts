import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Query } from 'effect/ui'

import { Engine } from '../../engine.ts'

/**
 * The ids of the instances starting on this machine: launched, with no game running yet. Every
 * view of an instance shows it starting, and an instance starts once at a time.
 */
export class Launching extends Query.StreamService<Launching>()('playing/Launching', {
	success: Schema.Array(Schema.String),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => () =>
				engine.WatchLaunching().pipe(
					Stream.tapError((error) => Effect.logWarning('Lost the starting instances', error)),
					// Retries forever, so the error never reaches the entry.
					Stream.retry(Schedule.spaced('2 seconds')),
					Stream.orDie,
				),
		),
	)
}
