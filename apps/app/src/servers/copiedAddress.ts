import type { VIntl } from '@amberite/ui/composables/i18n'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { NotificationChange } from '@amberite/ui/providers/notifications'

const messages = defineMessages({
	copy: { id: 'servers.manage.header.copy-address', defaultMessage: 'Copy server address' },
	copied: {
		id: 'servers.manage.header.address-copied',
		defaultMessage: 'Server address copied',
	},
	copiedText: {
		id: 'servers.manage.header.address-copied-text',
		defaultMessage: "Your server's address has been copied to your clipboard.",
	},
})

export const copyAddressLabel = messages.copy

/** Says that a server's address was copied. */
export const copiedAddress = ({ formatMessage }: VIntl) =>
	NotificationChange.Added({
		notification: {
			title: formatMessage(messages.copied),
			text: formatMessage(messages.copiedText),
			type: 'success',
		},
	})
