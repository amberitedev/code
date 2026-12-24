// Port of Labrinth routes/v3/{users,friends,blocked_users,notifications}.rs (AGPL-3.0-only).
import { D1Client } from '@effect/sql-d1/D1Client'
import { idList, preferencesJson } from '../common/json'
import {
	Conflict,
	CurrentAccount,
	DisplayName,
	Forbidden,
	type FriendsServerMessage,
	InvalidInput,
	MAX_MINECRAFT_ACCOUNTS,
	NotFound,
	SearchUser,
	type UserFriend,
	type UserLock,
	type UserUpdate,
} from '@amberite/contracts/backend'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { SqlSchema } from 'effect/sql'
import type { Headers } from 'effect/http'

import { valid } from '../accounts'
import { accountFor, accountLock, findUser, publicUser, tokenOf } from '../common/auth'
import { randomId } from '../common/crypto'
import { IMAGE_HEADERS, imageType } from '../common/images'
import { type NotificationRow, notificationResponse } from '../common/notifications'
import { all, Bindings, first, Origin, run } from '../common/services'
import type { UserRow } from '../common/types'
import { coresPlayedBy, playersChanged } from '../cores/link'
import type { Handlers } from '../served'
import { coresFollowing, sweepFiles } from '../sharing'
import {
	blockedEitherWay,
	chosenPreferences,
	patchPreferences,
	preferences,
	withDefaults,
} from './preferences'
import { notifyUser } from './socket'
import { nowIso } from '../common/time'

type FriendRow = { user_id: string; friend_id: string; accepted: number; created: string }

const invalid = (message: string) => new InvalidInput({ message })

function friendResponse(row: FriendRow): UserFriend {
	// Labrinth deliberately returns the recipient as id and the sender as friendId.
	return {
		id: row.friend_id,
		friendId: row.user_id,
		accepted: Boolean(row.accepted),
		created: row.created,
	}
}

const requireTarget = Effect.fn('social.requireTarget')(function* (id: string) {
	const target = yield* findUser(id)
	if (!target) return yield* NotFound.of('item')
	return target
})

/** The caller, for a call only an account makes about itself, by its id or username. */
const ownTarget = Effect.fn('social.ownTarget')(function* (id: string) {
	const user = yield* CurrentAccount
	if (user.id !== id && user.username.toLowerCase() !== id.toLowerCase())
		return yield* Forbidden.of('editOtherUser')
	return user
})

/** Tells each of the account's installations, the one that acted too, to read its friends again. */
const friendsChanged = (userId: string) => notifyUser(userId, { _tag: 'FriendsChanged' })

/**
 * `userId` ended a friendship or request with `targetId`. Both sides drop the other from their
 * list and presence.
 */
const unfriended = (userId: string, targetId: string) =>
	Effect.all(
		[
			notifyUser(targetId, { _tag: 'FriendRequestRejected', from: userId }),
			notifyUser(userId, { _tag: 'UserOffline', id: targetId }, { _tag: 'FriendsChanged' }),
		],
		{ concurrency: 'unbounded', discard: true },
	)

/** The signed-in caller, or null for a visitor or a locked account. */
const viewerOf = (headers: Headers.Headers) =>
	accountFor(tokenOf(headers)).pipe(Effect.orElseSucceed(() => null))

const isStaff = (viewer: UserRow | null) => viewer?.role === 'admin' || viewer?.role === 'moderator'

/** `target` as `viewer` sees them. `lock` is shown to staff only. */
const visibleUser = (viewer: UserRow | null, target: UserRow, lock: UserLock | null) => ({
	...publicUser(target, viewer?.role === 'admin'),
	...(lock && isStaff(viewer) ? { lock } : {}),
})

/**
 * Sends a friend request, or accepts the one `target` sent. The refusals keep labrinth's text
 * byte for byte: upstream's access page matches it.
 */
const addFriend = Effect.fn('social.addFriend')(function* (user: UserRow, target: UserRow) {
	if (user.id === target.id) return yield* Forbidden.of('friendSelf')
	if (yield* blockedEitherWay(user.id, target.id)) return yield* Forbidden.of('friendBlocked')
	const existing =
		yield* first<FriendRow>`SELECT * FROM friends WHERE (user_id = ${user.id} AND friend_id = ${target.id}) OR (user_id = ${target.id} AND friend_id = ${user.id})`
	if (existing) {
		if (existing.accepted) return yield* Conflict.of('alreadyFriends')
		if (existing.friend_id !== user.id) return yield* Conflict.of('friendAcceptOwn')
		yield* run`UPDATE friends SET accepted = 1 WHERE user_id = ${existing.user_id} AND friend_id = ${existing.friend_id}`
		// Upstream sends each side only the other's presence. Both sides are also told of the
		// accept, which their Apps would otherwise only see on their next friends list fetch.
		const env = yield* Bindings
		const [mine, theirs] = yield* Effect.forEach(
			[user.id, target.id],
			(id) => Effect.promise(() => env.FRIENDS.getByName(id).status()),
			{ concurrency: 'unbounded' },
		)
		const toSender: FriendsServerMessage[] = [{ _tag: 'FriendRequest', from: user.id }]
		if (mine) toSender.push({ _tag: 'StatusUpdate', status: mine })
		const toAccepter: FriendsServerMessage[] = [{ _tag: 'FriendsChanged' }]
		if (theirs) toAccepter.push({ _tag: 'StatusUpdate', status: theirs })
		yield* Effect.all([notifyUser(target.id, ...toSender), notifyUser(user.id, ...toAccepter)], {
			concurrency: 'unbounded',
			discard: true,
		})
		return
	}
	const privacy = preferences(target).social.friendPrivacy
	if (!target.allow_friend_requests || privacy === 'none')
		return yield* Forbidden.of('friendRequestsOff')
	if (privacy === 'mutual') {
		const mutual =
			yield* first`SELECT 1 FROM friends a JOIN friends b ON (CASE WHEN a.user_id = ${user.id} THEN a.friend_id ELSE a.user_id END) = (CASE WHEN b.user_id = ${target.id} THEN b.friend_id ELSE b.user_id END) WHERE a.accepted = 1 AND b.accepted = 1 AND (a.user_id = ${user.id} OR a.friend_id = ${user.id}) AND (b.user_id = ${target.id} OR b.friend_id = ${target.id}) LIMIT 1`
		if (!mutual) return yield* Forbidden.of('friendRequestsMutualOnly')
	}
	const inserted =
		yield* first`INSERT OR IGNORE INTO friends (user_id,friend_id,created) VALUES (${user.id},${target.id},${yield* nowIso}) RETURNING 1`
	if (!inserted) return yield* Conflict.of('friendRequestExists')
	yield* Effect.all(
		[notifyUser(target.id, { _tag: 'FriendRequest', from: user.id }), friendsChanged(user.id)],
		{ concurrency: 'unbounded', discard: true },
	)
})

/** Where an avatar is kept in R2. Each upload gets a new revision, so its URL never changes. */
const avatarKey = (userId: string, revision: string) => `avatars/${userId}/${revision}`

/** The R2 key of the avatar `avatar_url` points to, or null when the account has none. */
const storedAvatar = (user: UserRow) => {
	const revision = user.avatar_url?.split('/').pop()
	return revision ? avatarKey(user.id, revision) : null
}

/** An avatar's image, for `<img>` to load. */
export const getAvatar = Effect.fn('social.getAvatar')(function* ({
	userId,
	revision,
}: {
	userId: string
	revision: string
}) {
	const env = yield* Bindings
	const object = yield* Effect.promise(() => env.FILES.get(avatarKey(userId, revision)))
	if (!object) return yield* NotFound.of('item')
	return new Response(object.body, {
		headers: {
			'Content-Type': object.httpMetadata?.contentType ?? 'application/octet-stream',
			...IMAGE_HEADERS,
		},
	})
})

const ICON_TYPES: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp',
}

/** Points the account at `avatarUrl` and drops the image it had. */
const setAvatar = Effect.fn('social.setAvatar')(function* (
	target: UserRow,
	avatarUrl: string | null,
) {
	yield* run`UPDATE users SET avatar_url = ${avatarUrl} WHERE id = ${target.id}`
	const previous = storedAvatar(target)
	const env = yield* Bindings
	if (previous) yield* Effect.promise(() => env.FILES.delete(previous))
})

const editUser = Effect.fn('social.editUser')(function* (target: UserRow, update: UserUpdate) {
	const name =
		typeof update.displayName === 'string'
			? yield* valid(DisplayName, update.displayName.trim())
			: update.displayName
	yield* run`UPDATE users SET display_name = ${name === undefined ? target.display_name : name}, bio = ${update.bio === undefined ? target.bio : update.bio}, allow_friend_requests = ${
		update.allowFriendRequests === undefined
			? target.allow_friend_requests
			: Number(update.allowFriendRequests)
	} WHERE id = ${target.id}`
})

/**
 * The owner deletes the account. D1 cascades to its shared instances, Cores and their rows; their
 * manifests and icons, and the avatar, are R2 objects deleted here.
 */
const deleteUser = Effect.fn('social.deleteUser')(function* (target: UserRow) {
	const env = yield* Bindings
	const instances = yield* all<{
		id: string
	}>`SELECT id FROM shared_instances WHERE owner_id = ${target.id}`
	const cores = [
		...(yield* coresPlayedBy(target.id)),
		...(yield* coresFollowing(instances.map(({ id }) => id))),
	]
	yield* run`DELETE FROM users WHERE id = ${target.id}`
	yield* playersChanged(cores)
	yield* Effect.promise(() => env.FRIENDS.getByName(target.id).revalidateSessions())
	// Listed rather than read from the row: overlapping uploads can each leave an image behind.
	const avatars = yield* Effect.promise(() => env.FILES.list({ prefix: `avatars/${target.id}/` }))
	if (avatars.objects.length)
		yield* Effect.promise(() => env.FILES.delete(avatars.objects.map((object) => object.key)))
	yield* Effect.forEach(instances, (instance) => sweepFiles(instance.id), { discard: true })
})

/** The caller's notifications among `ids`, newest first. */
const notifications = Effect.fn('social.notifications')(function* (
	userId: string,
	ids: readonly string[],
) {
	if (!ids.length) return []
	const rows =
		yield* all<NotificationRow>`SELECT * FROM notifications WHERE user_id = ${userId} AND id IN (SELECT value FROM json_each(${idList(ids)})) ORDER BY created DESC`
	return rows.map(notificationResponse)
})

/** Marks the caller's notifications among `ids` read, or deletes them. */
const changeNotifications = Effect.fn('social.changeNotifications')(function* (
	ids: readonly string[],
	change: 'read' | 'delete',
) {
	if (!ids.length) return
	const user = yield* CurrentAccount
	const list = idList(ids)
	yield* change === 'read'
		? run`UPDATE notifications SET read = 1 WHERE user_id = ${user.id} AND id IN (SELECT value FROM json_each(${list}))`
		: run`DELETE FROM notifications WHERE user_id = ${user.id} AND id IN (SELECT value FROM json_each(${list}))`
})

/**
 * Up to 20 accounts with a linked Minecraft account whose name starts with `prefix`. It reads no
 * more names than 20 people can have, however many match.
 */
const usersNamed = SqlSchema.findAll({
	Request: Schema.String,
	Result: SearchUser,
	execute: (prefix) =>
		Effect.flatMap(
			D1Client,
			(sql) =>
				sql`SELECT u.id, MIN(a.name) AS username, u.display_name AS displayName, u.avatar_url AS avatarUrl FROM (SELECT user_id, name FROM minecraft_accounts WHERE name LIKE ${prefix.replace(/[\\%_]/g, '\\$&') + '%'} ESCAPE '\\' ORDER BY name LIMIT ${20 * MAX_MINECRAFT_ACCOUNTS}) a JOIN users u ON u.id = a.user_id GROUP BY u.id ORDER BY MIN(a.name) LIMIT 20`,
		),
})

export const socialHandlers = {
	SearchUsers: Effect.fn('social.SearchUsers')(function* ({ query }) {
		const trimmed = query.trim()
		if (!trimmed || trimmed.length > 39) return []
		return yield* Effect.orDie(usersNamed(trimmed))
	}),
	GetUsers: Effect.fn('social.GetUsers')(function* ({ ids }, { headers }) {
		if (!ids.length) return []
		const viewer = yield* viewerOf(headers)
		// Each App asks for every user it shows here, so this is one query whatever the count.
		const users =
			yield* all<UserRow>`SELECT * FROM users WHERE id IN (SELECT value FROM json_each(${idList(ids)})) OR id IN (SELECT user_id FROM (SELECT user_id, MAX(named) FROM minecraft_accounts WHERE name IN (SELECT value FROM json_each(${idList(ids)})) GROUP BY name))`
		// Staff also see locks: one more query, whatever the count.
		const locks = isStaff(viewer)
			? yield* all<
					UserLock & { userId: string }
				>`SELECT user_id AS userId,locked_by AS lockedBy,reason,created FROM user_locks WHERE user_id IN (SELECT value FROM json_each(${idList(users.map((user) => user.id))}))`
			: []
		const lockOf = new Map(locks.map(({ userId, ...lock }) => [userId, lock]))
		return users.map((user) => visibleUser(viewer, user, lockOf.get(user.id) ?? null))
	}),
	ListFriends: Effect.fn('social.ListFriends')(function* () {
		const user = yield* CurrentAccount
		const rows =
			yield* all<FriendRow>`SELECT * FROM friends WHERE user_id = ${user.id} OR friend_id = ${user.id} ORDER BY created`
		return rows.map(friendResponse)
	}),
	AddFriend: Effect.fn('social.AddFriend')(function* ({ id }) {
		const user = yield* CurrentAccount
		yield* addFriend(user, yield* requireTarget(id))
	}),
	RemoveFriend: Effect.fn('social.RemoveFriend')(function* ({ id }) {
		const user = yield* CurrentAccount
		const target = yield* requireTarget(id)
		const deleted =
			yield* first`DELETE FROM friends WHERE (user_id = ${user.id} AND friend_id = ${target.id}) OR (user_id = ${target.id} AND friend_id = ${user.id}) RETURNING 1`
		if (deleted) yield* unfriended(user.id, target.id)
	}),
	ListBlocks: Effect.fn('social.ListBlocks')(function* () {
		const user = yield* CurrentAccount
		const rows = yield* all<{
			blocked_id: string
		}>`SELECT blocked_id FROM blocks WHERE user_id = ${user.id}`
		return rows.map((row) => row.blocked_id)
	}),
	BlockUser: Effect.fn('social.BlockUser')(function* ({ id }) {
		const user = yield* CurrentAccount
		const target = yield* requireTarget(id)
		if (target.id === user.id) return yield* Conflict.of('blockSelf')
		const sql = yield* D1Client
		const [, unfriend] = yield* Effect.orDie(
			sql.batch([
				sql`INSERT OR IGNORE INTO blocks (user_id,blocked_id) VALUES (${user.id},${target.id})`,
				sql`DELETE FROM friends WHERE (user_id = ${user.id} AND friend_id = ${target.id}) OR (user_id = ${target.id} AND friend_id = ${user.id}) RETURNING 1`,
			]),
		)
		yield* unfriend.length ? unfriended(user.id, target.id) : friendsChanged(user.id)
	}),
	UnblockUser: Effect.fn('social.UnblockUser')(function* ({ id }) {
		const user = yield* CurrentAccount
		const target = yield* requireTarget(id)
		yield* run`DELETE FROM blocks WHERE user_id = ${user.id} AND blocked_id = ${target.id}`
		yield* friendsChanged(user.id)
	}),
	GetUser: Effect.fn('social.GetUser')(function* ({ id }, { headers }) {
		const target = yield* requireTarget(id)
		const viewer = yield* viewerOf(headers)
		const lock = isStaff(viewer) ? yield* accountLock(target.id) : null
		return visibleUser(viewer, target, lock)
	}),
	EditUser: ({ id, ...update }) =>
		Effect.flatMap(ownTarget(id), (target) => editUser(target, update)),
	DeleteUser: ({ id }) => Effect.flatMap(ownTarget(id), deleteUser),
	GetPreferences: ({ id }) => Effect.map(ownTarget(id), preferences),
	GetChosenPreferences: ({ id }) => Effect.map(ownTarget(id), chosenPreferences),
	EditPreferences: Effect.fn('social.EditPreferences')(function* ({ id, ...update }) {
		const target = yield* ownTarget(id)
		const chosen = patchPreferences(target, update)
		const next = withDefaults(chosen)
		yield* run`UPDATE users SET preferences = ${preferencesJson(chosen)}, allow_friend_requests = ${next.social.friendPrivacy === 'none' ? 0 : 1} WHERE id = ${target.id}`
		// Also when it did not change, so saving again after a failure here still reaches the socket.
		if (update.social?.activityPrivacy !== undefined) {
			const hidden = next.social.activityPrivacy === 'none'
			const env = yield* Bindings
			yield* Effect.promise(() => env.FRIENDS.getByName(target.id).hideActivity(target.id, hidden))
		}
		return next
	}),
	ChangeAvatar: Effect.fn('social.ChangeAvatar')(function* ({ id, ext, image }) {
		const target = yield* ownTarget(id)
		if (!image.length) return yield* invalid('The image is empty')
		const format = ext.toLowerCase()
		const type = Object.hasOwn(ICON_TYPES, format) && ICON_TYPES[format]
		if (!type) return yield* invalid('Unsupported image format')
		if (imageType(image) !== type) return yield* invalid('Invalid image')
		const env = yield* Bindings
		const revision = yield* randomId()
		yield* Effect.promise(() =>
			env.FILES.put(avatarKey(target.id, revision), image, {
				httpMetadata: { contentType: type },
			}),
		)
		yield* setAvatar(target, `${yield* Origin}/avatars/${target.id}/${revision}`)
	}),
	RemoveAvatar: ({ id }) => Effect.flatMap(ownTarget(id), (target) => setAvatar(target, null)),
	ListUserNotifications: Effect.fn('social.ListUserNotifications')(function* ({ id }) {
		const target = yield* ownTarget(id)
		const rows =
			yield* all<NotificationRow>`SELECT * FROM notifications WHERE user_id = ${target.id} ORDER BY created DESC`
		return rows.map(notificationResponse)
	}),
	GetNotification: Effect.fn('social.GetNotification')(function* ({ id }) {
		const [notification] = yield* notifications((yield* CurrentAccount).id, [id])
		if (!notification) return yield* NotFound.of('item')
		return notification
	}),
	ReadNotification: ({ id }) => changeNotifications([id], 'read'),
	DeleteNotification: ({ id }) => changeNotifications([id], 'delete'),
	GetNotifications: ({ ids }) =>
		Effect.flatMap(CurrentAccount, (user) => notifications(user.id, ids)),
	ReadNotifications: ({ ids }) => changeNotifications(ids, 'read'),
	DeleteNotifications: ({ ids }) => changeNotifications(ids, 'delete'),
} satisfies Handlers
