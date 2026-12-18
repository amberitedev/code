import { Process } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Query } from 'effect/ui'

import { Engine } from '../../engine.ts'

/** The games running on this machine, the whole list after each start or exit. */
export class Processes extends Query.StreamService<Processes>()('playing/Processes', {
	success: Schema.Array(Process),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => () =>
				engine.WatchProcesses().pipe(
					Stream.tapError((error) => Effect.logWarning('Lost the running games', error)),
					// Retries forever, so the error never reaches the entry.
					Stream.retry(Schedule.spaced('2 seconds')),
					Stream.orDie,
				),
		),
	)
}
