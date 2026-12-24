import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { SplitButton } from '@amberite/ui/components/base/buttons/SplitButton'
import { GroupMenu } from '@amberite/ui/components/base/GroupMenu'
import { ListToolbar } from '@amberite/ui/components/base/ListToolbar'
import { SortMenu } from '@amberite/ui/components/base/SortMenu'
import { TypeTabs } from '@amberite/ui/components/base/TypeTabs'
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
import { type FilterKey, QUICK_FILTERS } from '../content.ts'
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

/** The rows above the list: its tabs and what adds or updates content, then search and filters. */
export const ContentToolbar = (
	h: Html.H<ContentMessage>,
	{
		intl,
		list,
		browseHref,
		lock,
		addMenuOpen,
		updates,
		refreshing,
		creatingGroup,
	}: {
		readonly intl: VIntl
		readonly list: ReturnType<typeof layOut>
		readonly browseHref: string
		/** Why nothing can be changed now. */
		readonly lock: string | undefined
		readonly addMenuOpen: boolean
		/** Every update there is, whichever tab it is on. */
		readonly updates: ReadonlyArray<UpdateItem>
		readonly refreshing: boolean
		readonly creatingGroup: boolean
	},
) => {
	const t = intl.formatMessage
	const locked = lock !== undefined
	const newGroup = t(groupingMessages.newGroup)
	const refresh = t(refreshing ? messages.refreshing : commonMessages.refreshButton)
	const add = { type: 'colored', color: 'brand', size: 'lg', disabled: locked } as const
	return h.div.class('flex flex-col gap-4').children(
		h.div.class('flex min-h-[42px] flex-wrap items-center justify-between gap-2').children(
			list.types.length > 1 &&
				TypeTabs(h, {
					key: 'types',
					intl,
					types: list.types,
					value: list.type,
					onSelect: (type) => ContentMessage.SelectedType({ type }),
				}),
			h.div.class('ml-auto flex items-center gap-2').children(
				updates.length > 0 &&
					Button(h, {
						type: 'quiet',
						color: 'brand',
						size: 'lg',
						interaction: 'filled',
						disabled: locked,
					})
						.key('update-all')
						.attr('title', lock)
						.on('click', ContentMessage.ClickedUpdateAll({ items: updates }))
						.children(DownloadIcon(h).attr('aria-hidden', 'true'), t(messages.updateAll)),
				SplitButton(h, {
					key: 'add',
					...add,
					primary: ButtonLink(h, { ...add, href: browseHref })
						.attr('title', lock)
						.children(PlusIcon(h).attr('aria-hidden', 'true'), t(messages.addContent)),
					menuLabel: t(messages.moreAddOptions),
					open: addMenuOpen,
					onOpenChange: (open) => ContentMessage.ToggledAddMenu({ open }),
					options: [
						{
							id: 'upload',
							label: t(messages.uploadFiles),
							icon: UploadIcon,
							onPick: ContentMessage.ClickedUpload(),
						},
					],
				}),
			),
		),
		ListToolbar(h, {
			// Remade per tab, so a menu left open or a half-typed filter search doesn't carry over.
			key: `toolbar:${list.type}`,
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
					fields: list.sortFields.map((field) => ({
						value: field,
						label: t(sortLabels[field]),
						kind: field === 'updated' || field === 'added' ? 'date' : 'alphabetical',
					})),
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
							type: 'outlined',
							size: 'lg',
							disabled: creatingGroup || list.items.length === 0,
						})
							.on('click', ContentMessage.ClickedNewGroup())
							.children(SquarePlusIcon(h)),
					}),
				Tooltip(h, {
					key: 'refresh',
					text: refresh,
					trigger: IconButton(h, {
						label: refresh,
						type: 'outlined',
						size: 'lg',
						disabled: refreshing || locked,
					})
						.attr('title', lock)
						.on('click', ContentMessage.ClickedRefresh())
						.children(RefreshCwIcon(h)),
				}),
			],
			filters: {
				value: list.filters,
				onChange: (key, values) => ContentMessage.ChangedFilter({ key, values }),
				categories: list.filterOptions.map(({ key, values }) => {
					const options = values.map((value) => ({ value, label: optionLabel(intl, key, value) }))
					return {
						key,
						label: t(filterLabels[key]),
						direct: DIRECT.includes(key),
						searchable: key === 'category',
						options:
							key === 'environment' || key === 'enabled_for'
								? options
								: options.sort((a, b) =>
										a.label.localeCompare(b.label, undefined, { numeric: true }),
									),
					}
				}),
				quickFilters: QUICK_FILTERS.map(({ key, value }) => ({
					key,
					value,
					label: t(key === 'updates' ? messages.updates : stateLabels.disabled),
					icon: key === 'updates' ? DownloadIcon : HistoryIcon,
				})),
			},
		}),
	)
}
