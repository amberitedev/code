import type { AccessibleShare } from '@amberite/client-runtime/queries/sharing'
import type { Instance } from '@amberite/contracts/engine'
import {
	FloatingActionBar,
	FloatingActionBarButton,
	FloatingActionBarDivider,
} from '@amberite/ui/components/base/FloatingActionBar'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages, groupingMessages } from '@amberite/ui/utils/common-messages'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import LogOutIcon from '@modrinth/assets/icons/log-out.svg?view'
import MinusIcon from '@modrinth/assets/icons/minus.svg?view'
import SquarePlusIcon from '@modrinth/assets/icons/square-plus.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import type { Html } from 'effect/ui/html'

import { LibraryMessage } from '../libraryMessage.ts'
import { giveUpLabel, messages } from '../libraryText.ts'

/** What to do with the picked cards: group or delete instances, install or give up shares. */
export const LibrarySelectionBar = (
	h: Html.H<LibraryMessage>,
	{
		intl,
		count,
		instances,
		shares,
		installable,
		groupable,
		grouped,
		busy,
	}: {
		readonly intl: VIntl
		/** The picked cards; one instance can have several. */
		readonly count: number
		readonly instances: ReadonlyArray<Instance>
		readonly shares: ReadonlyArray<AccessibleShare>
		/** The picked shares that are not on their way in already. */
		readonly installable: ReadonlyArray<AccessibleShare>
		/** The library is grouped by the user's groups. */
		readonly groupable: boolean
		/** Some of the picked cards are in a group. */
		readonly grouped: boolean
		readonly busy: 'grouping' | 'ungrouping' | 'deleting' | 'givingUp' | null
	},
) => {
	const t = intl.formatMessage
	const disabled = busy !== null
	return FloatingActionBar(h, {
		intl,
		label: t(messages.selectionLabel),
		count,
		onClear: LibraryMessage.ClearedSelection(),
		clearDisabled: disabled,
		actions:
			shares.length > 0
				? [
						FloatingActionBarButton(h, {
							label: t(commonMessages.installButton),
							icon: DownloadIcon,
							disabled: disabled || installable.length === 0,
						}).on('click', LibraryMessage.ClickedInstall({ shares: installable })),
						FloatingActionBarDivider(h),
						Tooltip(h, {
							key: 'give-up',
							text: busy === 'givingUp' ? t(messages.removingSelectedShares) : undefined,
							trigger: FloatingActionBarButton(h, {
								label: t(giveUpLabel(shares)),
								icon: shares.some(({ owned }) => owned) ? UnlinkIcon : LogOutIcon,
								color: 'orange',
								interaction: 'filled',
								disabled,
								loading: busy === 'givingUp',
							}).on('click', LibraryMessage.ClickedGiveUp({ shares })),
						}),
					]
				: [
						groupable &&
							FloatingActionBarButton(h, {
								label: t(groupingMessages.group),
								icon: SquarePlusIcon,
								disabled,
								loading: busy === 'grouping',
							}).on('click', LibraryMessage.ClickedGroupPicks()),
						grouped &&
							FloatingActionBarButton(h, {
								label: t(groupingMessages.ungroup),
								icon: MinusIcon,
								disabled,
								loading: busy === 'ungrouping',
							}).on('click', LibraryMessage.ClickedUngroupPicks()),
						FloatingActionBarDivider(h),
						Tooltip(h, {
							key: 'delete',
							text: busy === 'deleting' ? t(messages.deletingSelection) : undefined,
							trigger: FloatingActionBarButton(h, {
								label: t(commonMessages.deleteLabel),
								icon: TrashIcon,
								color: 'red',
								interaction: 'filled',
								disabled,
								loading: busy === 'deleting',
							}).on(
								'click',
								LibraryMessage.ClickedDelete({ instanceIds: instances.map(({ id }) => id) }),
							),
						}),
					],
	})
}
