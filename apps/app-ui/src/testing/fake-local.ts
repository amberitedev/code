import type { LocalEvent } from '@amberite/contracts/app'
import { makeClient } from '@amberite/client-runtime/contract'
import type { Events, PayloadOf } from '@amberite/client-runtime/events'
import { Local } from '@amberite/client-runtime/local'
import { recorder, type Sent } from '@amberite/client-runtime/testing'
import { Effect, Layer, Queue, Stream } from 'effect'

const BASE = 'http://local'

/**
 * A `Local` for tests: `answer` replies to each call by its path (`GET /instances/a`), and `send`
 * raises an App event, which only a stream listening at that moment hears.
 */
export function fakeLocal(answer: (route: string, request: Sent) => unknown) {
	const listeners = new Set<(event: LocalEvent) => void>()
	const all = Stream.callback<LocalEvent>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const listener = (event: LocalEvent) => void Queue.offerUnsafe(queue, event)
				listeners.add(listener)
				return listener
			}),
			(listener) => Effect.sync(() => listeners.delete(listener)),
		),
	)
	const events: Events<LocalEvent> = {
		all,
		on: <Type extends LocalEvent['type']>(type: Type) =>
			all.pipe(
				Stream.filter((event) => event.type === type),
				Stream.map(
					(event) =>
						('payload' in event ? event.payload : undefined) as PayloadOf<LocalEvent, Type>,
				),
			),
		status: Stream.make(true),
		ready: () => Effect.void,
		subscribe: () => Effect.void,
	}
	const calls = recorder((request) => {
		const route = `${request.method} ${new URL(request.url).pathname}`
		const body = answer(route, request)
		return body === undefined
			? new Response(null, { status: 204 })
			: Response.json(body, { status: body instanceof FakeError ? body.status : 200 })
	})
	const layer = Layer.succeed(
		Local,
		Local.of({
			...makeClient({
				base: Effect.succeed(BASE),
				headers: () => Effect.succeed({}),
				fetch: calls.fetch,
			}),
			base: BASE,
			events,
			fileUrl: (path) => `file:${path}`,
			thumbnailUrl: (path, size) => `thumb:${path}@${size}`,
		}),
	)
	/** The calls made, as `METHOD /path?query`. */
	const sent = () =>
		calls.sent.map(({ method, url }) => `${method} ${new URL(url).pathname}${new URL(url).search}`)
	const send = (event: LocalEvent) =>
		Effect.sync(() => listeners.forEach((listener) => listener(event)))
	return { layer, sent, send }
}

/** An error answer: `{ error, description }` with `status`. */
export class FakeError {
	readonly status: number
	readonly error: string
	readonly description: string
	constructor(status: number, error: string, description: string) {
		this.status = status
		this.error = error
		this.description = description
	}
	toJSON() {
		return { error: this.error, description: this.description }
	}
}
