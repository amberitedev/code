import { InstanceGroups as Groups } from '@amberite/contracts/playing'
import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'
import * as Stream from 'effect/Stream'
import { Query } from 'effect/ui'

import { Desktop } from '../../desktop.ts'

/** The library's groups and each instance's, after each change. */
export class InstanceGroups extends Query.StreamService<InstanceGroups>()(
	'playing/InstanceGroups',
	{
		success: Groups,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop.WatchInstanceGroups().pipe(
					Stream.tapError((error) => Effect.logWarning('Lost the instance groups', error)),
					// Retries forever, so the error never reaches the entry.
					Stream.retry(Schedule.spaced('2 seconds')),
					Stream.orDie,
				),
		),
	)
}
