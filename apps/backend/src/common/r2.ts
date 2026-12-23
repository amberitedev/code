import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'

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
 * `before`, an R2 object and `after` as one stream, with the promise that all of it was sent. The
 * runtime moves the object's bytes itself, so they cost next to no CPU however many there are.
 */
export function around(before: string, object: R2ObjectBody, after: string) {
	const [head, tail] = [encoder.encode(before), encoder.encode(after)]
	const { readable, writable } = new FixedLengthStream(head.length + object.size + tail.length)
	const write = async (bytes: Uint8Array) => {
		const writer = writable.getWriter()
		await writer.write(bytes)
		writer.releaseLock()
	}
	const send = async () => {
		if (head.length) await write(head)
		await object.body.pipeTo(writable, { preventClose: true })
		await write(tail)
		await writable.close()
	}
	return { readable, sent: send() }
}
