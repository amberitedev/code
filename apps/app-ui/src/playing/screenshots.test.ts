import type { Screenshot } from '@amberite/contracts/desktop'
import * as DateTime from 'effect/DateTime'
import { describe, expect, it } from 'vitest'

import { screenshotSections } from './screenshots.ts'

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
	instanceId: null,
	search: '',
	sortBy: 'newest',
	groupBy: 'none',
	groups: [],
	now,
} as const

describe('screenshotSections', () => {
	it("groups by date in now's zone, newest first", () => {
		const sections = screenshotSections(all, { ...options, groupBy: 'date' })
		expect(sections.map((section) => section.key)).toEqual([
			'today',
			'yesterday',
			`month:${DateTime.toEpochMillis(tokyo({ year: 2026, month: 10, day: 1 }))}`,
		])
	})

	it("shows one instance's screenshots, searched by file name", () => {
		const sections = screenshotSections(all, { ...options, instanceId: 'survival', search: 'C.' })
		expect(sections.flatMap((section) => section.screenshots.map((s) => s.fileName))).toEqual([
			'c.png',
		])
	})

	it('puts custom groups in their order, the ungrouped last, hiding empty ones when searched', () => {
		const groups = [
			{ id: 'trip', name: 'Trip' },
			{ id: 'base', name: 'Base' },
		]
		const grouped = all.map((shot) =>
			shot.fileName === 'b.png' ? { ...shot, groupId: 'base' } : shot,
		)
		const keys = (search: string) =>
			screenshotSections(grouped, { ...options, groupBy: 'group', groups, search }).map(
				(section) => [section.key, section.screenshots.length],
			)
		expect(keys('')).toEqual([
			['group:trip', 0],
			['group:base', 1],
			['group:none', 3],
		])
		expect(keys('b.')).toEqual([['group:base', 1]])
	})

	it('leaves out the ungrouped section when every screenshot is in a group', () => {
		const sections = screenshotSections(
			all.map((shot) => ({ ...shot, groupId: 'trip' })),
			{ ...options, groupBy: 'group', groups: [{ id: 'trip', name: 'Trip' }] },
		)
		expect(sections.map((section) => section.key)).toEqual(['group:trip'])
	})
})
