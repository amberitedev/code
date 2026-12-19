import * as Cause from 'effect/Cause'
import * as Context from 'effect/Context'
import { SecureRandom } from 'effect/crypto'
import * as Effect from 'effect/Effect'
import * as ErrorReporter from 'effect/ErrorReporter'
import {
	FetchHttpClient,
	HttpClient,
	HttpClientRequest,
	HttpServerRequest,
	HttpServerResponse,
} from 'effect/http'
import * as Option from 'effect/Option'

import { Bindings, Origin, WaitUntil } from './services'

// The DSN's public key and project, posted to as the browser SDK does. Not a secret.
const ENVELOPE_URL =
	'https://o4511631054733312.ingest.de.sentry.io/api/4512543945785424/envelope/?sentry_version=7&sentry_key=d8a3338318c66e053c2a8b03f7a3ee61'
// Session tokens, Core keys and tickets, wherever an error message or stack happens to quote one.
const SECRETS = /\b(?:mra|amc)_[A-Za-z0-9]+|\beyJ[\w-]+\.[\w-]+\.[\w-]*/g
const FRAME = /^\s*at (?:async )?(?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/

/**
 * The path a report names in place of the request's, where that would not say which call died: an
 * RPC's name, since every call is a POST to one path.
 */
export const ReportedPath = Context.Reference<string | undefined>('ReportedPath', {
	defaultValue: () => undefined,
})

/**
 * Logs each defect a request dies with, and sends it to Sentry without delaying the response, only
 * where `SENTRY_ENABLED` is set: the production Worker. A report carries the method and path,
 * never headers, query or body. Expected errors and interruptions are not reported.
 */
export const sentryReporter: ErrorReporter.ErrorReporter = {
	[ErrorReporter.TypeId]: ErrorReporter.TypeId,
	report: ({ cause, fiber, timestamp }) => {
		if (Cause.hasInterrupts(cause)) return
		// Effect's HTTP server adds the response it answered with to the cause, as a defect.
		const died = cause.reasons.find(
			(reason) =>
				reason._tag === 'Die' &&
				!HttpServerResponse.isHttpServerResponse(reason.defect) &&
				!ErrorReporter.isIgnored(reason.defect),
		)
		const request = Context.getOption(fiber.context, HttpServerRequest.HttpServerRequest)
		const env = Context.getOption(fiber.context, Bindings)
		if (died?._tag !== 'Die' || Option.isNone(request) || Option.isNone(env)) return
		const url = new URL(fiber.getRef(ReportedPath) ?? request.value.url, fiber.getRef(Origin))
		const site = { method: request.value.method, url: url.origin + url.pathname }
		const report = Effect.logError(
			'Backend request failed',
			site.method,
			url.pathname,
			died.defect,
		).pipe(
			Effect.andThen(
				env.value.SENTRY_ENABLED === 'true' ? send(died.defect, site, timestamp) : Effect.void,
			),
		)
		fiber.getRef(WaitUntil)(Effect.runPromiseWith(fiber.context)(report))
	},
}

const send = (error: unknown, site: { method: string; url: string }, timestamp: bigint) => {
	const eventId = SecureRandom.uuidV4Unsafe().replaceAll('-', '')
	const event = {
		event_id: eventId,
		timestamp: Number(timestamp / 1_000_000n) / 1000,
		platform: 'javascript',
		level: 'error',
		environment: 'production',
		request: site,
		// The error and what caused it, such as the D1 error under a `SqlError`, oldest first.
		exception: { values: causes(error).map(exceptionValue).reverse() },
	}
	const envelope = [{ event_id: eventId }, { type: 'event' }, event]
		.map((part) => JSON.stringify(part))
		.join('\n')
		.replace(SECRETS, '[redacted]')
	return HttpClient.execute(
		HttpClientRequest.post(ENVELOPE_URL).pipe(HttpClientRequest.bodyText(envelope)),
	).pipe(Effect.scoped, Effect.ignore, Effect.provide(FetchHttpClient.layer))
}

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
