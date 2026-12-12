import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { SecureRandom } from 'effect/crypto'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'

import type { Env } from './types'

// The DSN's public key and project, posted to as the browser SDK does. Not a secret.
const ENVELOPE_URL =
	'https://o4511631054733312.ingest.de.sentry.io/api/4512543945785424/envelope/?sentry_version=7&sentry_key=d8a3338318c66e053c2a8b03f7a3ee61'
// Session tokens, Core keys and tickets, wherever an error message or stack happens to quote one.
const SECRETS = /\b(?:mra|amc)_[A-Za-z0-9]+|\beyJ[\w-]+\.[\w-]+\.[\w-]*/g
const FRAME = /^\s*at (?:async )?(?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/

/** Where an error report says a failed call was made. */
export type CallSite = { method: string; url: string }

/**
 * Sends an unexpected error to Sentry without delaying the response, only where `SENTRY_ENABLED`
 * is set: the production Worker. Carries the method and path, never headers, query or body.
 */
export const reportError = Effect.fn('sentry.reportError')(function* (
	error: unknown,
	site: CallSite,
	env: Env,
	waitUntil: (promise: Promise<unknown>) => void,
) {
	if (env.SENTRY_ENABLED !== 'true') return
	const url = new URL(site.url)
	const eventId = SecureRandom.uuidV4Unsafe().replaceAll('-', '')
	const event = {
		event_id: eventId,
		timestamp: (yield* Clock.currentTimeMillis) / 1000,
		platform: 'javascript',
		level: 'error',
		environment: 'production',
		request: { method: site.method, url: `${url.origin}${url.pathname}` },
		// The error and what caused it, such as the D1 error under a `SqlError`, oldest first.
		exception: { values: causes(error).map(exceptionValue).reverse() },
	}
	const envelope = [{ event_id: eventId }, { type: 'event' }, event]
		.map((part) => JSON.stringify(part))
		.join('\n')
		.replace(SECRETS, '[redacted]')
	const send = HttpClient.execute(
		HttpClientRequest.post(ENVELOPE_URL).pipe(HttpClientRequest.bodyText(envelope)),
	).pipe(Effect.scoped, Effect.ignore, Effect.provide(FetchHttpClient.layer))
	waitUntil(Effect.runPromiseWith(yield* Effect.context<never>())(send))
})

/** `error` and the chain of errors that caused it, newest first. */
function causes(error: unknown): Error[] {
	const chain = [error instanceof Error ? error : new Error(String(error))]
	for (let cause = chain[0]?.cause; cause instanceof Error && chain.length < 5; cause = cause.cause)
		chain.push(cause)
	return chain
}

function exceptionValue(exception: Error) {
	// Sentry wants the oldest frame first.
	const frames = (exception.stack ?? '')
		.split('\n')
		.flatMap((line) => {
			const match = FRAME.exec(line)
			if (!match) return []
			const [, fn, filename, lineno, colno] = match
			return [{ function: fn, filename, lineno: Number(lineno), colno: Number(colno) }]
		})
		.reverse()
	return {
		type: exception.name,
		value: exception.message,
		...(frames.length > 0 && { stacktrace: { frames } }),
	}
}
