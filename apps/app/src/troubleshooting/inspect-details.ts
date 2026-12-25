import { Opener } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { HttpClient } from 'effect/http'
import { Command } from 'effect/ui'

import { copyAsPaste } from './paste.ts'

/** Copies a link to why something failed and opens it. */
export class InspectDetails extends Command.Service<InspectDetails>()(
	'troubleshooting/InspectDetails',
	{ args: { details: Schema.String }, error: Schema.String },
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const opener = yield* Opener.Opener
			const http = yield* HttpClient.HttpClient
			return Effect.fn('InspectDetails')(
				function* ({ details }) {
					const url = yield* copyAsPaste(details)
					if (url !== null) yield* opener.openUrl(url)
				},
				Effect.mapError(({ message }) => message),
				Effect.provideService(HttpClient.HttpClient, http),
			)
		}),
	)
}
