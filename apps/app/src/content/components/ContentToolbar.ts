import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { SplitButton } from '@amberite/ui/components/base/buttons/SplitButton'
import { DropdownFilterBar } from '@amberite/ui/components/base/DropdownFilterBar'
import { GroupMenu } from '@amberite/ui/components/base/GroupMenu'
import { ListToolbar } from '@amberite/ui/components/base/ListToolbar'
import { SortMenu } from '@amberite/ui/components/base/SortMenu'
import { TypeTabs } from '@amberite/ui/components/base/TypeTabs'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import type { VIntl } from '@amberite/ui/composables/i18n'
import {
	commonMessages,
	formatContentTypeSentence,
	groupingMessages,
} from '@amberite/ui/utils/common-messages'
import { formatCategory } from '@amberite/ui/utils/tag-messages'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import HistoryIcon from '@modrinth/assets/icons/history.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import SquarePlusIcon from '@modrinth/assets/icons/square-plus.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import type { Html } from 'effect/ui/html'

import type { layOut } from '../content-view.ts'
import {
	type ContentSortField,
	type FilterKey,
	type filterOptions,
	QUICK_FILTERS,
} from '../content.ts'
import { ContentMessage } from '../message.ts'
import {
	enabledForLabels,
	environmentLabels,
	filterLabels,
	groupByLabels,
	messages,
	sortLabels,
	stateLabels,
} from '../messages.ts'
import type { UpdateItem } from './UpdateAllModal.ts'

const labelled = <K extends string>(labels: Record<K, unknown>, value: string): value is K =>
	Object.hasOwn(labels, value)

const optionLabel = ({ formatMessage }: VIntl, key: FilterKey, value: string) => {
	if (key === 'category') return formatCategory(formatMessage, value)
	if (key === 'environment' && labelled(environmentLabels, value))
		return formatMessage(environmentLabels[value])
	if (key === 'enabled_for' && labelled(enabledForLabels, value))
		return formatMessage(enabledForLabels[value])
	if (key === 'state' && labelled(stateLabels, value)) return formatMessage(stateLabels[value])
	return formatMessage(filterLabels[key])
}

/** Filters with one option, picked straight from the menu. */
const DIRECT: ReadonlyArray<FilterKey> = ['updates', 'open_source', 'external', 'shared_content']

/** The filters a list offers, as its toolbar shows them. */
export const filterCategories = (intl: VIntl, offered: ReturnType<typeof filterOptions>) =>
	offered.map(({ key, values }) => {
		const options = values.map((value) => ({ value, label: optionLabel(intl, key, value) }))
		return {
			key,
			label: intl.formatMessage(filterLabels[key]),
			direct: DIRECT.includes(key),
			searchable: key === 'category',
			options:
				key === 'environment' || key === 'enabled_for'
					? options
					: options.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })),
		}
	})

/** The fields a list can sort by, as its sort menu shows them. */
export const sortChoices = (intl: VIntl, fields: ReadonlyArray<ContentSortField>) =>
	fields.map((field) => ({
		value: field,
		label: intl.formatMessage(sortLabels[field]),
		kind: field === 'updated' || field === 'added' ? ('date' as const) : ('alphabetical' as const),
	}))

/** The rows above the list: its tabs and filters, then search, order and what adds or updates content. */
export const ContentToolbar = (
	h: Html.H<ContentMessage>,
	{
		intl,
		list,
		browseHref,
		locked,
		refused,
		cannotAdd,
		addMenuOpen,
		updates,
		refreshing,
		creatingGroup,
	}: {
		readonly intl: VIntl
		readonly list: ReturnType<typeof layOut>
		readonly browseHref: string
		/** Nothing can be changed now, and why when there is something to say. */
		readonly locked: boolean
		readonly refused: string | undefined
		/** Why nothing can be added even when the rest can change. */
		readonly cannotAdd: string | undefined
		readonly addMenuOpen: boolean
		/** Every update there is, whichever tab it is on. */
		readonly updates: ReadonlyArray<UpdateItem>
		readonly refreshing: boolean
		readonly creatingGroup: boolean
	},
) => {
	const t = intl.formatMessage
	const newGroup = t(groupingMessages.newGroup)
	const refresh = t(refreshing ? messages.refreshing : commonMessages.refreshButton)
	const add = {
		type: 'colored',
		color: 'brand',
		size: 'lg',
		disabled: locked || cannotAdd !== undefined,
	} as const
	return h.div.class('flex flex-col gap-4').children(
		h.div.class('flex min-h-[42px] flex-wrap items-center gap-x-4 gap-y-2').children(
			list.types.length > 1 &&
				TypeTabs(h, {
					key: 'types',
					intl,
					types: list.types,
					value: list.type,
					onSelect: (type) => ContentMessage.SelectedType({ type }),
				}),
			DropdownFilterBar(h, {
				key: 'filters',
				props: {
					label: t(commonMessages.filtersLabel),
					value: list.filters,
					categories: filterCategories(intl, list.filterOptions),
					quickFilters: QUICK_FILTERS.map(({ key, value }) => ({
						key,
						value,
						label: t(key === 'updates' ? messages.updates : stateLabels.disabled),
						icon: key === 'updates' ? DownloadIcon : HistoryIcon,
					})),
					compact: true,
					showIcon: false,
					showClear: false,
					addLabel: t(commonMessages.addFilterButton),
				},
				onEmit: {
					Changed: ({ key, values }) => ContentMessage.ChangedFilter({ key, values }),
					ClearedAll: () => undefined,
					Toggled: () => undefined,
					Hovered: () => undefined,
				},
			}),
		),
		ListToolbar(h, {
			key: 'toolbar',
			intl,
			search: {
				value: list.search,
				onInput: (search) => ContentMessage.UpdatedSearch({ search }),
				placeholder: t(messages.searchPlaceholder, {
					count: list.items.length,
					contentType: formatContentTypeSentence(t, list.type, list.items.length),
				}),
			},
			controls: [
				SortMenu(h, {
					key: 'sort',
					intl,
					fields: sortChoices(intl, list.sortFields),
					value: list.sort,
					onSort: (sort) => ContentMessage.PickedSort({ sort }),
				}),
				list.groupable &&
					GroupMenu(h, {
						key: 'group-by',
						intl,
						options: list.groupOptions.map((value) => ({ value, label: t(groupByLabels[value]) })),
						value: list.groupBy,
						onSelect: (groupBy) => ContentMessage.PickedGroupBy({ groupBy }),
					}),
			],
			actions: [
				list.groupable &&
					Tooltip(h, {
						key: 'new-group',
						text: newGroup,
						trigger: IconButton(h, {
							label: newGroup,
							size: 'lg',
							disabled: creatingGroup || list.items.length === 0,
						})
							.on('click', ContentMessage.ClickedNewGroup())
							.children(SquarePlusIcon(h)),
					}),
				Tooltip(h, {
					key: 'refresh',
					text: refused ?? refresh,
					trigger: IconButton(h, {
						label: refresh,
						size: 'lg',
						disabled: refreshing || locked,
					})
						.on('click', ContentMessage.ClickedRefresh())
						.children(RefreshCwIcon(h)),
				}),
				updates.length > 0 &&
					Tooltip(h, {
						key: 'update-all',
						text: refused,
						trigger: Button(h, {
							size: 'lg',
							disabled: locked,
						})
							.on('click', ContentMessage.ClickedUpdateAll({ items: updates }))
							.children(DownloadIcon(h).attr('aria-hidden', 'true'), t(messages.updateAll)),
					}),
				// Around both halves, which are joined only while they are side by side.
				HoverTip(h, {
					key: 'add',
					text: refused ?? cannotAdd,
					labelled: false,
					trigger: SplitButton(h, {
						key: 'add',
						...add,
						primary: ButtonLink(h, { ...add, href: browseHref }).children(
							PlusIcon(h).attr('aria-hidden', 'true'),
							t(messages.addContent),
						),
						menuLabel: t(messages.moreAddOptions),
						open: addMenuOpen,
						onOpenChange: (open) => ContentMessage.ToggledAddMenu({ open }),
						options: [
							{
								id: 'upload',
								label: t(messages.uploadFiles),
								icon: UploadIcon,
								onPick: ContentMessage.ClickedUpload({ type: list.type }),
							},
						],
					}),
				}),
			],
		}),
	)
}
