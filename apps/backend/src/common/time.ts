import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'

/** The time as the ISO string D1 stores, read from Effect's clock. */
export const nowIso = Effect.map(DateTime.now, DateTime.formatIso)

/** The ISO string `millis` from now. */
export const inIso = (millis: number) =>
	Effect.map(DateTime.now, (now) => DateTime.formatIso(DateTime.add(now, { milliseconds: millis })))

/** The ISO string for a time in epoch milliseconds. */
export const iso = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis))

/** For code that never runs inside an Effect, such as a Durable Object's own methods. */
export const nowMillis = () => DateTime.toEpochMillis(DateTime.nowUnsafe())
