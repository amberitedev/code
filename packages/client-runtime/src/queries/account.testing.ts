import type { SharedInstanceSummary } from '@amberite/contracts/backend'
import type { AccountState } from '@amberite/contracts/desktop'

/** The account `id` as the backend has it, with these shares and nothing else, for tests. */
export const knownAccount = (
	id: string,
	shares: ReadonlyArray<SharedInstanceSummary> = [],
): AccountState => ({
	_tag: 'Known',
	user: {
		id,
		username: id,
		avatarUrl: null,
		bio: null,
		created: '2026-01-01T00:00:00Z',
		role: 'developer',
		email: null,
		emailVerified: null,
		hasPassword: null,
		hasTotp: null,
		allowFriendRequests: null,
	},
	preferences: {},
	cores: [],
	shares,
})
