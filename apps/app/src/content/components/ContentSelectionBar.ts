import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import {
	FloatingActionBar,
	FloatingActionBarButton,
	FloatingActionBarDivider,
} from '@amberite/ui/components/base/FloatingActionBar'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import {
	commonMessages,
	formatContentTypeSentence,
	groupingMessages,
} from '@amberite/ui/utils/common-messages'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import MinusIcon from '@modrinth/assets/icons/minus.svg?view'
import PowerIcon from '@modrinth/assets/icons/power.svg?view'
import PowerOffIcon from '@modrinth/assets/icons/power-off.svg?view'
import SquarePlusIcon from '@modrinth/assets/icons/square-plus.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import * as Schema from 'effect/Schema'
import type { Html } from 'effect/ui/html'
import type { Icon } from '@amberite/ui/icons/Icon'

import { type ContentEntry, ContentType, isOn } from '../content.ts'
import { ContentChange, ContentMessage } from '../message.ts'
import type { UpdateItem } from './UpdateAllModal.ts'

const messages = defineMessages({
	enablingProgress: {
		id: 'content.selection-bar.bulk.enabling',
		defaultMessage: 'Enabling {progress}/{total} {contentType}...',
	},
	disablingProgress: {
		id: 'content.selection-bar.bulk.disabling',
		defaultMessage: 'Disabling {progress}/{total} {contentType}...',
	},
	deletingProgress: {
		id: 'content.selection-bar.bulk.deleting',
		defaultMessage: 'Deleting {progress}/{total} {contentType}...',
	},
	enabling: {
		id: 'content.selection-bar.bulk.enabling-waiting',
		defaultMessage: 'Enabling {contentType}...',
	},
	enablingCount: {
		id: 'content.selection-bar.bulk.enabling-count',
		defaultMessage: 'Enabling {count, number} {contentType}',
	},
	disabling: {
		id: 'content.selection-bar.bulk.disabling-waiting',
		defaultMessage: 'Disabling {contentType}...',
	},
	disablingCount: {
		id: 'content.selection-bar.bulk.disabling-count',
		defaultMessage: 'Disabling {count, number} {contentType}',
	},
	deleting: {
		id: 'content.selection-bar.bulk.deleting-waiting',
		defaultMessage: 'Deleting {contentType}...',
	},
	deletingCount: {
		id: 'content.selection-bar.bulk.deleting-count',
		defaultMessage: 'Deleting {count, number} {contentType}',
	},
	allEnabled: {
		id: 'content.selection-bar.all-already-enabled',
		defaultMessage: 'All selected content is already enabled',
	},
	allDisabled: {
		id: 'content.selection-bar.all-already-disabled',
		defaultMessage: 'All selected content is already disabled',
	},
})

const bulkMessages = {
	enable: {
		count: messages.enablingCount,
		waiting: messages.enabling,
		progress: messages.enablingProgress,
	},
	disable: {
		count: messages.disablingCount,
		waiting: messages.disabling,
		progress: messages.disablingProgress,
	},
	remove: {
		count: messages.deletingCount,
		waiting: messages.deleting,
		progress: messages.deletingProgress,
	},
}

/** A change running on several files of one tab. */
export const BulkChange = Schema.Struct({
	change: ContentChange.pick(['enable', 'disable', 'remove']),
	paths: Schema.Array(Schema.String),
	type: ContentType,
})
export type BulkChange = typeof BulkChange.Type

/** The bar of actions on the selected files, which says what is happening while one runs. */
export const ContentSelectionBar = (
	h: Html.H<ContentMessage>,
	{
		intl,
		selected,
		bulk,
		done,
		updates,
		locked,
		refused,
		groupable,
		grouped,
		groupPending,
	}: {
		readonly intl: VIntl
		readonly selected: ReadonlyArray<ContentEntry>
		readonly updates: ReadonlyArray<UpdateItem>
		readonly bulk: BulkChange | null
		/** How many files `bulk` has changed so far. */
		readonly done: number
		/** Nothing can be changed now, and why when there is something to say. */
		readonly locked: boolean
		readonly refused: string | undefined
		/** Whether this kind of content takes groups, and whether some of the selection is in one. */
		readonly groupable: boolean
		readonly grouped: boolean
		readonly groupPending: 'creating' | 'ungrouping' | null
	},
) => {
	const t = intl.formatMessage
	if (bulk !== null) {
		const values = {
			count: bulk.paths.length,
			total: bulk.paths.length,
			progress: done,
			contentType: formatContentTypeSentence(t, bulk.type, bulk.paths.length),
		}
		const { waiting, progress } = bulkMessages[bulk.change]
		return FloatingActionBar(h, {
			intl,
			label: t(commonMessages.selectionActionsLabel),
			count: bulk.paths.length,
			countLabel: t(bulkMessages[bulk.change].count, values),
			onClear: ContentMessage.ClearedSelection(),
			clearDisabled: true,
			actions: [
				h.span
					.class('px-4 py-2.5 text-base font-semibold tabular-nums text-secondary')
					.children(t(done === 0 ? waiting : progress, values)),
				h.div.class('absolute inset-x-0 bottom-0 h-1').children(
					h.div
						.class(
							'h-full rounded-l-full bg-brand shadow-[0px_-2px_4px_0px_color-mix(in_srgb,var(--color-brand)_10%,transparent)] transition-[width] duration-200 ease-in-out',
						)
						.style({ width: `${(done / bulk.paths.length) * 100}%` })
						.attrs({
							role: 'progressbar',
							'aria-valuenow': `${done}`,
							'aria-valuemin': '0',
							'aria-valuemax': `${bulk.paths.length}`,
						}),
				),
			],
		})
	}
	const changeable = selected.filter((entry) => !entry.managed)
	const pathsOf = (entries: ReadonlyArray<ContentEntry>) => entries.map(({ row }) => row.path)
	const enabled = changeable.filter(isOn)
	const disabled = changeable.filter((entry) => !isOn(entry))
	const iconAction = (
		label: string,
		icon: Icon,
		color: 'green' | 'red',
		onClick: (shift: boolean) => ContentMessage,
	) =>
		Tooltip(h, {
			key: label,
			text: refused ?? label,
			trigger: IconButton(h, {
				label,
				type: 'quiet',
				color,
				interaction: 'filled',
				circular: false,
				disabled: locked,
			})
				.on('click', ({ shift }) => onClick(shift))
				.children(icon(h).attr('aria-hidden', 'true')),
		})
	return FloatingActionBar(h, {
		intl,
		label: t(commonMessages.selectionActionsLabel),
		count: selected.length,
		onClear: ContentMessage.ClearedSelection(),
		actions: [
			groupable &&
				FloatingActionBarButton(h, {
					label: t(groupingMessages.group),
					icon: SquarePlusIcon,
					disabled: groupPending === 'ungrouping',
					loading: groupPending === 'creating',
				}).on('click', ContentMessage.ClickedNewGroup()),
			groupable &&
				grouped &&
				FloatingActionBarButton(h, {
					label: t(groupingMessages.ungroup),
					icon: MinusIcon,
					disabled: groupPending === 'creating',
					loading: groupPending === 'ungrouping',
				}).on('click', ContentMessage.ClickedUngroup()),
			changeable.length > 0 &&
				Tooltip(h, {
					key: 'enable',
					text:
						refused ?? t(disabled.length === 0 ? messages.allEnabled : commonMessages.enableButton),
					trigger: FloatingActionBarButton(h, {
						label: t(commonMessages.enableButton),
						icon: PowerIcon,
						disabled: locked || disabled.length === 0,
					}).on(
						'click',
						ContentMessage.ClickedBulkChange({ paths: pathsOf(disabled), change: 'enable' }),
					),
				}),
			changeable.length > 0 &&
				Tooltip(h, {
					key: 'disable',
					text:
						refused ??
						t(enabled.length === 0 ? messages.allDisabled : commonMessages.disableButton),
					trigger: FloatingActionBarButton(h, {
						label: t(commonMessages.disableButton),
						icon: PowerOffIcon,
						disabled: locked || enabled.length === 0,
					}).on(
						'click',
						ContentMessage.ClickedBulkChange({ paths: pathsOf(enabled), change: 'disable' }),
					),
				}),
			updates.length > 0 &&
				iconAction(t(commonMessages.updateButton), DownloadIcon, 'green', () =>
					ContentMessage.ClickedUpdateAll({ items: updates }),
				),
			changeable.length > 0 && FloatingActionBarDivider(h),
			changeable.length > 0 &&
				iconAction(t(commonMessages.deleteLabel), TrashIcon, 'red', (immediately) =>
					ContentMessage.ClickedRemove({ paths: pathsOf(changeable), immediately }),
				),
		],
	})
}
