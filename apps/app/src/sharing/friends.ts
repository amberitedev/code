import type { Friend, Friends } from '@amberite/contracts/desktop'
import type { SearchUser } from '@amberite/contracts/backend'

/** The sidebar's sections, in order: playing, online, offline, and requests the user sent. */
export const sections = (friends: ReadonlyArray<Friend>) => {
	const byName = [...friends].sort((a, b) => a.username.localeCompare(b.username))
	const accepted = byName.filter((friend) => friend.accepted)
	return {
		active: accepted.filter((friend) => friend.presence?.playing != null),
		online: accepted.filter(
			(friend) => friend.presence !== null && friend.presence.playing === null,
		),
		offline: accepted.filter((friend) => friend.presence === null),
		pending: byName
			.filter((friend) => !friend.accepted && !friend.incoming)
			.sort((a, b) => b.created.localeCompare(a.created)),
	}
}

/** Requests others sent the user, newest first. */
export const incomingRequests = (friends: ReadonlyArray<Friend>) =>
	friends
		.filter((friend) => !friend.accepted && friend.incoming)
		.sort((a, b) => b.created.localeCompare(a.created))

/**
 * What a search finds: friends whose name holds `query`, then accounts that are not the user, a
 * friend, a request or blocked.
 */
export const searchMatches = (
	{ friends, blocked }: Pick<Friends, 'friends' | 'blocked'>,
	people: ReadonlyArray<SearchUser>,
	query: string,
	me: string | null,
) => {
	const needle = query.trim().toLowerCase()
	if (needle === '') return { friends: [], people: [] }
	const known = new Set([
		me,
		...friends.map((friend) => friend.userId),
		...blocked.map((person) => person.userId),
	])
	return {
		friends: friends.filter((friend) => friend.username.toLowerCase().includes(needle)),
		people: people.filter((person) => !known.has(person.id)),
	}
}
