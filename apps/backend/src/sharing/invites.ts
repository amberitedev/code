import { D1Client } from '@effect/sql-d1/D1Client'
import { idList } from '../common/json'
import { SqlSchema, Statement } from 'effect/sql'
import {
	CurrentAccount,
	Forbidden,
	type InstanceUser,
	InvalidInput,
	type Invite,
	InviteLink,
	type InviteUser,
	type NewInviteLink,
	NotFound,
} from '@amberite/contracts/backend'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { randomChars } from '../common/crypto'
import { inIso } from '../common/time'

import {
	type NotificationRow,
	notifyMembers,
	notifyUsers,
	pushNotification,
} from '../common/notifications'
import { all, first, run } from '../common/services'
import { playersChanged } from '../cores/link'
import type { Handlers } from '../served'
import { invitableUsers } from '../social/preferences'
import {
	type InstanceRow,
	LIVE_SERVER,
	PLAYERS,
	iconConfig,
	instance,
	joinedMember,
	member,
	now,
	owned,
	owner,
	readable,
	revokedForbidden,
	sharer,
} from './access'
import { type HostedServerRow, coresFollowing, dropServers } from './servers'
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

const inviteInvalid = (message: string) => new InvalidInput({ message })

/**
 * Of `ids`, the users `senderId` may invite, and the rest as `failed`. The sender is neither:
 * inviting yourself does nothing.
 */
export const inviteesOf = Effect.fn('sharing.invites.inviteesOf')(function* (
	senderId: string,
	ids: readonly string[],
) {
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
export const notifyReadyInvites = Effect.fn('sharing.invites.notifyReadyInvites')(function* (
	id: string,
) {
	const sql = yield* D1Client
	const ready =
		yield* first`SELECT 1 FROM shared_instance_versions WHERE instance_id = ${id} AND ready = 1 LIMIT 1`
	if (!ready) return
	// Gone when the share was deleted in between: nobody is left to tell.
	const item = yield* first<InstanceRow>`SELECT * FROM shared_instances WHERE id = ${id}`
	if (!item) return
	const body = (name: Statement.Fragment, by: Statement.Fragment) =>
		sql`json_object('type','shared_instance_invite','shared_instance_id',${id},'shared_instance_name',${name},'shared_instance_icon',${item.icon},'shared_instance_icon_config',json(${item.icon_config}),'invited_by',${by},'invited_by_username',(SELECT username FROM users WHERE id = ${by}),'invited_by_avatar_url',(SELECT avatar_url FROM users WHERE id = ${by}))`
	const pendingMembers = sql`instance_id = ${id} AND joined_at IS NULL AND notified = 0`
	const pendingPlayers = sql`s.instance_id = ${id} AND p.joined_at IS NULL AND p.notified = 0`
	const players = Statement.literal(PLAYERS)
	const [members, invitedPlayers] = yield* Effect.orDie(
		sql.batch([
			sql<NotificationRow>`INSERT INTO notifications (id,user_id,body,created) SELECT lower(hex(randomblob(8))),user_id,${body(sql`${item.name}`, sql`${item.owner_id}`)},${now()} FROM shared_instance_users WHERE ${pendingMembers} RETURNING *`,
			sql<NotificationRow>`INSERT INTO notifications (id,user_id,body,created) SELECT lower(hex(randomblob(8))),p.user_id,${body(sql.literal('s.name'), sql.literal('c.owner_id'))},${now()} FROM ${players} JOIN cores c ON c.id = p.core_id WHERE ${pendingPlayers} RETURNING *`,
			sql`UPDATE shared_instance_users SET notified = 1 WHERE ${pendingMembers}`,
			sql`UPDATE hosted_server_players SET notified = 1 WHERE (core_id, server_id, user_id) IN (SELECT p.core_id, p.server_id, p.user_id FROM ${players} WHERE ${pendingPlayers})`,
		]),
	)
	yield* Effect.forEach([...members, ...invitedPlayers], pushNotification, {
		concurrency: 'unbounded',
		discard: true,
	})
})

/** Marks read the user's invites to the share, which the App replays at sign-in while unread. */
const readInvites = (id: string, user: string) =>
	Effect.map(
		D1Client,
		(sql) =>
			sql`UPDATE notifications SET read = 1 WHERE user_id = ${user} AND read = 0 AND json_extract(body,'$.type') = 'shared_instance_invite' AND json_extract(body,'$.shared_instance_id') = ${id}`,
	)

// Invite links carry this code, so it is short: 12 characters from a 32-character alphabet (60 bits).
// The look-alike characters i, l, o and 0 are left out so a code can be read aloud or typed.
const INVITE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz123456789'

const inviteCode = randomChars(INVITE_ALPHABET, 12)

/** A share's own links that still work, soonest to expire first. */
const shareLinks = SqlSchema.findAll({
	Request: Schema.String,
	Result: InviteLink,
	execute: (id) =>
		Effect.flatMap(
			D1Client,
			(sql) =>
				sql`SELECT id,expiration,max_uses AS maxUses,uses FROM shared_instance_invites WHERE instance_id = ${id} AND server_id IS NULL AND expiration > ${now()} ORDER BY expiration`,
		),
})

/** Marks a share installed once someone other than the owner joins it. Leaving never clears it. */
const installedOnce = Effect.fn('sharing.invites.installedOnce')(function* (
	item: InstanceRow,
	userId: string,
) {
	if (item.installed_once || userId === item.owner_id) return
	yield* run`UPDATE shared_instances SET installed_once = 1 WHERE id = ${item.id}`
})

const usableLink = Effect.fn('sharing.invites.usableLink')(function* (id: string) {
	const link =
		yield* first<InviteRow>`SELECT * FROM shared_instance_invites WHERE id = ${id} AND expiration > ${now()} AND (max_uses = 0 OR uses < max_uses)`
	if (!link) return yield* inviteInvalid('Invite is invalid or expired')
	return link
})

/**
 * What the link shares, shown before accepting. With `version` it adds the latest ready
 * version for the install preview, without file keys or pool access, which only members get. It
 * has no version while none is ready or the instance is quarantined.
 */
const previewInvite = Effect.fn('sharing.invites.previewInvite')(
	function* (id: string, withVersion: boolean) {
		const link = yield* usableLink(id)
		const item = yield* instance(link.instance_id)
		const ready =
			yield* first<VersionRow>`SELECT * FROM shared_instance_versions WHERE instance_id = ${item.id} AND ready = 1 ORDER BY version DESC LIMIT 1`
		const manifest = ready ? yield* readManifest(ready) : undefined
		// A server's link invites to the server, by its Core's owner: it shows nothing of the
		// instance's members, whom players never see.
		const server = link.server_id
			? yield* first<{
					name: string
					owner_id: string
				}>`SELECT s.name, c.owner_id FROM hosted_servers s JOIN cores c ON c.id = s.core_id WHERE s.core_id = ${link.core_id} AND s.server_id = ${link.server_id}`
			: null
		if (link.server_id && !server) return yield* NotFound.of('invite')
		const manager = yield* first<{
			id: string
			username: string
			avatar_url: string | null
		}>`SELECT id,username,avatar_url FROM users WHERE id = ${server?.owner_id ?? item.owner_id}`
		const users = server
			? []
			: yield* all<InviteUser>`SELECT u.id,u.username AS name,u.avatar_url AS avatar,m.joined_at AS joinedAt FROM shared_instance_users m JOIN users u ON u.id = m.user_id WHERE m.instance_id = ${item.id}`
		return {
			instanceId: item.id,
			instanceName: server?.name ?? item.name,
			instanceIcon: item.icon,
			instanceIconConfig: iconConfig(item),
			gameVersion: manifest?.content.gameVersion ?? '',
			loaderVersion: manifest?.content.loaderVersion ?? '',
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
			instanceUsers: users,
			...(withVersion && !item.quarantine && ready && manifest
				? {
						version: {
							manifest: {
								...manifest,
								externalFiles: manifest.externalFiles.map(({ key: _key, ...file }) => file),
							},
							version: ready.version,
							ready: true,
						},
					}
				: {}),
		} satisfies Invite
	},
	Effect.catchTags({ InvalidInput: () => Effect.fail(NotFound.of('inviteGone')) }),
)

/**
 * A new invite link to the share `instanceId`, or with `server`, to be a player of that server.
 * The share's expired links go in the same write: nothing reads them, and making a link is the
 * only way to add more.
 */
export const createLink = Effect.fn('sharing.invites.createLink')(function* (
	link: NewInviteLink,
	instanceId: string,
	server?: HostedServerRow,
) {
	const sql = yield* D1Client
	const id = yield* inviteCode
	const maxAge = link.maxAge ?? 604800
	const expiration = yield* inIso((maxAge === 0 ? 31536000 : maxAge) * 1000)
	yield* Effect.orDie(
		sql.batch([
			sql`DELETE FROM shared_instance_invites WHERE instance_id = ${instanceId} AND expiration <= ${now()}`,
			sql`INSERT INTO shared_instance_invites (id,instance_id,expiration,max_uses,core_id,server_id) VALUES (${id},${instanceId},${expiration},${link.maxUses ?? 0},${server?.core_id ?? null},${server?.server_id ?? null})`,
		]),
	)
	return { id }
})

/** Anyone may preview an invite, signed in or not. */
export const publicInviteHandlers = {
	GetInvite: ({ id, version }) => previewInvite(id, version === true),
} satisfies Handlers

export const memberHandlers = {
	ListInstanceUsers: Effect.fn('sharing.invites.ListInstanceUsers')(function* ({ id }) {
		const user = yield* sharer
		const item = yield* readable(id, user.id)
		// Players get the content, not the list of who the instance is shared with.
		if (!(yield* joinedMember(item, user.id))) return yield* Forbidden.of('membersOnly')
		const users =
			yield* all<InstanceUser>`SELECT user_id AS id,joined_at AS joinedAt,join_type AS joinType,last_played AS lastPlayed FROM shared_instance_users WHERE instance_id = ${item.id}`
		const tokens = yield* first<{
			count: number
		}>`SELECT COUNT(*) AS count FROM shared_instance_invites WHERE instance_id = ${item.id} AND server_id IS NULL AND expiration > ${now()} AND (max_uses = 0 OR uses < max_uses)`
		return { users, tokens: tokens?.count ?? 0 }
	}),
	InviteInstanceUsers: Effect.fn('sharing.invites.InviteInstanceUsers')(function* ({
		id,
		userIds,
	}) {
		const user = yield* sharer
		const item = yield* owned(id, user.id)
		// Everyone who accepts sharing invitations is invited; the rest come back in `failed`.
		const { allowed, failed } = yield* inviteesOf(user.id, userIds)
		if (allowed.length)
			yield* run`INSERT OR IGNORE INTO shared_instance_users (instance_id,user_id,join_type) SELECT ${item.id}, value, 'invite' FROM json_each(${idList(allowed)})`
		yield* notifyReadyInvites(item.id)
		yield* notifyMembers(item.id, 'users', user.id)
		return { failed }
	}),
	RemoveInstanceUsers: Effect.fn('sharing.invites.RemoveInstanceUsers')(function* ({
		id,
		userIds,
	}) {
		const user = yield* sharer
		const sql = yield* D1Client
		const item = yield* readable(id, user.id).pipe(
			Effect.catchTags({ NotMember: revokedForbidden }),
		)
		const ids = [...new Set(userIds)]
		if (ids.some((other) => other !== user.id)) yield* owner(item, user.id)
		if (ids.includes(item.owner_id)) return yield* Forbidden.of('ownerCannotLeave')
		if (!ids.length) return
		const cores = yield* coresFollowing([item.id])
		yield* Effect.orDie(
			sql.batch([
				sql`DELETE FROM shared_instance_users WHERE instance_id = ${item.id} AND user_id IN (SELECT value FROM json_each(${idList(ids)}))`,
				// Leaving a share a player reads also leaves the servers it came through.
				...(ids.includes(user.id)
					? [
							sql`DELETE FROM hosted_server_players WHERE user_id = ${user.id} AND (core_id, server_id) IN (SELECT core_id, server_id FROM hosted_servers WHERE instance_id = ${item.id})`,
						]
					: []),
				// A member who leaves or is kicked can no longer pass the share on through their servers.
				...(yield* dropServers(item.id, ids)),
			]),
		)
		yield* playersChanged(cores)
		yield* notifyMembers(item.id, 'users', user.id)
		yield* notifyUsers(
			ids.filter((other) => other !== user.id),
			item.id,
			'users',
		)
	}),
	// A server's links are listed with its players.
	ListInvites: Effect.fn('sharing.invites.ListInvites')(function* ({ id }) {
		const user = yield* sharer
		yield* owner(yield* instance(id), user.id)
		return yield* Effect.orDie(shareLinks(id))
	}),
	CreateInvite: Effect.fn('sharing.invites.CreateInvite')(function* ({ id, ...link }) {
		const user = yield* sharer
		yield* owner(yield* instance(id), user.id)
		return yield* createLink(link, id)
	}),
	// The invite to the share may have come as a member or as a player of a server following it;
	// accepting or declining answers every pending one.
	AcceptPendingInvite: Effect.fn('sharing.invites.AcceptPendingInvite')(function* ({ id }) {
		const user = yield* sharer
		const sql = yield* D1Client
		const item = yield* instance(id)
		const [members, players] = yield* Effect.orDie(
			sql.batch([
				sql`UPDATE shared_instance_users SET joined_at = COALESCE(joined_at,${now()}) WHERE instance_id = ${item.id} AND user_id = ${user.id} RETURNING 1`,
				sql`UPDATE hosted_server_players SET joined_at = COALESCE(joined_at,${now()}) WHERE user_id = ${user.id} AND (core_id, server_id) IN (SELECT core_id, server_id FROM hosted_servers WHERE instance_id = ${item.id}) RETURNING 1`,
				yield* readInvites(item.id, user.id),
			]),
		)
		if (!members.length && !players.length) return yield* NotFound.of('pendingInvite')
		yield* installedOnce(item, user.id)
		yield* notifyMembers(item.id, 'users', user.id)
	}),
	// Declining is open to an account barred from sharing: it only takes the invite back.
	DeclinePendingInvite: Effect.fn('sharing.invites.DeclinePendingInvite')(function* ({ id }) {
		const user = yield* CurrentAccount
		const sql = yield* D1Client
		const item = yield* instance(id)
		const [members, players] = yield* Effect.orDie(
			sql.batch([
				sql`DELETE FROM shared_instance_users WHERE instance_id = ${item.id} AND user_id = ${user.id} AND joined_at IS NULL RETURNING 1`,
				sql<{
					core_id: string
				}>`DELETE FROM hosted_server_players WHERE user_id = ${user.id} AND joined_at IS NULL AND (core_id, server_id) IN (SELECT core_id, server_id FROM hosted_servers WHERE instance_id = ${item.id}) RETURNING core_id`,
				yield* readInvites(item.id, user.id),
			]),
		)
		if (members.length || players.length) yield* notifyMembers(item.id, 'users', user.id)
		yield* playersChanged(players.map(({ core_id }) => core_id))
	}),
	AcceptInvite: Effect.fn('sharing.invites.AcceptInvite')(function* ({ id, inviteId }) {
		const user = yield* sharer
		const sql = yield* D1Client
		const item = yield* instance(id)
		const link =
			yield* first<InviteRow>`SELECT * FROM shared_instance_invites WHERE id = ${inviteId}`
		// A server's link makes them a player of that server; any other makes them a member.
		const joined = link?.server_id
			? yield* first<{
					joined_at: string | null
				}>`SELECT joined_at FROM hosted_server_players WHERE core_id = ${link.core_id} AND server_id = ${link.server_id} AND user_id = ${user.id}`
			: yield* first<{
					joined_at: string | null
				}>`SELECT joined_at FROM shared_instance_users WHERE instance_id = ${item.id} AND user_id = ${user.id}`
		if (joined?.joined_at) return
		const usable = yield* usableLink(inviteId)
		if (usable.instance_id !== item.id) return yield* inviteInvalid('Invite was not found')
		yield* Effect.orDie(
			sql.batch([
				usable.server_id
					? sql`INSERT INTO hosted_server_players (core_id,server_id,user_id,joined_at,join_type) SELECT l.core_id,l.server_id,${user.id},${now()},'link' FROM shared_instance_invites l JOIN hosted_servers s ON s.core_id = l.core_id AND s.server_id = l.server_id AND s.instance_id = l.instance_id WHERE ${Statement.literal(LIVE_SERVER)} AND l.id = ${inviteId} AND l.expiration > ${now()} AND (l.max_uses = 0 OR l.uses < l.max_uses) ON CONFLICT(core_id,server_id,user_id) DO UPDATE SET joined_at = excluded.joined_at,join_type = excluded.join_type`
					: sql`INSERT INTO shared_instance_users (instance_id,user_id,joined_at,join_type) SELECT instance_id,${user.id},${now()},'link' FROM shared_instance_invites WHERE id = ${inviteId} AND expiration > ${now()} AND (max_uses = 0 OR uses < max_uses) ON CONFLICT(instance_id,user_id) DO UPDATE SET joined_at = excluded.joined_at,join_type = excluded.join_type`,
				sql`UPDATE shared_instance_invites SET uses = uses + 1 WHERE id = ${inviteId} AND changes() > 0`,
				yield* readInvites(item.id, user.id),
			]),
		)
		yield* member(item, user.id).pipe(Effect.catchTags({ NotMember: revokedForbidden }))
		yield* installedOnce(item, user.id)
		if (usable.core_id) yield* playersChanged([usable.core_id])
		yield* notifyMembers(item.id, 'users', user.id)
	}),
	DeleteInvite: Effect.fn('sharing.invites.DeleteInvite')(function* ({ id, inviteId }) {
		const user = yield* sharer
		yield* owner(yield* instance(id), user.id)
		yield* run`DELETE FROM shared_instance_invites WHERE id = ${inviteId} AND instance_id = ${id}`
	}),
} satisfies Handlers
