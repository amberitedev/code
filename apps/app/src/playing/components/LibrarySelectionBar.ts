import type { AccessibleShare } from '@amberite/client-runtime/queries/sharing'
import type { Instance } from '@amberite/contracts/engine'
import {
	FloatingActionBar,
	FloatingActionBarButton,
	FloatingActionBarDivider,
} from '@amberite/ui/components/base/FloatingActionBar'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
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

/** The menu of groups the picked instances can go in. */
export const GROUP_PICKS_MENU = 'group-picks'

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
		groups,
		menuOpen,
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
		/** The user's own groups, which the picked instances can be added to. */
		readonly groups: ReadonlyArray<{ readonly id: string; readonly name: string }>
		readonly menuOpen: boolean
		readonly busy: 'grouping' | 'deleting' | 'givingUp' | null
	},
) => {
	const t = intl.formatMessage
	const disabled = busy !== null
	const label = giveUpLabel(shares)
	const group = FloatingActionBarButton(h, {
		label: t(groupingMessages.group),
		icon: SquarePlusIcon,
		disabled,
		loading: busy === 'grouping',
	})
	return FloatingActionBar(h, {
		intl,
		label: t(commonMessages.selectionActionsLabel),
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
						FloatingActionBarButton(h, {
							label: t(label, { count: shares.length }),
							icon: shares.some(({ owned }) => owned) ? UnlinkIcon : LogOutIcon,
							color: 'orange',
							interaction: 'filled',
							disabled,
							loading: busy === 'givingUp',
						}).on('click', LibraryMessage.ClickedGiveUp({ shares })),
					]
				: [
						groupable &&
							(groups.length === 0
								? group.on('click', LibraryMessage.ClickedGroupPicks())
								: ActionMenu(h, {
										key: GROUP_PICKS_MENU,
										label: t(messages.addToGroup),
										open: menuOpen,
										onOpenChange: (open) =>
											LibraryMessage.ToggledMenu({ id: GROUP_PICKS_MENU, open }),
										options: [
											...groups.map(({ id, name }) => ({
												id: `group:${id}`,
												label: name,
												onPick: LibraryMessage.AddedToGroup({
													instanceIds: instances.map((instance) => instance.id),
													to: id,
												}),
											})),
											{
												id: 'new-group',
												label: t(groupingMessages.newGroup),
												icon: SquarePlusIcon,
												divided: true,
												onPick: LibraryMessage.ClickedGroupPicks(),
											},
										],
										view: ({ button }) => button(group),
									})),
						grouped &&
							FloatingActionBarButton(h, {
								label: t(groupingMessages.ungroup),
								icon: MinusIcon,
								disabled,
							}).on('click', LibraryMessage.ClickedUngroupPicks()),
						FloatingActionBarDivider(h),
						FloatingActionBarButton(h, {
							label: t(commonMessages.deleteLabel),
							icon: TrashIcon,
							color: 'red',
							interaction: 'filled',
							disabled,
							loading: busy === 'deleting',
						}).on(
							'click',
							LibraryMessage.ClickedDelete({
								instances: instances.map(({ id, name }) => ({ id, name })),
							}),
						),
					],
	})
}
