import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { NotificationChange } from '@amberite/ui/providers/notifications'

/** What the friends list and the hover card both say about a friend. */
export const friendMessages = defineMessages({
	accept: { id: 'button.accept', defaultMessage: 'Accept' },
	ignore: { id: 'friends.friend.ignore-request', defaultMessage: 'Ignore' },
	viewProfile: { id: 'friends.friend.view-profile', defaultMessage: 'View profile' },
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
	failed: { id: 'friends.action.failed', defaultMessage: 'Could not update your friends' },
})

/** The notification for a change to the friends that did not go through. */
export const friendsNotChanged = (intl: VIntl, reason: string) =>
	NotificationChange.Added({
		notification: { title: intl.formatMessage(friendMessages.failed), text: reason, type: 'error' },
	})
