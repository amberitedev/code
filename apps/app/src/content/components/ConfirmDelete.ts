import { Button } from '@amberite/ui/components/base/buttons/Button'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

/** Asks before something on the Content tab is deleted. `warning` colors it for lasting damage. */
export const ConfirmDelete = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		intl,
		open,
		header,
		body,
		confirmLabel,
		warning = false,
		disabled = false,
		onConfirm,
		onClose,
	}: {
		readonly key: string
		readonly intl: VIntl
		readonly open: boolean
		readonly header: string
		readonly body: View.Content<M, R>
		readonly confirmLabel: string
		readonly warning?: boolean
		readonly disabled?: boolean
		readonly onConfirm: M
		readonly onClose: M
	},
) =>
	NewModal(h, {
		key,
		props: {
			open,
			header,
			maxWidth: '500px',
			hasActions: true,
			...(warning ? { fade: 'warning' as const } : {}),
		},
		onEmit: { Hide: () => onClose, AfterHide: () => undefined },
		slots: {
			body,
			actions: h.div.class('flex justify-end gap-2').children(
				Button(h, { type: 'outlined' })
					.on('click', onClose)
					.children(
						XIcon(h).attr('aria-hidden', 'true'),
						intl.formatMessage(commonMessages.cancelButton),
					),
				Button(h, { type: 'colored', color: warning ? 'orange' : 'red', disabled })
					.on('click', onConfirm)
					.children(TrashIcon(h).attr('aria-hidden', 'true'), confirmLabel),
			),
		},
	})
