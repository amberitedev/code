import type { Screenshot, ScreenshotGroup } from '@amberite/contracts/desktop'
import * as DateTime from 'effect/DateTime'
import * as Schema from 'effect/Schema'

export const ScreenshotSort = Schema.Literals(['newest', 'oldest', 'name'])
export type ScreenshotSort = typeof ScreenshotSort.Type

export const ScreenshotGroupBy = Schema.Literals(['group', 'instance', 'date', 'none'])
export type ScreenshotGroupBy = typeof ScreenshotGroupBy.Type

/** What a section is titled by; the page words it. */
export type SectionTitle =
	| { readonly _tag: 'All' }
	/** A custom group, or the screenshots in none when `group` is null. */
	| { readonly _tag: 'Group'; readonly group: ScreenshotGroup | null }
	| { readonly _tag: 'Instance'; readonly instanceId: string; readonly name: string }
	| { readonly _tag: 'Recent'; readonly when: 'today' | 'yesterday' | 'thisWeek' | 'thisMonth' }
	| { readonly _tag: 'Month'; readonly firstDay: DateTime.Zoned }

export interface ScreenshotSection<S extends Screenshot = Screenshot> {
	readonly key: string
	readonly title: SectionTitle
	readonly screenshots: ReadonlyArray<S>
}

const takenAt = (screenshot: Screenshot) => DateTime.toEpochMillis(screenshot.createdAt)

/** The date section a screenshot taken at `taken` falls in, seen at `now`, in `now`'s zone. */
const dateTitle = (taken: DateTime.Utc, now: DateTime.Zoned): SectionTitle => {
	const local = DateTime.setZone(taken, now.zone)
	const days = Math.round(
		(DateTime.toEpochMillis(DateTime.startOf(now, 'day')) -
			DateTime.toEpochMillis(DateTime.startOf(local, 'day'))) /
			86_400_000,
	)
	if (days <= 0) return { _tag: 'Recent', when: 'today' }
	if (days === 1) return { _tag: 'Recent', when: 'yesterday' }
	if (days < 7) return { _tag: 'Recent', when: 'thisWeek' }
	const firstDay = DateTime.startOf(local, 'month')
	return DateTime.Equivalence(firstDay, DateTime.startOf(now, 'month'))
		? { _tag: 'Recent', when: 'thisMonth' }
		: { _tag: 'Month', firstDay }
}

const titleKey = (title: SectionTitle) => {
	switch (title._tag) {
		case 'All':
			return 'all'
		case 'Group':
			return title.group === null ? 'group:none' : `group:${title.group.id}`
		case 'Instance':
			return `instance:${title.instanceId}`
		case 'Recent':
			return title.when
		case 'Month':
			return `month:${DateTime.toEpochMillis(title.firstDay)}`
	}
}

/**
 * The screenshots the page shows, in sections: those of `instanceId` (or every instance's) whose
 * file or instance name holds `search`, sorted, then grouped. Sections keep the order of their
 * first screenshot, except custom groups: those keep `groups`' order, the ungrouped last, and show
 * even when empty unless searched. An empty ungrouped section never shows.
 */
export const screenshotSections = <S extends Screenshot>(
	screenshots: ReadonlyArray<S>,
	options: {
		readonly instanceId: string | null
		readonly search: string
		readonly sortBy: ScreenshotSort
		readonly groupBy: ScreenshotGroupBy
		readonly groups: ReadonlyArray<ScreenshotGroup>
		/** Now, in the zone the date sections are drawn in. */
		readonly now: DateTime.Zoned
	},
): ReadonlyArray<ScreenshotSection<S>> => {
	const query = options.search.trim().toLowerCase()
	const shown = screenshots
		.filter(
			(screenshot) => options.instanceId === null || screenshot.instanceId === options.instanceId,
		)
		.filter(
			(screenshot) =>
				query === '' ||
				screenshot.fileName.toLowerCase().includes(query) ||
				screenshot.instanceName.toLowerCase().includes(query),
		)
		.toSorted((a, b) => {
			switch (options.sortBy) {
				case 'newest':
					return takenAt(b) - takenAt(a)
				case 'oldest':
					return takenAt(a) - takenAt(b)
				case 'name':
					return a.fileName.localeCompare(b.fileName)
			}
		})
	const groupBy = options.groupBy
	if (groupBy === 'group') {
		const known = new Set(options.groups.map((group) => group.id))
		const groupOf = (screenshot: Screenshot) =>
			screenshot.groupId !== null && known.has(screenshot.groupId) ? screenshot.groupId : null
		return [...options.groups, null]
			.map((group) => {
				const sectionTitle = { _tag: 'Group', group } as const
				return {
					key: titleKey(sectionTitle),
					title: sectionTitle,
					screenshots: shown.filter((screenshot) => groupOf(screenshot) === (group?.id ?? null)),
				}
			})
			.filter(
				(section) =>
					section.screenshots.length > 0 || (query === '' && section.title.group !== null),
			)
	}
	const title = (screenshot: Screenshot): SectionTitle => {
		switch (groupBy) {
			case 'instance':
				return {
					_tag: 'Instance',
					instanceId: screenshot.instanceId,
					name: screenshot.instanceName,
				}
			case 'date':
				return dateTitle(screenshot.createdAt, options.now)
			case 'none':
				return { _tag: 'All' }
		}
	}
	const sections = new Map<string, { title: SectionTitle; screenshots: Array<S> }>()
	for (const screenshot of shown) {
		const sectionTitle = title(screenshot)
		const key = titleKey(sectionTitle)
		const section = sections.get(key)
		if (section === undefined) sections.set(key, { title: sectionTitle, screenshots: [screenshot] })
		else section.screenshots.push(screenshot)
	}
	return [...sections].map(([key, section]) => ({ key, ...section }))
}
