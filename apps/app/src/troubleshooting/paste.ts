import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'

const PasteCreated = Schema.Struct({ url: Schema.String })

class ClipboardRefused extends Schema.TaggedError<ClipboardRefused>()('ClipboardRefused', {}) {
	override readonly message = 'The clipboard refused the text.'
}

/** Uploads text to mclo.gs, where Minecraft logs are shared. Answers the link. */
export const createPaste = Effect.fn('createPaste')(function* (content: string) {
	const http = yield* HttpClient.HttpClient
	const created = yield* http
		.execute(
			HttpClientRequest.post('https://api.mclo.gs/1/log').pipe(
				HttpClientRequest.bodyUrlParams({ content }),
			),
		)
		.pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(PasteCreated)))
	return created.url
})

/** Copies a link to the text and answers it, or copies the text itself and answers null. */
export const copyAsPaste = Effect.fn('copyAsPaste')(function* (content: string) {
	const url = yield* createPaste(content).pipe(
		Effect.tapError((error) => Effect.logWarning('Could not upload the text', error)),
		Effect.orElseSucceed(() => null),
	)
	yield* Effect.tryPromise({
		try: () => navigator.clipboard.writeText(url ?? content),
		catch: () => new ClipboardRefused(),
	})
	return url
})
