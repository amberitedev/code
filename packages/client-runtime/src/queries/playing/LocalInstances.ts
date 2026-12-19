import { Instance } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Query } from 'effect/ui'

import { Engine } from '../../engine.ts'

/**
 * This machine's instances, the whole list after each change. A dropped watch keeps the last list
 * and watches again.
 */
export class LocalInstances extends Query.StreamService<LocalInstances>()(
	'playing/LocalInstances',
	{ success: Schema.Array(Instance) },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => () =>
				engine.WatchInstances().pipe(
					Stream.tapError((error) =>
						Effect.logWarning('Lost the instances of this machine', error),
					),
					// Retries forever, so the error never reaches the entry.
					Stream.retry(Schedule.spaced('2 seconds')),
					Stream.orDie,
				),
		),
	)
}
