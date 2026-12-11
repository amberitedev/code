export type InvitePlayersUserStatus = 'available' | 'requested' | 'pending' | 'added'

export interface InvitePlayersUser {
	id: string
	username: string
	avatarUrl?: string | null
	status?: InvitePlayersUserStatus
	online?: boolean
}

export interface InvitePlayersSearchUser {
	id: string
	username: string
	avatarUrl?: string | null
	email?: string
}

export interface InvitePlayersInvitePayload {
	user: InvitePlayersUser
	source: 'friend' | 'search'
}

export interface InviteLinkSettings {
	expiresAt: Date
	maxUses: number
}

export function normalizeInviteKey(value: string) {
	return value.trim().toLowerCase()
}

// PORT: packages/ui/src/components/sharing/invite-players-modal/invite-players-content.vue declares
// its props (`InvitePlayersContentProps`, `InvitePlayersUserProfileLink`): the old ones held
// callbacks and router locations, which a port's Schema props replace with events and hrefs.
