// Port of Labrinth routes/v3/{users,friends,blocked_users,notifications}.rs (AGPL-3.0-only).
import type {
	AvatarRevision,
	FriendsSocketMessage,
	UserFriend,
	UserRef,
	UserUpdate,
} from '@amberite/contracts/schema/backend'
import { Effect, Schema } from 'effect'
import type { Headers } from 'effect/http'

import { CurrentUser, accountFor, accountLock, findUser, publicUser, tokenOf } from '../common/auth'
import { randomId } from '../common/crypto'
import { invalid, notFound, refuse } from '../common/failure'
import { IMAGE_HEADERS, imageType } from '../common/images'
import { notificationResponse, type NotificationRow } from '../common/notifications'
import { Bindings, Db, Origin } from '../common/services'
import type { UserRow } from '../common/types'
import type { Handlers } from '../served'
import { sweepFiles } from '../sharing'
import { blockedEitherWay, patchPreferences, preferences } from './preferences'
import { friendsStatuses, notifyUser } from './socket'

/** The largest avatar a user may upload. */
export const USER_ICON_BYTES = 512 * 1024

type FriendRow = { user_id: string; friend_id: string; accepted: number; created: string }

/** The `ids` of a list call: a JSON array of at most 100 IDs. */
const Ids = Schema.fromJsonString(
	Schema.Array(Schema.String.check(Schema.isMaxLength(64))).check(Schema.isMaxLength(100)),
)
const idList = (ids: string) =>
	Schema.decodeEffect(Ids)(ids).pipe(Effect.mapError(() => invalid('Invalid IDs')))

function friendResponse(row: FriendRow): UserFriend {
	// Labrinth deliberately returns the recipient as id and the sender as friend_id.
	return {
		id: row.friend_id,
		friend_id: row.user_id,
		accepted: Boolean(row.accepted),
		created: row.created,
	}
}

const requireTarget = (id: string) =>
	Effect.gen(function* () {
		const target = yield* findUser(id)
		if (!target) return yield* notFound()
		return target
	})

/** The target of a call only its owner may make, once the caller is checked to be them. */
const ownTarget = (id: string) =>
	Effect.gen(function* () {
		const target = yield* requireTarget(id)
		if ((yield* CurrentUser).id !== target.id)
			return yield* refuse('invalid_credentials', 'You do not have permission to edit this user!')
		return target
	})

/**
 * `userId` ended a friendship or request with `targetId`. The target's App drops them from its
 * list and presence; this account's App already took the target off its list and only forgets
 * the target's presence.
 */
const unfriended = (userId: string, targetId: string) =>
	Effect.all(
		[
			notifyUser(targetId, { type: 'friend_request_rejected', from: userId }),
			notifyUser(userId, { type: 'user_offline', id: targetId }),
		],
		{ concurrency: 'unbounded', discard: true },
	)

/** The signed-in caller, or null for a visitor or a locked account. */
const viewerOf = (headers: Headers.Headers) =>
	accountFor(tokenOf(headers)).pipe(Effect.catchTag('ApiFailure', () => Effect.succeed(null)))

const visibleUser = (viewer: UserRow | null, target: UserRow) =>
	Effect.gen(function* () {
		const staff = viewer?.role === 'admin' || viewer?.role === 'moderator'
		const lock = staff ? yield* accountLock(target.id) : null
		return { ...publicUser(target, viewer?.role === 'admin'), ...(lock ? { lock } : {}) }
	})

/**
 * Sends a friend request, or accepts the one `target` sent. The refusals keep labrinth's text
 * byte for byte: upstream's access page matches it.
 */
const addFriend = (user: UserRow, target: UserRow) =>
	Effect.gen(function* () {
		if (user.id === target.id)
			return yield* refuse('cannot_friend_self', 'You cannot add yourself as a friend!')
		if (yield* blockedEitherWay(user.id, target.id))
			return yield* invalid("You've blocked the other user or have been blocked by them!")
		const db = yield* Db
		const existing = yield* db.first<FriendRow>(
			'SELECT * FROM friends WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)',
			user.id,
			target.id,
			target.id,
			user.id,
		)
		if (existing) {
			if (existing.accepted)
				return yield* refuse('already_friends', 'You are already friends with this user!')
			if (existing.friend_id !== user.id)
				return yield* refuse('own_friend_request', 'You cannot accept your own friend request!')
			yield* db.run(
				'UPDATE friends SET accepted = 1 WHERE user_id = ? AND friend_id = ?',
				existing.user_id,
				existing.friend_id,
			)
			// Upstream sends each side only the other's presence. The request's sender is also told
			// of the accept, which they would otherwise only see on their next friends list fetch.
			const env = yield* Bindings
			const [mine, theirs] = yield* Effect.forEach(
				[user.id, target.id],
				(id) => Effect.promise(() => env.FRIENDS.getByName(id).status()),
				{ concurrency: 'unbounded' },
			)
			const accepted: FriendsSocketMessage[] = [{ type: 'friend_request', from: user.id }]
			if (mine) accepted.push({ type: 'status_update', status: mine })
			yield* Effect.all(
				[
					notifyUser(target.id, ...accepted),
					theirs ? notifyUser(user.id, { type: 'status_update', status: theirs }) : Effect.void,
				],
				{ concurrency: 'unbounded', discard: true },
			)
			return
		}
		const privacy = preferences(target).social.friend_privacy
		if (!target.allow_friend_requests || privacy === 'none')
			return yield* invalid('Friend requests are disabled for this user!')
		if (privacy === 'mutual') {
			const mutual = yield* db.first(
				'SELECT 1 FROM friends a JOIN friends b ON (CASE WHEN a.user_id = ? THEN a.friend_id ELSE a.user_id END) = (CASE WHEN b.user_id = ? THEN b.friend_id ELSE b.user_id END) WHERE a.accepted = 1 AND b.accepted = 1 AND (a.user_id = ? OR a.friend_id = ?) AND (b.user_id = ? OR b.friend_id = ?) LIMIT 1',
				user.id,
				target.id,
				user.id,
				user.id,
				target.id,
				target.id,
			)
			if (!mutual) return yield* invalid('This user only accepts requests from mutual friends!')
		}
		const inserted = yield* db.run(
			'INSERT OR IGNORE INTO friends (user_id,friend_id,created) VALUES (?,?,?)',
			user.id,
			target.id,
			new Date().toISOString(),
		)
		if (inserted.changes !== 1)
			return yield* invalid('A friend request already exists. Please try again.')
		yield* notifyUser(target.id, { type: 'friend_request', from: user.id })
	})

/** The account a block or unblock is about, which cannot be the caller. */
const blockTarget = (id: string) =>
	Effect.gen(function* () {
		const user = yield* CurrentUser
		const target = yield* requireTarget(id)
		if (target.id === user.id) return yield* invalid('You cannot block yourself')
		return { user, target }
	})

/** Where an avatar is kept in R2. Each upload gets a new revision, so its URL never changes. */
const avatarKey = (userId: string, revision: string) => `avatars/${userId}/${revision}`

/** The R2 key of the avatar `avatar_url` points to, or null when the account has none. */
const storedAvatar = (user: UserRow) => {
	const revision = user.avatar_url?.split('/').pop()
	return revision ? avatarKey(user.id, revision) : null
}

/** An avatar's image, for `<img>` to load. */
export const getAvatar = ({ user_id, revision }: AvatarRevision) =>
	Effect.gen(function* () {
		const env = yield* Bindings
		const object = yield* Effect.promise(() => env.FILES.get(avatarKey(user_id, revision)))
		if (!object) return yield* notFound()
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
const setAvatar = (target: UserRow, avatarUrl: string | null) =>
	Effect.gen(function* () {
		const db = yield* Db
		yield* db.run('UPDATE users SET avatar_url = ? WHERE id = ?', avatarUrl, target.id)
		const previous = storedAvatar(target)
		const env = yield* Bindings
		if (previous) yield* Effect.promise(() => env.FILES.delete(previous))
	})

const editUser = (target: UserRow, update: UserUpdate) =>
	Effect.gen(function* () {
		const username = update.username ?? target.username
		const existing = yield* findUser(username)
		if (existing && existing.id !== target.id)
			return yield* refuse('username_taken', 'Username is already taken on Modrinth.')
		const db = yield* Db
		yield* db.run(
			'UPDATE users SET username = ?, bio = ?, allow_friend_requests = ? WHERE id = ?',
			username,
			update.bio === undefined ? target.bio : update.bio,
			update.allow_friend_requests === undefined
				? target.allow_friend_requests
				: Number(update.allow_friend_requests),
			target.id,
		)
	})

/**
 * The owner deletes the account. D1 cascades to its shared instances, Cores and their rows; their
 * manifests and icons, and the avatar, are R2 objects deleted here.
 */
const deleteUser = (target: UserRow) =>
	Effect.gen(function* () {
		const db = yield* Db
		const env = yield* Bindings
		const instances = yield* db.all<{ id: string }>(
			'SELECT id FROM shared_instances WHERE owner_id = ?',
			target.id,
		)
		yield* db.run('DELETE FROM users WHERE id = ?', target.id)
		yield* Effect.promise(() => env.FRIENDS.getByName(target.id).revalidateSessions())
		// Listed rather than read from the row: overlapping uploads can each leave an image behind.
		const avatars = yield* Effect.promise(() => env.FILES.list({ prefix: `avatars/${target.id}/` }))
		if (avatars.objects.length)
			yield* Effect.promise(() => env.FILES.delete(avatars.objects.map((object) => object.key)))
		yield* Effect.forEach(instances, (instance) => sweepFiles(instance.id), { discard: true })
	})

/** The caller's notifications among `ids`, newest first. */
const notifications = (userId: string, ids: readonly string[]) =>
	Effect.gen(function* () {
		if (!ids.length) return []
		const db = yield* Db
		const rows = yield* db.all<NotificationRow>(
			`SELECT * FROM notifications WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')}) ORDER BY created DESC`,
			userId,
			...ids,
		)
		return rows.map(notificationResponse)
	})

/** Marks the caller's notifications among `ids` read, or deletes them. */
const changeNotifications = (ids: readonly string[], change: 'read' | 'delete') =>
	Effect.gen(function* () {
		if (!ids.length) return
		const user = yield* CurrentUser
		const db = yield* Db
		const statement =
			change === 'read' ? 'UPDATE notifications SET read = 1' : 'DELETE FROM notifications'
		yield* db.run(
			`${statement} WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')})`,
			user.id,
			...ids,
		)
	})

// These accounts have no ownership in Modrinth's separate public-content database.
const noContent = ({ id }: UserRef) => Effect.as(requireTarget(id), [])
export const listUserProjects = noContent
export const listUserOrganizations = noContent
export const listUserCollections = noContent
export const listFollowedProjects = ({ id }: UserRef) => Effect.as(ownTarget(id), [])
export const listAllProjects = ({ id }: UserRef) =>
	Effect.as(ownTarget(id), { projects: [], organizations: {} })

export const socialHandlers = {
	SearchUsers: ({ query }) =>
		Effect.gen(function* () {
			const trimmed = query.trim()
			if (!trimmed || trimmed.length > 39) return []
			const db = yield* Db
			return yield* db.all<{ id: string; username: string; avatar_url: string | null }>(
				"SELECT id,username,avatar_url FROM users WHERE username LIKE ? ESCAPE '\\' ORDER BY username LIMIT 20",
				trimmed.replace(/[\\%_]/g, '\\$&') + '%',
			)
		}),
	GetUsers: ({ ids }, { headers }) =>
		Effect.gen(function* () {
			const list = yield* idList(ids)
			if (!list.length) return []
			const viewer = yield* viewerOf(headers)
			const db = yield* Db
			// Each App asks for every user it shows here, so this is one query whatever the count.
			const users = yield* db.all<UserRow>(
				'SELECT * FROM users WHERE id IN (SELECT value FROM json_each(?1)) OR username IN (SELECT value FROM json_each(?1))',
				JSON.stringify(list),
			)
			return yield* Effect.forEach(users, (user) => visibleUser(viewer, user), {
				concurrency: 'unbounded',
			})
		}),
	ListFriends: () =>
		Effect.gen(function* () {
			const user = yield* CurrentUser
			const db = yield* Db
			const rows = yield* db.all<FriendRow>(
				'SELECT * FROM friends WHERE user_id = ? OR friend_id = ? ORDER BY created',
				user.id,
				user.id,
			)
			return rows.map(friendResponse)
		}),
	ListFriendStatuses: () => Effect.flatMap(CurrentUser, (user) => friendsStatuses(user.id)),
	AddFriend: ({ id }) =>
		Effect.gen(function* () {
			const user = yield* CurrentUser
			yield* addFriend(user, yield* requireTarget(id))
		}),
	RemoveFriend: ({ id }) =>
		Effect.gen(function* () {
			const user = yield* CurrentUser
			const target = yield* requireTarget(id)
			const db = yield* Db
			const deleted = yield* db.run(
				'DELETE FROM friends WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)',
				user.id,
				target.id,
				target.id,
				user.id,
			)
			if (deleted.changes) yield* unfriended(user.id, target.id)
		}),
	ListBlocks: () =>
		Effect.gen(function* () {
			const user = yield* CurrentUser
			const db = yield* Db
			const rows = yield* db.all<{ blocked_id: string }>(
				'SELECT blocked_id FROM blocks WHERE user_id = ?',
				user.id,
			)
			return rows.map((row) => row.blocked_id)
		}),
	BlockUser: ({ id }) =>
		Effect.gen(function* () {
			const { user, target } = yield* blockTarget(id)
			const db = yield* Db
			const [, unfriend] = yield* db.batch([
				db.prepare(
					'INSERT OR IGNORE INTO blocks (user_id,blocked_id) VALUES (?,?)',
					user.id,
					target.id,
				),
				db.prepare(
					'DELETE FROM friends WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)',
					user.id,
					target.id,
					target.id,
					user.id,
				),
			])
			if (unfriend?.meta.changes) yield* unfriended(user.id, target.id)
		}),
	UnblockUser: ({ id }) =>
		Effect.gen(function* () {
			const { user, target } = yield* blockTarget(id)
			const db = yield* Db
			yield* db.run('DELETE FROM blocks WHERE user_id = ? AND blocked_id = ?', user.id, target.id)
		}),
	GetUser: ({ id }, { headers }) =>
		Effect.gen(function* () {
			const target = yield* requireTarget(id)
			return yield* visibleUser(yield* viewerOf(headers), target)
		}),
	EditUser: ({ id, ...update }) =>
		Effect.flatMap(ownTarget(id), (target) => editUser(target, update)),
	DeleteUser: ({ id }) => Effect.flatMap(ownTarget(id), deleteUser),
	GetPreferences: ({ id }) => Effect.map(ownTarget(id), preferences),
	EditPreferences: ({ id, ...update }) =>
		Effect.gen(function* () {
			const target = yield* ownTarget(id)
			const next = patchPreferences(target, update)
			const db = yield* Db
			yield* db.run(
				'UPDATE users SET preferences = ?, allow_friend_requests = ? WHERE id = ?',
				JSON.stringify(next),
				next.social.friend_privacy === 'none' ? 0 : 1,
				target.id,
			)
			return next
		}),
	ChangeAvatar: ({ id, ext, image }) =>
		Effect.gen(function* () {
			const target = yield* ownTarget(id)
			if (!image.length || image.length > USER_ICON_BYTES)
				return yield* invalid('Icons must be smaller than 512KiB')
			const format = ext.toLowerCase()
			const type = Object.hasOwn(ICON_TYPES, format) && ICON_TYPES[format]
			if (!type) return yield* invalid('Unsupported image format')
			if (imageType(image) !== type) return yield* invalid('Invalid image')
			const env = yield* Bindings
			const revision = randomId()
			yield* Effect.promise(() =>
				env.FILES.put(avatarKey(target.id, revision), image, {
					httpMetadata: { contentType: type },
				}),
			)
			yield* setAvatar(target, `${yield* Origin}/avatars/${target.id}/${revision}`)
		}),
	RemoveAvatar: ({ id }) => Effect.flatMap(ownTarget(id), (target) => setAvatar(target, null)),
	ListUserNotifications: ({ id }) =>
		Effect.gen(function* () {
			const target = yield* ownTarget(id)
			const db = yield* Db
			const rows = yield* db.all<NotificationRow>(
				'SELECT * FROM notifications WHERE user_id = ? ORDER BY created DESC',
				target.id,
			)
			return rows.map(notificationResponse)
		}),
	GetNotification: ({ id }) =>
		Effect.gen(function* () {
			const [notification] = yield* notifications((yield* CurrentUser).id, [id])
			if (!notification) return yield* notFound()
			return notification
		}),
	ReadNotification: ({ id }) => changeNotifications([id], 'read'),
	DeleteNotification: ({ id }) => changeNotifications([id], 'delete'),
	GetNotifications: ({ ids }) =>
		Effect.gen(function* () {
			const user = yield* CurrentUser
			return yield* notifications(user.id, yield* idList(ids))
		}),
	ReadNotifications: ({ ids }) =>
		Effect.flatMap(idList(ids), (list) => changeNotifications(list, 'read')),
	DeleteNotifications: ({ ids }) =>
		Effect.flatMap(idList(ids), (list) => changeNotifications(list, 'delete')),
} satisfies Handlers
