import { ClientSettings as ClientSettingsSchema } from '@amberite/contracts/settings'
import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'
import * as Stream from 'effect/Stream'
import { Query } from 'effect/ui'

import { Desktop } from '../../desktop.ts'

/** This computer's App settings, after each change. */
export class ClientSettings extends Query.StreamService<ClientSettings>()(
	'settings/ClientSettings',
	{ success: ClientSettingsSchema },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop.WatchClientSettings().pipe(
					Stream.tapError((error) => Effect.logWarning('Lost the App settings', error)),
					// Retries forever, so the error never reaches the entry.
					Stream.retry(Schedule.spaced('2 seconds')),
					Stream.orDie,
				),
		),
	)
}
