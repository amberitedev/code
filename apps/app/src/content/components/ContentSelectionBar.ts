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

import { type ContentEntry, ContentType } from '../content.ts'
import { ContentChange, ContentMessage } from '../message.ts'
import type { UpdateItem } from './UpdateAllModal.ts'

const messages = defineMessages({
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
	enable: { count: messages.enablingCount, waiting: messages.enabling },
	disable: { count: messages.disablingCount, waiting: messages.disabling },
	remove: { count: messages.deletingCount, waiting: messages.deleting },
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
		updates,
		lock,
		groupable,
		grouped,
		groupPending,
	}: {
		readonly intl: VIntl
		readonly selected: ReadonlyArray<ContentEntry>
		readonly updates: ReadonlyArray<UpdateItem>
		readonly bulk: BulkChange | null
		/** Why nothing can be changed now. */
		readonly lock: string | undefined
		/** Whether this kind of content takes groups, and whether some of the selection is in one. */
		readonly groupable: boolean
		readonly grouped: boolean
		readonly groupPending: 'creating' | 'ungrouping' | null
	},
) => {
	const t = intl.formatMessage
	const locked = lock !== undefined
	if (bulk !== null) {
		const values = {
			count: bulk.paths.length,
			contentType: formatContentTypeSentence(t, bulk.type, bulk.paths.length),
		}
		return FloatingActionBar(h, {
			intl,
			label: t(commonMessages.selectionActionsLabel),
			count: bulk.paths.length,
			countLabel: t(bulkMessages[bulk.change].count, values),
			onClear: ContentMessage.ClearedSelection(),
			clearDisabled: true,
			actions: [
				h.span
					.class('px-4 py-2.5 text-base font-semibold text-secondary')
					.children(t(bulkMessages[bulk.change].waiting, values)),
			],
		})
	}
	const changeable = selected.filter((entry) => !entry.managed)
	const paths = changeable.map(({ row }) => row.path)
	const allEnabled = changeable.every(({ row }) => row.enabled)
	const allDisabled = changeable.every(({ row }) => !row.enabled)
	const iconAction = (
		label: string,
		icon: Icon,
		color: 'green' | 'red',
		onClick: (shift: boolean) => ContentMessage,
	) =>
		Tooltip(h, {
			key: label,
			text: label,
			trigger: IconButton(h, {
				label,
				type: 'quiet',
				color,
				interaction: 'filled',
				circular: false,
				disabled: locked,
			})
				.attr('title', lock)
				.on('click', ({ shift }) => onClick(shift))
				.children(icon(h).attr('aria-hidden', 'true')),
		})
	return FloatingActionBar(h, {
		intl,
		label: t(commonMessages.selectionActionsLabel),
		count: selected.length,
		onClear: ContentMessage.ClearedSelection(),
		long: true,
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
				FloatingActionBarButton(h, {
					label: t(commonMessages.enableButton),
					icon: PowerIcon,
					disabled: locked || allEnabled,
				})
					.attr('title', lock ?? (allEnabled ? t(messages.allEnabled) : undefined))
					.on('click', ContentMessage.ClickedBulkChange({ paths, change: 'enable' })),
			changeable.length > 0 &&
				FloatingActionBarButton(h, {
					label: t(commonMessages.disableButton),
					icon: PowerOffIcon,
					disabled: locked || allDisabled,
				})
					.attr('title', lock ?? (allDisabled ? t(messages.allDisabled) : undefined))
					.on('click', ContentMessage.ClickedBulkChange({ paths, change: 'disable' })),
			updates.length > 0 &&
				iconAction(t(commonMessages.updateButton), DownloadIcon, 'green', () =>
					ContentMessage.ClickedUpdateAll({ items: updates }),
				),
			changeable.length > 0 && FloatingActionBarDivider(h),
			changeable.length > 0 &&
				iconAction(t(commonMessages.deleteLabel), TrashIcon, 'red', (immediately) =>
					ContentMessage.ClickedRemove({ paths, immediately }),
				),
		],
	})
}
