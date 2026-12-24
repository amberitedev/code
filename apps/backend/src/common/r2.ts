import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'

import type { Attachment } from './attachments'

const encoder = new TextEncoder()

/**
 * Runs a write that is safe to repeat. R2 now and then refuses one and asks to try again (10001,
 * 10043), and a push makes dozens, so without this a big one would often fail.
 */
export const writeR2 = <A>(write: () => Promise<A>) =>
	Effect.promise(write).pipe(
		Effect.sandbox,
		Effect.retry({ times: 3, schedule: Schedule.exponential('100 millis') }),
		Effect.catch(Effect.failCause),
	)

/**
 * `head`, a newline and `body` as one stream, with the promise that all of it was sent. The
 * runtime moves the body itself, so it costs next to no CPU however big it is.
 */
export function followedBy(head: string, { body, size }: Attachment) {
	const start = encoder.encode(`${head}\n`)
	const { readable, writable } = new FixedLengthStream(start.length + size)
	const send = async () => {
		const writer = writable.getWriter()
		await writer.write(start)
		writer.releaseLock()
		await body.pipeTo(writable)
	}
	return { readable, sent: send() }
}
