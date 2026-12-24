import * as DateTime from 'effect/DateTime'
import { expect, test } from 'vite-plus/test'

import { timeFrameBounds } from './activity.ts'

// Still 9 March in New York, whose clocks went forward the day before.
const now = DateTime.makeZonedUnsafe('2026-03-10T02:30:00Z', { timeZone: 'America/New_York' })

const bounds = (value: Parameters<typeof timeFrameBounds>[0]) => {
	const { from, to } = timeFrameBounds(value, now)
	return [from && DateTime.formatIso(from), to && DateTime.formatIso(to)]
}

const day = (iso: string) => DateTime.makeUnsafe(`${iso}T00:00:00Z`)

test("a timeframe covers whole days of the user's own calendar", () => {
	expect(bounds({ _tag: 'Preset', preset: 'today' })).toEqual(['2026-03-09T04:00:00.000Z', null])
	expect(bounds({ _tag: 'Preset', preset: 'yesterday' })).toEqual([
		'2026-03-08T05:00:00.000Z',
		'2026-03-09T03:59:59.999Z',
	])
	expect(bounds({ _tag: 'Preset', preset: 'last_7_days' })).toEqual([
		'2026-03-03T05:00:00.000Z',
		null,
	])
	expect(bounds({ _tag: 'Range', start: day('2026-03-07'), end: day('2026-03-08') })).toEqual([
		'2026-03-07T05:00:00.000Z',
		'2026-03-09T03:59:59.999Z',
	])
})

test('the last hours count from now', () => {
	expect(bounds({ _tag: 'Last', amount: 3, unit: 'hours' })).toEqual([
		'2026-03-09T23:30:00.000Z',
		null,
	])
})
