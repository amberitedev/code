import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages, groupingMessages } from '@amberite/ui/utils/common-messages'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import MinusIcon from '@modrinth/assets/icons/minus.svg?view'
import PowerIcon from '@modrinth/assets/icons/power.svg?view'
import PowerOffIcon from '@modrinth/assets/icons/power-off.svg?view'
import SquarePlusIcon from '@modrinth/assets/icons/square-plus.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { Html } from 'effect/ui/html'
import type { Icon } from '@amberite/ui/icons/Icon'

import type { ContentEntry } from '../content.ts'
import { ContentMessage } from '../message.ts'
import { messages } from '../messages.ts'
import type { UpdateItem } from './UpdateAllModal.ts'

// Below this the labels would overflow the bar, so only the icons stay.
const WIDE = 'hidden @[860px]:inline'
const NARROW = '@[860px]:hidden'

/** The bar of actions on the selected files, pinned to the bottom of the window. */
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
	const divider = () =>
		h.div.class('mx-1 h-6 w-px shrink-0 bg-surface-5').attr('aria-hidden', 'true')
	const action = (
		label: string,
		icon: Icon,
		onClick: ContentMessage,
		state: { readonly disabled?: boolean; readonly loading?: boolean },
	) =>
		Button(h, { type: 'quiet', ...state })
			.key(label)
			.attr('aria-label', label)
			.on('click', onClick)
			.children(icon(h).attr('aria-hidden', 'true'), h.span.class(WIDE).children(label))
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
	return h.div
		.class(
			'pointer-events-none fixed bottom-0 left-[var(--left-bar-width,4rem)] right-[var(--right-bar-width,0px)] z-20 p-4 drop-shadow-2xl @container',
		)
		.children(
			h.div
				.attr('role', 'toolbar')
				.attr('aria-label', t(commonMessages.selectionActionsLabel))
				.class(
					'pointer-events-auto relative mx-auto flex w-fit min-w-[min(560px,100%)] max-w-full items-center gap-1.5 overflow-clip rounded-[20px] border border-solid border-surface-5 bg-surface-3 px-3 py-2.5 shadow-[0px_1px_3px_0px_rgba(0,0,0,0.3),0px_6px_10px_0px_rgba(0,0,0,0.15)]',
				)
				.children(
					h.div.class('flex min-w-0 items-center gap-0.5').children(
						h.span
							.class('px-4 py-2.5 text-base font-semibold text-contrast tabular-nums')
							.children(t(messages.selectedCount, { count: selected.length })),
						divider(),
						Button(h, { type: 'quiet' })
							.attr('aria-label', t(commonMessages.clearButton))
							.on('click', ContentMessage.ClearedSelection())
							.children(
								XIcon(h).class(NARROW).attr('aria-hidden', 'true'),
								h.span.class(WIDE).children(t(commonMessages.clearButton)),
							),
					),
					h.div.class('ml-auto flex items-center gap-0.5 pl-8').children(
						groupable &&
							action(t(groupingMessages.group), SquarePlusIcon, ContentMessage.ClickedNewGroup(), {
								disabled: groupPending === 'ungrouping',
								loading: groupPending === 'creating',
							}),
						groupable &&
							grouped &&
							action(t(groupingMessages.ungroup), MinusIcon, ContentMessage.ClickedUngroup(), {
								disabled: groupPending === 'creating',
								loading: groupPending === 'ungrouping',
							}),
						changeable.length > 0 &&
							action(
								t(commonMessages.enableButton),
								PowerIcon,
								ContentMessage.ClickedBulkChange({ paths, change: 'enable' }),
								{ disabled: locked || changeable.every(({ row }) => row.enabled) },
							),
						changeable.length > 0 &&
							action(
								t(commonMessages.disableButton),
								PowerOffIcon,
								ContentMessage.ClickedBulkChange({ paths, change: 'disable' }),
								{ disabled: locked || changeable.every(({ row }) => !row.enabled) },
							),
						updates.length > 0 &&
							iconAction(
								t(commonMessages.updateButton),
								DownloadIcon,
								'green',
								ContentMessage.ClickedUpdateAll({ items: updates }),
							),
						changeable.length > 0 && divider(),
						changeable.length > 0 &&
							iconAction(
								t(commonMessages.deleteLabel),
								TrashIcon,
								'red',
								ContentMessage.ClickedRemove({ paths }),
							),
					),
				),
		)
}
