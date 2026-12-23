import type { ListedInstance } from '@amberite/client-runtime/instanceList'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { GroupMenu } from '@amberite/ui/components/base/GroupMenu'
import { ListToolbar } from '@amberite/ui/components/base/ListToolbar'
import { SortMenu } from '@amberite/ui/components/base/SortMenu'
import { ToolbarTabs } from '@amberite/ui/components/base/ToolbarTabs'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages, groupingMessages } from '@amberite/ui/utils/common-messages'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SquarePlusIcon from '@modrinth/assets/icons/square-plus.svg?view'
import * as Schema from 'effect/Schema'
import type { Html } from 'effect/ui/html'

import {
	filterValues,
	LibraryFilter,
	type LibraryFilters,
	type LibraryGroupBy,
	type LibrarySort,
	type LibraryTab,
	type LibraryView,
	sortKinds,
	tabFilters,
	tabGroupBys,
	tabSorts,
} from '../library.ts'
import { LibraryMessage } from '../libraryMessage.ts'
import { messages } from '../libraryText.ts'

const sortLabels = {
	name: messages.name,
	lastPlayed: messages.lastPlayed,
	hoursPlayed: messages.hoursPlayed,
	created: messages.created,
	modified: messages.modified,
	loader: messages.loader,
	gameVersion: messages.gameVersion,
} satisfies Record<LibrarySort, unknown>

const groupByLabels = {
	none: groupingMessages.noGrouping,
	group: groupingMessages.group,
	instanceType: messages.instanceType,
	loader: messages.loader,
	gameVersion: messages.gameVersion,
} satisfies Record<LibraryGroupBy, unknown>

const isLibraryFilter = Schema.is(LibraryFilter)

const numeric = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

/** The filters a tab offers, from the values its entries have. */
const filterCategories = (
	intl: VIntl,
	tab: LibraryTab,
	entries: ReadonlyArray<ListedInstance>,
	filters: LibraryFilters,
) => {
	const t = intl.formatMessage
	const values = (filter: LibraryFilter) => filterValues(entries, filter)
	const types = new Set([...values('instanceType'), ...filters.instanceType])
	const typeOptions = (['modpack', 'server', 'custom'] as const)
		.filter((type) => types.has(type))
		.map((type) => ({ value: type, label: t(messages[type]) }))
	// A server with nothing installed has no game version or loader.
	const gameVersions = values('gameVersion').filter((version) => version !== '')
	const sharing = values('sharing')
	return [
		...(tab === 'installed' && (types.size > 1 || filters.instanceType.length > 0)
			? [{ key: 'instanceType', label: t(messages.instanceType), options: typeOptions }]
			: []),
		{
			key: 'gameVersion',
			label: t(messages.gameVersion),
			searchable: gameVersions.length > 5,
			options: gameVersions
				.toSorted((a, b) => numeric(b, a))
				.map((version) => ({ value: version, label: version })),
		},
		{
			key: 'loader',
			label: t(messages.loader),
			options: values('loader')
				.filter((loader) => loader !== '')
				.map((loader) => ({ value: loader, label: formatLoaderLabel(loader) }))
				.toSorted((a, b) => a.label.localeCompare(b.label)),
		},
		...(sharing.length > 1 || filters.sharing.length > 0
			? [
					{
						key: 'sharing',
						label: t(messages.sharing),
						options: [
							{ value: 'shared', label: t(messages.shared) },
							{ value: 'notShared', label: t(messages.notShared) },
						],
					},
				]
			: []),
		...(sharing.includes('shared') || filters.owner.length > 0
			? [
					{
						key: 'owner',
						label: t(messages.owner),
						options: [
							{ value: 'me', label: t(messages.ownerMe) },
							{ value: 'others', label: t(messages.ownerOthers) },
						],
					},
				]
			: []),
	]
}

/** The colored "New instance" button. */
export const newInstanceButton = (h: Html.H<LibraryMessage>, intl: VIntl) =>
	Button(h, { type: 'colored', color: 'brand', size: 'lg' })
		.on('click', LibraryMessage.ClickedNewInstance())
		.children(PlusIcon(h).attr('aria-hidden', 'true'), intl.formatMessage(messages.newInstance))

/** The library's tabs and buttons, over the search, order and filters of the tab. */
export const LibraryToolbar = (
	h: Html.H<LibraryMessage>,
	{
		intl,
		view,
		entries,
		emptyInstalled,
		picked,
	}: {
		readonly intl: VIntl
		readonly view: LibraryView
		/** The tab's entries, before the search and the filters. */
		readonly entries: ReadonlyArray<ListedInstance>
		/** The Installed tab says it is empty, with a "New instance" button of its own. */
		readonly emptyInstalled: boolean
		/** The ids of the picked instances, which a new group starts with. */
		readonly picked: ReadonlyArray<string>
	},
) => {
	const t = intl.formatMessage
	const { sort, groupBy } = view.displays[view.tab]
	const filters = tabFilters(view.filters, view.tab)
	return h.div.class('flex flex-col gap-4').children(
		h.div.class('flex flex-wrap items-center justify-between gap-2').children(
			ToolbarTabs(h, {
				key: 'tabs',
				label: t(messages.tabsLabel),
				tabs: [
					{ value: 'installed', label: t(commonMessages.installedLabel) },
					{ value: 'cloud', label: t(messages.cloudTab) },
				],
				value: view.tab,
				onSelect: (tab: LibraryTab) => LibraryMessage.PickedTab({ tab }),
			}),
			h.div.class('ml-auto flex gap-2').children(
				view.tab === 'installed' &&
					entries.length > 0 &&
					Button(h, { type: 'outlined', size: 'lg' })
						.on('click', LibraryMessage.ClickedNewGroup({ instanceIds: picked }))
						.children(SquarePlusIcon(h).attr('aria-hidden', 'true'), t(groupingMessages.newGroup)),
				!emptyInstalled && newInstanceButton(h, intl),
			),
		),
		entries.length > 0 &&
			ListToolbar(h, {
				key: 'toolbar',
				intl,
				search: {
					value: view.search,
					onInput: (search) => LibraryMessage.ChangedSearch({ search }),
					label: t(messages.searchLabel),
					placeholder: t(messages.searchPlaceholder, { count: entries.length }),
				},
				controls: [
					SortMenu(h, {
						intl,
						key: 'sort',
						fields: tabSorts[view.tab].map((field) => ({
							value: field,
							label: t(sortLabels[field]),
							kind: sortKinds[field],
						})),
						value: sort,
						onSort: (sort) => LibraryMessage.PickedSort({ sort }),
					}),
					GroupMenu(h, {
						intl,
						key: 'group-by',
						options: tabGroupBys[view.tab].map((value) => ({
							value,
							label: t(groupByLabels[value]),
						})),
						value: groupBy,
						onSelect: (groupBy) => LibraryMessage.PickedGroupBy({ groupBy }),
					}),
				],
				filters: {
					categories: filterCategories(intl, view.tab, entries, filters),
					value: filters,
					onChange: (key, values) =>
						isLibraryFilter(key)
							? LibraryMessage.ChangedFilter({ filter: key, values })
							: LibraryMessage.FinishedAction(),
				},
			}),
	)
}
