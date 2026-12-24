import { LoadingBar } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Query } from 'effect/ui'

import { Engine } from '../../engine.ts'

/** What this machine's engine is busy with, the whole list after each change. */
export class LoadingBars extends Query.StreamService<LoadingBars>()('playing/LoadingBars', {
	success: Schema.Array(LoadingBar),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => () =>
				engine.WatchLoadingBars().pipe(
					Stream.tapError((error) =>
						Effect.logWarning('Lost the loading bars of this machine', error),
					),
					// Retries forever, so the error never reaches the entry.
					Stream.retry(Schedule.spaced('2 seconds')),
					Stream.orDie,
				),
		),
	)
}
