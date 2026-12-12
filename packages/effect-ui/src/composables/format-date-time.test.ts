import { DateTime } from 'effect'
import { expect, test } from 'vite-plus/test'

import { formatDateTime, useFormatDateTime } from './format-date-time.ts'

test('formats Date, timestamp, and ISO string consistently with Intl.DateTimeFormat', () => {
	const options: Intl.DateTimeFormatOptions = {
		year: 'numeric',
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC',
	}
	const expected = new Intl.DateTimeFormat('en-US', options).format(
		DateTime.toDate(DateTime.makeUnsafe('2026-06-15T12:00:00Z')),
	)
	const format = useFormatDateTime({ locale: 'en-US' }, options)

	expect(format('2026-06-15T12:00:00Z')).toBe(expected)
	expect(format(Date.UTC(2026, 5, 15, 12, 0, 0))).toBe(expected)
	expect(
		formatDateTime('en-US', DateTime.toDate(DateTime.makeUnsafe('2026-06-15T12:00:00Z')), options),
	).toBe(expected)
})
