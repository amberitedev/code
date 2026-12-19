import { GameCrash } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Query } from 'effect/ui'

import { Engine } from '../../engine.ts'

/** The games that crashed, until dismissed or launched again, after each change. */
export class Crashes extends Query.StreamService<Crashes>()('playing/Crashes', {
	success: Schema.Array(GameCrash),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => () =>
				engine.WatchCrashes().pipe(
					Stream.tapError((error) => Effect.logWarning('Lost the crashes', error)),
					// Retries forever, so the error never reaches the entry.
					Stream.retry(Schedule.spaced('2 seconds')),
					Stream.orDie,
				),
		),
	)
}
