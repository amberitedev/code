import type {
	CreatedId,
	InstanceUser,
	Invite,
	InviteLink,
	InviteUser,
	NewInviteLink,
} from '@amberite/contracts/schema/backend'
import { Effect } from 'effect'

import { invalid, refuse } from '../common/failure'
import {
	type NotificationRow,
	notificationResponse,
	notifyMembers,
	notifyUsers,
} from '../common/notifications'
import { Db } from '../common/services'
import type { Handlers } from '../served'
import { invitableUsers } from '../social/preferences'
import { notifyUser } from '../social/socket'
import {
	type InstanceRow,
	LIVE_SERVER,
	PLAYERS,
	iconConfig,
	instance,
	joinedMember,
	member,
	now,
	owner,
	readable,
	sharer,
} from './access'
import { type HostedServerRow, dropServers } from './servers'
import { type VersionRow, readManifest } from './versions'

// Who a share is given to: its members, invited by name or by link, and the invitations they
// answer. A server's players are invited in `servers.ts`, through the same links and notifications.

type InviteRow = {
	id: string
	instance_id: string
	expiration: string
	max_uses: number
	uses: number
	/** Set on a server's link, which makes whoever opens it a player of that server. */
	core_id: string | null
	server_id: string | null
}

const inviteInvalid = (description: string) => refuse('invite_invalid', description)

/**
 * Of `ids`, the users `senderId` may invite, and the rest as `failed`. The sender is neither:
 * inviting yourself does nothing.
 */
export const inviteesOf = (senderId: string, ids: readonly string[]) =>
	Effect.gen(function* () {
		const others = [...new Set(ids)].filter((id) => id !== senderId)
		const allowed = yield* invitableUsers(senderId, others)
		return { allowed: [...allowed], failed: others.filter((id) => !allowed.has(id)) }
	})

/**
 * Once the share has a ready version, tells every pending member and player not yet told that
 * they are invited. Each notification is written with the flag that marks its invite told, in one
 * transaction, so a concurrent call sends each only once. A player is invited to the server, by
 * its Core's owner, under the server's name.
 */
export const notifyReadyInvites = (id: string) =>
	Effect.gen(function* () {
		const db = yield* Db
		const ready = yield* db.first(
			'SELECT 1 FROM shared_instance_versions WHERE instance_id = ? AND ready = 1 LIMIT 1',
			id,
		)
		if (!ready) return
		const item = yield* instance(id)
		const body = (name: string, by: string) =>
			`json_object('type','shared_instance_invite','shared_instance_id',?1,'shared_instance_name',${name},'shared_instance_icon',?2,'shared_instance_icon_config',json(?3),'invited_by',${by})`
		const pendingMembers = 'instance_id = ?1 AND joined_at IS NULL AND notified = 0'
		const pendingPlayers = 's.instance_id = ?1 AND p.joined_at IS NULL AND p.notified = 0'
		const insert = (columns: string, from: string) =>
			`INSERT INTO notifications (id,user_id,body,created) SELECT lower(hex(randomblob(8))),${columns},?4 FROM ${from} RETURNING *`
		const [members, players] = yield* db.batch<NotificationRow>([
			db.prepare(
				insert(`user_id,${body('?5', '?6')}`, `shared_instance_users WHERE ${pendingMembers}`),
				id,
				item.icon,
				item.icon_config,
				now(),
				item.name,
				item.owner_id,
			),
			db.prepare(
				insert(
					`p.user_id,${body('s.name', 'c.owner_id')}`,
					`${PLAYERS} JOIN cores c ON c.id = p.core_id WHERE ${pendingPlayers}`,
				),
				id,
				item.icon,
				item.icon_config,
				now(),
			),
			db.prepare(`UPDATE shared_instance_users SET notified = 1 WHERE ${pendingMembers}`, id),
			db.prepare(
				`UPDATE hosted_server_players SET notified = 1 WHERE (core_id, server_id, user_id) IN (SELECT p.core_id, p.server_id, p.user_id FROM ${PLAYERS} WHERE ${pendingPlayers})`,
				id,
			),
		])
		yield* Effect.forEach(
			[...(members?.results ?? []), ...(players?.results ?? [])],
			(row) => Effect.exit(notifyUser(row.user_id, notificationResponse(row))),
			{ concurrency: 'unbounded', discard: true },
		)
	})

/** Marks read the user's invites to the share, which the App replays at sign-in while unread. */
const readInvites = (id: string, user: string) =>
	Effect.map(Db, (db) =>
		db.prepare(
			"UPDATE notifications SET read = 1 WHERE user_id = ? AND read = 0 AND json_extract(body,'$.type') = 'shared_instance_invite' AND json_extract(body,'$.shared_instance_id') = ?",
			user,
			id,
		),
	)

// Invite links carry this code, so it is short: 12 characters from a 32-character alphabet (60 bits).
// The look-alike characters i, l, o and 0 are left out so a code can be read aloud or typed.
const INVITE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz123456789'

function inviteCode(): string {
	return Array.from(
		crypto.getRandomValues(new Uint8Array(12)),
		(byte) => INVITE_ALPHABET[byte & 31],
	).join('')
}

/** Marks a share installed once someone other than the owner joins it. Leaving never clears it. */
const installedOnce = (item: InstanceRow, userId: string) =>
	Effect.gen(function* () {
		if (item.installed_once || userId === item.owner_id) return
		const db = yield* Db
		yield* db.run('UPDATE shared_instances SET installed_once = 1 WHERE id = ?', item.id)
	})

const usableLink = (id: string) =>
	Effect.gen(function* () {
		const db = yield* Db
		const link = yield* db.first<InviteRow>(
			'SELECT * FROM shared_instance_invites WHERE id = ? AND expiration > ? AND (max_uses = 0 OR uses < max_uses)',
			id,
			now(),
		)
		if (!link) return yield* inviteInvalid('Invite is invalid or expired')
		return link
	})

/**
 * What the link shares, shown before accepting. With `version` it adds the latest ready
 * version for the install preview, without file keys or pool access, which only members get. It
 * has no version while none is ready or the instance is quarantined.
 */
const previewInvite = (id: string, withVersion: boolean) =>
	Effect.gen(function* () {
		const db = yield* Db
		const link = yield* usableLink(id)
		const item = yield* instance(link.instance_id)
		const ready = yield* db.first<VersionRow>(
			'SELECT * FROM shared_instance_versions WHERE instance_id = ? AND ready = 1 ORDER BY version DESC LIMIT 1',
			item.id,
		)
		const manifest = ready ? yield* readManifest(ready) : undefined
		// A server's link invites to the server, by its Core's owner: it shows nothing of the
		// instance's members, whom players never see.
		const server = link.server_id
			? yield* db.first<{ name: string; owner_id: string }>(
					'SELECT s.name, c.owner_id FROM hosted_servers s JOIN cores c ON c.id = s.core_id WHERE s.core_id = ? AND s.server_id = ?',
					link.core_id,
					link.server_id,
				)
			: null
		if (link.server_id && !server) return yield* inviteInvalid('Invite was not found')
		const manager = yield* db.first<{ id: string; username: string; avatar_url: string | null }>(
			'SELECT id,username,avatar_url FROM users WHERE id = ?',
			server?.owner_id ?? item.owner_id,
		)
		const users = server
			? []
			: yield* db.all<InviteUser>(
					'SELECT u.id,u.username AS name,u.avatar_url AS avatar,m.joined_at FROM shared_instance_users m JOIN users u ON u.id = m.user_id WHERE m.instance_id = ?',
					item.id,
				)
		return {
			instance_id: item.id,
			instance_name: server?.name ?? item.name,
			instance_icon: item.icon,
			instance_icon_config: iconConfig(item),
			game_version: manifest?.game_version ?? '',
			loader_version: manifest?.loader_version ?? '',
			inviter: manager
				? { id: manager.id, name: manager.username, avatar: manager.avatar_url }
				: null,
			managers: manager
				? [
						{
							type: 'user' as const,
							id: manager.id,
							name: manager.username,
							avatar: manager.avatar_url,
						},
					]
				: [],
			instance_users: users,
			...(withVersion && !item.quarantine && ready && manifest
				? {
						version: {
							...manifest,
							external_files: manifest.external_files.map(({ key: _key, ...file }) => file),
							version: ready.version,
							ready: true,
						},
					}
				: {}),
		} satisfies Invite
	})

/**
 * A new invite link to the share `instanceId`, or with `server`, to be a player of that server.
 * The share's expired links go in the same write: nothing reads them, and making a link is the
 * only way to add more.
 */
export const createLink = (link: NewInviteLink, instanceId: string, server?: HostedServerRow) =>
	Effect.gen(function* () {
		const db = yield* Db
		const id = inviteCode()
		const maxAge = link.max_age ?? 604800
		const expiration = new Date(
			Date.now() + (maxAge === 0 ? 31536000 : maxAge) * 1000,
		).toISOString()
		yield* db.batch([
			db.prepare(
				'DELETE FROM shared_instance_invites WHERE instance_id = ? AND expiration <= ?',
				instanceId,
				now(),
			),
			db.prepare(
				'INSERT INTO shared_instance_invites (id,instance_id,expiration,max_uses,core_id,server_id) VALUES (?,?,?,?,?,?)',
				id,
				instanceId,
				expiration,
				link.max_uses ?? 0,
				server?.core_id ?? null,
				server?.server_id ?? null,
			),
		])
		return { id } satisfies CreatedId
	})

/** Anyone may preview an invite, signed in or not. */
export const publicInviteHandlers = {
	GetInvite: ({ id, version }) => previewInvite(id, version === true),
} satisfies Handlers

export const memberHandlers = {
	ListInstanceUsers: ({ id }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const db = yield* Db
			const item = yield* readable(id, user.id)
			// Players get the content, not the list of who the instance is shared with.
			if (!(yield* joinedMember(item, user.id)))
				return yield* refuse('members_only', 'Only members see who an instance is shared with')
			const users = yield* db.all<InstanceUser>(
				'SELECT user_id AS id,joined_at,join_type,last_played FROM shared_instance_users WHERE instance_id = ?',
				item.id,
			)
			const tokens = yield* db.first<{ count: number }>(
				'SELECT COUNT(*) AS count FROM shared_instance_invites WHERE instance_id = ? AND server_id IS NULL AND expiration > ? AND (max_uses = 0 OR uses < max_uses)',
				item.id,
				now(),
			)
			return { users, tokens: tokens?.count ?? 0 }
		}),
	InviteInstanceUsers: ({ id, user_ids }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const db = yield* Db
			const item = yield* readable(id, user.id)
			yield* owner(item, user.id)
			// Everyone who accepts sharing invitations is invited; the rest come back in `failed`.
			const { allowed, failed } = yield* inviteesOf(user.id, user_ids)
			if (allowed.length)
				yield* db.run(
					"INSERT OR IGNORE INTO shared_instance_users (instance_id,user_id,join_type) SELECT ?, value, 'invite' FROM json_each(?)",
					item.id,
					JSON.stringify(allowed),
				)
			yield* notifyReadyInvites(item.id)
			yield* notifyMembers(item.id, 'shared_instance_users', user.id)
			return { failed }
		}),
	RemoveInstanceUsers: ({ id, user_ids }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const db = yield* Db
			const item = yield* readable(id, user.id)
			const ids = [...new Set(user_ids)]
			if (ids.some((other) => other !== user.id)) yield* owner(item, user.id)
			if (ids.includes(item.owner_id))
				return yield* invalid('The owner cannot leave their own instance')
			if (!ids.length) return
			yield* db.batch([
				db.prepare(
					'DELETE FROM shared_instance_users WHERE instance_id = ? AND user_id IN (SELECT value FROM json_each(?))',
					item.id,
					JSON.stringify(ids),
				),
				// Leaving a share a player reads also leaves the servers it came through.
				...(ids.includes(user.id)
					? [
							db.prepare(
								'DELETE FROM hosted_server_players WHERE user_id = ?2 AND (core_id, server_id) IN (SELECT core_id, server_id FROM hosted_servers WHERE instance_id = ?1)',
								item.id,
								user.id,
							),
						]
					: []),
				// A member who leaves or is kicked can no longer pass the share on through their servers.
				...(yield* dropServers(item.id, ids)),
			])
			yield* notifyMembers(item.id, 'shared_instance_users', user.id)
			yield* notifyUsers(
				ids.filter((other) => other !== user.id),
				item.id,
				'shared_instance_users',
			)
		}),
	// A server's links are listed with its players.
	ListInvites: ({ id }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const db = yield* Db
			yield* owner(yield* instance(id), user.id)
			return yield* db.all<InviteLink>(
				'SELECT id,expiration,max_uses,uses FROM shared_instance_invites WHERE instance_id = ? AND server_id IS NULL AND expiration > ? ORDER BY expiration',
				id,
				now(),
			)
		}),
	CreateInvite: ({ id, ...link }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			yield* owner(yield* instance(id), user.id)
			return yield* createLink(link, id)
		}),
	// The invite to the share may have come as a member or as a player of a server following it;
	// accepting or declining answers every pending one.
	AcceptPendingInvite: ({ id }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const db = yield* Db
			const item = yield* instance(id)
			const [members, players] = yield* db.batch([
				db.prepare(
					'UPDATE shared_instance_users SET joined_at = COALESCE(joined_at,?1) WHERE instance_id = ?2 AND user_id = ?3',
					now(),
					item.id,
					user.id,
				),
				db.prepare(
					'UPDATE hosted_server_players SET joined_at = COALESCE(joined_at,?1) WHERE user_id = ?3 AND (core_id, server_id) IN (SELECT core_id, server_id FROM hosted_servers WHERE instance_id = ?2)',
					now(),
					item.id,
					user.id,
				),
				yield* readInvites(item.id, user.id),
			])
			if (!members?.meta.changes && !players?.meta.changes)
				return yield* refuse('invite_not_found', 'Pending invite was not found')
			yield* installedOnce(item, user.id)
			yield* notifyMembers(item.id, 'shared_instance_users', user.id)
		}),
	DeclinePendingInvite: ({ id }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const db = yield* Db
			const item = yield* instance(id)
			const [members, players] = yield* db.batch([
				db.prepare(
					'DELETE FROM shared_instance_users WHERE instance_id = ? AND user_id = ? AND joined_at IS NULL',
					item.id,
					user.id,
				),
				db.prepare(
					'DELETE FROM hosted_server_players WHERE user_id = ?2 AND joined_at IS NULL AND (core_id, server_id) IN (SELECT core_id, server_id FROM hosted_servers WHERE instance_id = ?1)',
					item.id,
					user.id,
				),
				yield* readInvites(item.id, user.id),
			])
			if (members?.meta.changes || players?.meta.changes)
				yield* notifyMembers(item.id, 'shared_instance_users', user.id)
		}),
	AcceptInvite: ({ id, invite_id }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const db = yield* Db
			const item = yield* instance(id)
			const link = yield* db.first<InviteRow>(
				'SELECT * FROM shared_instance_invites WHERE id = ?',
				invite_id,
			)
			// A server's link makes them a player of that server; any other makes them a member.
			const joined = link?.server_id
				? yield* db.first<{ joined_at: string | null }>(
						'SELECT joined_at FROM hosted_server_players WHERE core_id = ? AND server_id = ? AND user_id = ?',
						link.core_id,
						link.server_id,
						user.id,
					)
				: yield* db.first<{ joined_at: string | null }>(
						'SELECT joined_at FROM shared_instance_users WHERE instance_id = ? AND user_id = ?',
						item.id,
						user.id,
					)
			if (joined?.joined_at) return
			const usable = yield* usableLink(invite_id)
			if (usable.instance_id !== item.id) return yield* inviteInvalid('Invite was not found')
			yield* db.batch([
				usable.server_id
					? db.prepare(
							`INSERT INTO hosted_server_players (core_id,server_id,user_id,joined_at,join_type) SELECT l.core_id,l.server_id,?1,?2,'link' FROM shared_instance_invites l JOIN hosted_servers s ON s.core_id = l.core_id AND s.server_id = l.server_id AND s.instance_id = l.instance_id WHERE ${LIVE_SERVER} AND l.id = ?3 AND l.expiration > ?2 AND (l.max_uses = 0 OR l.uses < l.max_uses) ON CONFLICT(core_id,server_id,user_id) DO UPDATE SET joined_at = excluded.joined_at,join_type = excluded.join_type`,
							user.id,
							now(),
							invite_id,
						)
					: db.prepare(
							"INSERT INTO shared_instance_users (instance_id,user_id,joined_at,join_type) SELECT instance_id,?,?,'link' FROM shared_instance_invites WHERE id = ? AND expiration > ? AND (max_uses = 0 OR uses < max_uses) ON CONFLICT(instance_id,user_id) DO UPDATE SET joined_at = excluded.joined_at,join_type = excluded.join_type",
							user.id,
							now(),
							invite_id,
							now(),
						),
				db.prepare(
					'UPDATE shared_instance_invites SET uses = uses + 1 WHERE id = ? AND changes() > 0',
					invite_id,
				),
				yield* readInvites(item.id, user.id),
			])
			yield* member(item, user.id)
			yield* installedOnce(item, user.id)
			yield* notifyMembers(item.id, 'shared_instance_users', user.id)
		}),
	DeleteInvite: ({ id, invite_id }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const db = yield* Db
			yield* owner(yield* instance(id), user.id)
			yield* db.run(
				'DELETE FROM shared_instance_invites WHERE id = ? AND instance_id = ?',
				invite_id,
				id,
			)
		}),
} satisfies Handlers
