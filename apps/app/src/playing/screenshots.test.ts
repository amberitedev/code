import type { Screenshot } from '@amberite/contracts/desktop'
import * as DateTime from 'effect/DateTime'
import { describe, expect, it } from 'vitest'

import { nextGroupNumber, type ScreenshotSort, screenshotSections } from './screenshots.ts'

const tokyo = (parts: Partial<DateTime.DateTime.Parts>) =>
	DateTime.makeZonedUnsafe(parts, { timeZone: 'Asia/Tokyo', adjustForTimeZone: true })

const now = tokyo({ year: 2026, month: 12, day: 18, hour: 12 })

const screenshot = (fileName: string, instanceName: string, taken: DateTime.Zoned): Screenshot => ({
	id: fileName,
	instanceId: instanceName.toLowerCase(),
	instanceName,
	fileName,
	createdAt: DateTime.toUtc(taken),
	modifiedAt: DateTime.toEpochMillis(taken),
	groupId: null,
	path: `C:/${instanceName}/screenshots/${fileName}`,
})

const all = [
	screenshot('a.png', 'Survival', tokyo({ year: 2026, month: 12, day: 18, hour: 9 })),
	// 01:00 on the 18th in Tokyo is still the 17th in UTC: the zone decides the day.
	screenshot('d.png', 'Creative', tokyo({ year: 2026, month: 12, day: 18, hour: 1 })),
	screenshot('b.png', 'Creative', tokyo({ year: 2026, month: 12, day: 17, hour: 23, minute: 30 })),
	screenshot('c.png', 'Survival', tokyo({ year: 2026, month: 10, day: 3 })),
]

const options = {
	search: '',
	sort: { field: 'date', direction: 'desc' },
	groupBy: 'none',
	groups: [],
	renaming: null,
	now,
} as const

const october = `month:${DateTime.toEpochMillis(tokyo({ year: 2026, month: 10, day: 1 }))}`

describe('screenshotSections', () => {
	it("groups by date in now's zone, following the direction only when sorted by date", () => {
		const keys = (sort: ScreenshotSort) =>
			screenshotSections(all, { ...options, groupBy: 'date', sort }).map(({ key }) => key)
		expect(keys({ field: 'date', direction: 'desc' })).toEqual(['today', 'yesterday', october])
		expect(keys({ field: 'date', direction: 'asc' })).toEqual([october, 'yesterday', 'today'])
		expect(keys({ field: 'name', direction: 'asc' })).toEqual(['today', 'yesterday', october])
	})

	it('starts this week on Sunday, and leaves older days to the month', () => {
		// The 18th is a Friday.
		const sections = screenshotSections(
			[
				screenshot('sunday.png', 'Survival', tokyo({ year: 2026, month: 12, day: 13 })),
				screenshot('saturday.png', 'Survival', tokyo({ year: 2026, month: 12, day: 12 })),
			],
			{ ...options, groupBy: 'date' },
		)
		const from = (day: number) => DateTime.toEpochMillis(tokyo({ year: 2026, month: 12, day }))
		expect(sections.map(({ key }) => key)).toEqual([`week:${from(13)}`, `month:${from(1)}`])
	})

	it('puts custom groups in their order, the ungrouped last, hiding empty ones when searched', () => {
		const groups = [
			{ id: 'trip', name: 'Trip' },
			{ id: 'base', name: 'Base' },
		]
		const grouped = all.map((shot) =>
			shot.fileName === 'b.png' ? { ...shot, groupId: 'base' } : shot,
		)
		const keys = (search: string, renaming: string | null = null) =>
			screenshotSections(grouped, {
				...options,
				groupBy: 'custom',
				groups,
				search,
				renaming,
			}).map((section) => [section.key, section.screenshots.length])
		expect(keys('')).toEqual([
			['group:trip', 0],
			['group:base', 1],
			['group:none', 3],
		])
		expect(keys('b.')).toEqual([['group:base', 1]])
		expect(keys('b.', 'trip')).toEqual([
			['group:trip', 0],
			['group:base', 1],
		])
	})
})

it('numbers a new group past the names already taken', () => {
	const groups = [
		{ id: 'a', name: 'group 3' },
		{ id: 'b', name: 'Trip' },
	]
	expect(nextGroupNumber(groups, (number) => `Group ${number}`)).toBe(4)
})
