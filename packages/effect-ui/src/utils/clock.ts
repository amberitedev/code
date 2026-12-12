import { DateTime, Option } from 'effect'

/** The time now in epoch milliseconds, for plain code that does not run in an Effect. */
export const nowMillis = () => DateTime.toEpochMillis(DateTime.nowUnsafe())

/** Epoch milliseconds of a date-like value, or NaN when it is not a date. */
export const epochMillis = (value: Date | number | string) =>
	Option.match(DateTime.make(value), {
		onNone: () => Number.NaN,
		onSome: DateTime.toEpochMillis,
	})

/** The ISO 8601 string of a time. */
export const isoString = (value: Date | number) => DateTime.formatIso(DateTime.makeUnsafe(value))
