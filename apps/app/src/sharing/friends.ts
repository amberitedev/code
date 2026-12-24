import type { Friend, Friends } from '@amberite/contracts/desktop'
import type { SearchUser } from '@amberite/contracts/backend'

import { nameOf } from '@amberite/ui/utils/names'

const newestFirst = (a: Friend, b: Friend) => b.created.localeCompare(a.created)

/**
 * The sidebar's sections, in order: requests others sent, playing, online, offline, and requests
 * the user sent. With a `search`, only the friends with a name that holds it.
 */
export const sections = (friends: ReadonlyArray<Friend>, search = '') => {
	const needle = search.trim().toLowerCase()
	const byName = friends
		.filter(
			(friend) =>
				friend.username.toLowerCase().includes(needle) ||
				nameOf(friend).toLowerCase().includes(needle),
		)
		.sort((a, b) => nameOf(a).localeCompare(nameOf(b)))
	const accepted = byName.filter((friend) => friend.accepted)
	const waiting = byName.filter((friend) => !friend.accepted).sort(newestFirst)
	return {
		requests: waiting.filter((friend) => friend.incoming),
		active: accepted.filter((friend) => friend.presence?.playing != null),
		online: accepted.filter(
			(friend) => friend.presence !== null && friend.presence.playing === null,
		),
		offline: accepted.filter((friend) => friend.presence === null),
		pending: waiting.filter((friend) => !friend.incoming),
	}
}

/**
 * The accounts a search for `query` offers to add: not the user, a friend, a request, blocked or
 * already picked. Results kept from the search before are held to what is typed now.
 */
export const peopleToAdd = (
	{ userId, friends, blocked }: Pick<Friends, 'userId' | 'friends' | 'blocked'>,
	people: ReadonlyArray<SearchUser>,
	query: string,
	picked: ReadonlyArray<SearchUser>,
) => {
	const needle = query.trim().toLowerCase()
	const known = new Set([
		userId,
		...friends.map((friend) => friend.userId),
		...blocked.map((person) => person.userId),
		...picked.map((user) => user.id),
	])
	return people.filter(
		(person) => !known.has(person.id) && person.username.toLowerCase().startsWith(needle),
	)
}

/** The most accounts the backend answers for in one `GetUsers`. */
const USERS_PER_READ = 100

/**
 * The accounts to read together with `userId` for its hover card: the same ones whichever friend
 * is hovered, so the answer is kept, in groups the backend takes.
 */
export const cardBatch = (friends: ReadonlyArray<Friend>, userId: string) => {
	const ids = friends.map((friend) => friend.userId).sort()
	const start = Math.floor(Math.max(0, ids.indexOf(userId)) / USERS_PER_READ) * USERS_PER_READ
	return ids.slice(start, start + USERS_PER_READ)
}
