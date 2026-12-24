import type { ActionEntry } from '@amberite/contracts/core'
import { TimeFrame } from '@amberite/ui/components/base/TimeFramePicker'
import * as DateTime from 'effect/DateTime'

const DAYS = {
	today: 1,
	last_7_days: 7,
	last_14_days: 14,
	last_30_days: 30,
	last_90_days: 90,
	last_180_days: 180,
}

/** When a timeframe picked at `now` starts and ends. Null leaves that side open. */
export const timeFrameBounds = (
	value: TimeFrame,
	now: DateTime.Zoned,
): { readonly from: DateTime.Utc | null; readonly to: DateTime.Utc | null } => {
	const startOfDay = (daysAgo: number) =>
		DateTime.toUtc(DateTime.startOf(DateTime.subtract(now, { days: daysAgo }), 'day'))
	// A picked day is midnight UTC and stands for the same day here.
	const here = (day: DateTime.Utc) =>
		DateTime.makeZonedUnsafe(DateTime.toPartsUtc(day), {
			timeZone: now.zone,
			adjustForTimeZone: true,
		})
	return TimeFrame.match(value, {
		Preset: ({ preset }) => {
			switch (preset) {
				case 'all_time':
					return { from: null, to: null }
				case 'year_to_date':
					return { from: DateTime.toUtc(DateTime.startOf(now, 'year')), to: null }
				case 'yesterday':
					return {
						from: startOfDay(1),
						to: DateTime.toUtc(DateTime.endOf(DateTime.subtract(now, { days: 1 }), 'day')),
					}
				default:
					return { from: startOfDay(DAYS[preset] - 1), to: null }
			}
		},
		Last: ({ amount, unit }) => ({
			from: DateTime.toUtc(DateTime.subtract(now, { [unit]: amount })),
			to: null,
		}),
		Range: ({ start, end }) => ({
			from: DateTime.toUtc(here(start)),
			to: DateTime.toUtc(DateTime.endOf(here(end), 'day')),
		}),
	})
}

/** The loaded entries by time, so a new order shows before the Core answers in it. */
export const inOrder = (
	entries: ReadonlyArray<ActionEntry>,
	order: 'asc' | 'desc',
): ReadonlyArray<ActionEntry> => {
	const sign = order === 'asc' ? 1 : -1
	return entries.toSorted(
		(a, b) => sign * (DateTime.toEpochMillis(a.at) - DateTime.toEpochMillis(b.at) || a.id - b.id),
	)
}
