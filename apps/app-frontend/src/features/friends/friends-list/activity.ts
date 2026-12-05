import { defineMessages, useRelativeTime, useVIntl } from '@modrinth/ui'

import type { FriendWithUserData } from '@/helpers/friends.ts'

const messages = defineMessages({
	online: {
		id: 'friends.friend.online',
		defaultMessage: 'Online',
	},
	offline: {
		id: 'friends.friend.offline',
		defaultMessage: 'Offline',
	},
	lastOnline: {
		id: 'friends.friend.last-online',
		defaultMessage: 'Online {time}',
	},
	friendRequestSent: {
		id: 'friends.friend.request-sent',
		defaultMessage: 'Friend request sent',
	},
})

/** The line under a friend's name: what they're doing, or when they were last around. */
export function useFriendActivity() {
	const { formatMessage } = useVIntl()
	const formatRelativeTime = useRelativeTime()

	return (friend: FriendWithUserData): { text: string; class: string } => {
		if (!friend.accepted)
			return { text: formatMessage(messages.friendRequestSent), class: 'text-secondary' }
		if (friend.status) return { text: friend.status, class: 'text-green' }
		if (friend.online) return { text: formatMessage(messages.online), class: 'text-primary' }
		if (friend.last_updated)
			return {
				text: formatMessage(messages.lastOnline, {
					time: formatRelativeTime(friend.last_updated.toISOString()),
				}),
				class: 'text-secondary',
			}
		return { text: formatMessage(messages.offline), class: 'text-secondary' }
	}
}
