import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import {
	FloatingActionBar,
	FloatingActionBarButton,
	FloatingActionBarDivider,
} from '@amberite/ui/components/base/FloatingActionBar'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages, groupingMessages } from '@amberite/ui/utils/common-messages'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import MinusIcon from '@modrinth/assets/icons/minus.svg?view'
import PowerIcon from '@modrinth/assets/icons/power.svg?view'
import PowerOffIcon from '@modrinth/assets/icons/power-off.svg?view'
import SquarePlusIcon from '@modrinth/assets/icons/square-plus.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import type { Html } from 'effect/ui/html'
import type { Icon } from '@amberite/ui/icons/Icon'

import type { ContentEntry } from '../content.ts'
import { ContentMessage } from '../message.ts'
import type { UpdateItem } from './UpdateAllModal.ts'

/** The bar of actions on the selected files. */
export const ContentSelectionBar = (
	h: Html.H<ContentMessage>,
	{
		intl,
		selected,
		updates,
		locked,
		groupable,
		grouped,
		groupPending,
	}: {
		readonly intl: VIntl
		readonly selected: ReadonlyArray<ContentEntry>
		readonly updates: ReadonlyArray<UpdateItem>
		readonly locked: boolean
		/** Whether this kind of content takes groups, and whether some of the selection is in one. */
		readonly groupable: boolean
		readonly grouped: boolean
		readonly groupPending: 'creating' | 'ungrouping' | null
	},
) => {
	const t = intl.formatMessage
	const changeable = selected.filter((entry) => !entry.managed)
	const paths = changeable.map(({ row }) => row.path)
	const iconAction = (label: string, icon: Icon, color: 'green' | 'red', onClick: ContentMessage) =>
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
				.on('click', onClick)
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
					disabled: locked || changeable.every(({ row }) => row.enabled),
				}).on('click', ContentMessage.ClickedBulkChange({ paths, change: 'enable' })),
			changeable.length > 0 &&
				FloatingActionBarButton(h, {
					label: t(commonMessages.disableButton),
					icon: PowerOffIcon,
					disabled: locked || changeable.every(({ row }) => !row.enabled),
				}).on('click', ContentMessage.ClickedBulkChange({ paths, change: 'disable' })),
			updates.length > 0 &&
				iconAction(
					t(commonMessages.updateButton),
					DownloadIcon,
					'green',
					ContentMessage.ClickedUpdateAll({ items: updates }),
				),
			changeable.length > 0 && FloatingActionBarDivider(h),
			changeable.length > 0 &&
				iconAction(
					t(commonMessages.deleteLabel),
					TrashIcon,
					'red',
					ContentMessage.ClickedRemove({ paths }),
				),
		],
	})
}
