import type { Screenshot, ScreenshotGroup } from '@amberite/contracts/desktop'
import type { SortMode } from '@amberite/ui/components/base/SortMenu'
import * as DateTime from 'effect/DateTime'
import * as Schema from 'effect/Schema'

export const ScreenshotSort = Schema.Struct({
	field: Schema.Literals(['date', 'name']),
	direction: Schema.Literals(['asc', 'desc']),
})
export type ScreenshotSort = SortMode<'date' | 'name'>

export const ScreenshotGroupBy = Schema.Literals(['none', 'custom', 'instance', 'date'])
export type ScreenshotGroupBy = typeof ScreenshotGroupBy.Type

/** How a screenshots page is laid out, kept for the next visit. */
export const ScreenshotsView = Schema.Struct({
	sort: ScreenshotSort,
	groupBy: ScreenshotGroupBy,
	/** The keys of the folded sections. */
	collapsed: Schema.Array(Schema.String),
})
export type ScreenshotsView = typeof ScreenshotsView.Type

export const defaultScreenshotsView: ScreenshotsView = {
	sort: { field: 'date', direction: 'desc' },
	groupBy: 'date',
	collapsed: [],
}

/** The longest name a group can have, which the App's Rust side enforces. */
export const MAX_GROUP_NAME_LENGTH = 256

/** What a section is titled by; the page words it. */
export type SectionTitle =
	| { readonly _tag: 'All' }
	/** A custom group, or the screenshots in none when `group` is null. */
	| { readonly _tag: 'Group'; readonly group: ScreenshotGroup | null }
	| { readonly _tag: 'Instance'; readonly instanceId: string; readonly name: string }
	| { readonly _tag: 'Recent'; readonly when: 'today' | 'yesterday' }
	| {
			readonly _tag: 'Recent'
			readonly when: 'thisWeek' | 'thisMonth'
			readonly firstDay: DateTime.Zoned
	  }
	| { readonly _tag: 'Month'; readonly firstDay: DateTime.Zoned }

export interface ScreenshotSection<S extends Screenshot = Screenshot> {
	readonly key: string
	readonly title: SectionTitle
	readonly screenshots: ReadonlyArray<S>
}

const takenAt = (screenshot: Screenshot) => DateTime.toEpochMillis(screenshot.createdAt)

const newest = (screenshots: ReadonlyArray<Screenshot>) =>
	screenshots.reduce((latest, screenshot) => Math.max(latest, takenAt(screenshot)), -Infinity)

/** The date section a screenshot taken at `taken` falls in, seen at `now`, in `now`'s zone. */
const dateTitle = (taken: DateTime.Utc, now: DateTime.Zoned): SectionTitle => {
	const local = DateTime.setZone(taken, now.zone)
	const isSame = (unit: 'day' | 'week' | 'month', day = now) =>
		DateTime.Equivalence(DateTime.startOf(local, unit), DateTime.startOf(day, unit))
	if (isSame('day')) return { _tag: 'Recent', when: 'today' }
	if (isSame('day', DateTime.subtract(now, { days: 1 })))
		return { _tag: 'Recent', when: 'yesterday' }
	if (isSame('week'))
		return { _tag: 'Recent', when: 'thisWeek', firstDay: DateTime.startOf(local, 'week') }
	const firstDay = DateTime.startOf(local, 'month')
	return isSame('month')
		? { _tag: 'Recent', when: 'thisMonth', firstDay }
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
			if (!('firstDay' in title)) return title.when
			// Folded sections are remembered by key, and next week is another "This week".
			return `${title.when === 'thisWeek' ? 'week' : 'month'}:${DateTime.toEpochMillis(title.firstDay)}`
		case 'Month':
			return `month:${DateTime.toEpochMillis(title.firstDay)}`
	}
}

/** The screenshots whose file or instance name holds `search`. */
export const searchScreenshots = <S extends Screenshot>(
	screenshots: ReadonlyArray<S>,
	search: string,
) => {
	const query = search.trim().toLowerCase()
	return screenshots.filter(
		({ fileName, instanceName }) =>
			fileName.toLowerCase().includes(query) || instanceName.toLowerCase().includes(query),
	)
}

/**
 * The screenshots whose file or instance name holds `search`, sorted, then in sections. Instances
 * go by name. Dates go newest first, or oldest first when the screenshots do. Custom groups keep
 * `groups`' order with the ungrouped last, and show even when empty unless searched, when only
 * `renaming`'s does.
 */
export const screenshotSections = <S extends Screenshot>(
	screenshots: ReadonlyArray<S>,
	options: Pick<ScreenshotsView, 'sort' | 'groupBy'> & {
		readonly search: string
		readonly groups: ReadonlyArray<ScreenshotGroup>
		/** The group whose name is being typed over. */
		readonly renaming: string | null
		/** Now, in the zone the date sections are drawn in. */
		readonly now: DateTime.Zoned
	},
): ReadonlyArray<ScreenshotSection<S>> => {
	const { sort, groupBy, groups } = options
	const sign = sort.direction === 'asc' ? 1 : -1
	const shown = searchScreenshots(screenshots, options.search).toSorted(
		(a, b) =>
			sign *
			(sort.field === 'name' ? a.fileName.localeCompare(b.fileName) : takenAt(a) - takenAt(b)),
	)
	if (groupBy === 'custom') {
		const known = new Set(groups.map((group) => group.id))
		const byGroup = Map.groupBy(shown, ({ groupId }) =>
			groupId !== null && known.has(groupId) ? groupId : null,
		)
		return [...groups, null]
			.map((group) => {
				const title = { _tag: 'Group', group } as const
				return { key: titleKey(title), title, screenshots: byGroup.get(group?.id ?? null) ?? [] }
			})
			.filter(
				({ title, screenshots }) =>
					options.search.trim() === '' ||
					screenshots.length > 0 ||
					(title.group !== null && title.group.id === options.renaming),
			)
	}
	const titleOf = (screenshot: Screenshot): SectionTitle => {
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
		const title = titleOf(screenshot)
		const key = titleKey(title)
		const section = sections.get(key)
		if (section === undefined) sections.set(key, { title, screenshots: [screenshot] })
		else section.screenshots.push(screenshot)
	}
	const dateSign = sort.field === 'date' ? sign : -1
	return [...sections]
		.map(([key, section]) => ({ key, ...section }))
		.toSorted((a, b) =>
			a.title._tag === 'Instance' && b.title._tag === 'Instance'
				? a.title.name.localeCompare(b.title.name)
				: dateSign * (newest(a.screenshots) - newest(b.screenshots)),
		)
}

/** The number in a new group's name: one past how many there are, or the next no group has. */
export const nextGroupNumber = (
	groups: ReadonlyArray<ScreenshotGroup>,
	nameOf: (number: number) => string,
) => {
	const taken = new Set(groups.map((group) => group.name.trim().toLowerCase()))
	let number = groups.length + 1
	while (taken.has(nameOf(number).toLowerCase())) number += 1
	return number
}
