import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { NotificationChange } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'

/** What the friends list and the hover card both say about a friend. */
export const friendMessages = defineMessages({
	ignore: { id: 'friends.friend.ignore-request', defaultMessage: 'Ignore' },
	removeFriend: { id: 'friends.friend.remove-friend', defaultMessage: 'Remove friend' },
	cancelRequest: { id: 'friends.friend.cancel-request', defaultMessage: 'Cancel request' },
	requestSent: { id: 'friends.friend.request-sent', defaultMessage: 'Friend request sent' },
	requestReceived: {
		id: 'friends.friend.request-received',
		defaultMessage: 'Wants to be friends',
	},
	playing: { id: 'friends.friend.status.playing', defaultMessage: 'Playing {instance}' },
	online: { id: 'friends.friend.status.online', defaultMessage: 'Online' },
	offline: { id: 'friends.friend.status.offline', defaultMessage: 'Offline' },
})

/** The notification for a change to the friends that did not go through. */
export const friendsNotChanged = (intl: VIntl, reason: string) =>
	NotificationChange.Added({
		notification: {
			title: intl.formatMessage(commonMessages.errorNotificationTitle),
			text: reason,
			type: 'error',
		},
	})
