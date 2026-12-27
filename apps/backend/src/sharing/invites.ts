import { D1Client } from '@effect/sql-d1/D1Client'
import { idList } from '../common/json'
import { Statement } from 'effect/sql'
import {
	CurrentAccount,
	Forbidden,
	InvalidInput,
	type Invite,
	type InviteUser,
	type NewInviteLink,
	NotFound,
} from '@amberite/contracts/backend'
import * as Effect from 'effect/Effect'
import { attach } from '../common/attachments'
import { randomChars } from '../common/crypto'
import { inIso } from '../common/time'

import {
	type NotificationRow,
	type OnlineRow,
	notifyMembers,
	onlineMembers,
	pushNotifications,
	tellMembers,
	tellRemoved,
} from '../common/notifications'
import { first, run } from '../common/services'
import { playersChanged } from '../cores/link'
import type { Handlers } from '../served'
import { invitableUsers } from '../social/preferences'
import { accountChanged } from '../social/socket'
import {
	type InstanceRow,
	LIVE_SERVER,
	PLAYERS,
	iconConfig,
	instance,
	now,
	owned,
	owner,
	readable,
	revokedForbidden,
	sharer,
} from './access'
import { type VersionRow, previewOf } from './pool'
import { readShare, shareFrom, shareReads, shareUsers, userReads, usersFrom } from './read'
import { type HostedServerRow, dropServers } from './servers'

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
 * Once the share has a ready version, stores a notification for every pending member and player not
 * yet told that they are invited, in one transaction with the flag that marks them told, so
 * concurrent calls store each once. A player is invited to the server, by its Core's owner, under
 * its name. `tellInvited` sends what these answer.
 */
export const readyInvites = (sql: D1Client, id: string) => {
	const body = (name: string, by: string) =>
		sql`json_object('type','shared_instance_invite','shared_instance_id',i.id,'shared_instance_name',${sql.literal(name)},'shared_instance_icon',i.icon,'shared_instance_icon_config',json(i.icon_config),'invited_by',${sql.literal(by)},'invited_by_username',(SELECT username FROM users WHERE id = ${sql.literal(by)}),'invited_by_display_name',(SELECT display_name FROM users WHERE id = ${sql.literal(by)}),'invited_by_avatar_url',(SELECT avatar_url FROM users WHERE id = ${sql.literal(by)}))`
	const ready = sql`EXISTS (SELECT 1 FROM shared_instance_versions WHERE instance_id = ${id} AND ready = 1)`
	const pendingMembers = sql`instance_id = ${id} AND joined_at IS NULL AND notified = 0 AND ${ready}`
	const pendingPlayers = sql`s.instance_id = ${id} AND p.joined_at IS NULL AND p.notified = 0 AND ${ready}`
	const players = Statement.literal(PLAYERS)
	const online = sql`SELECT user_id FROM online_accounts WHERE user_id IN`
	return [
		sql<OnlineRow>`${online} (SELECT user_id FROM shared_instance_users WHERE ${pendingMembers} UNION SELECT p.user_id FROM ${players} WHERE ${pendingPlayers})`,
		sql<NotificationRow>`INSERT INTO notifications (id,user_id,body,created) SELECT lower(hex(randomblob(8))),m.user_id,${body('i.name', 'i.owner_id')},${now()} FROM shared_instance_users m JOIN shared_instances i ON i.id = m.instance_id WHERE ${pendingMembers} RETURNING *`,
		sql<NotificationRow>`INSERT INTO notifications (id,user_id,body,created) SELECT lower(hex(randomblob(8))),p.user_id,${body('s.name', 'c.owner_id')},${now()} FROM ${players} JOIN cores c ON c.id = p.core_id JOIN shared_instances i ON i.id = s.instance_id WHERE ${pendingPlayers} RETURNING *`,
		sql`UPDATE shared_instance_users SET notified = 1 WHERE ${pendingMembers}`,
		sql`UPDATE hosted_server_players SET notified = 1 WHERE (core_id, server_id, user_id) IN (SELECT p.core_id, p.server_id, p.user_id FROM ${players} WHERE ${pendingPlayers})`,
	] as const
}

export const tellInvited = (
	online: readonly OnlineRow[],
	...invited: readonly (readonly NotificationRow[])[]
) => {
	const told = new Set(online.map((row) => row.user_id))
	return pushNotifications(invited.flat().filter((row) => told.has(row.user_id)))
}

/** {@link readyInvites}, sent. */
export const notifyReadyInvites = Effect.fn('sharing.invites.notifyReadyInvites')(function* (
	id: string,
) {
	const sql = yield* D1Client
	const [online, members, players] = yield* Effect.orDie(sql.batch(readyInvites(sql, id)))
	yield* tellInvited(online, members, players)
})

/** Marks read the user's invites to the share, which the App replays at sign-in while unread. */
const readInvites = (sql: D1Client, id: string, user: string) =>
	sql`UPDATE notifications SET read = 1 WHERE user_id = ${user} AND read = 0 AND json_extract(body,'$.type') = 'shared_instance_invite' AND json_extract(body,'$.shared_instance_id') = ${id}`

// Invite links carry this code, so it is short: 12 characters from a 32-character alphabet (60 bits).
// The look-alike characters i, l, o and 0 are left out so a code can be read aloud or typed.
const INVITE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz123456789'

const inviteCode = randomChars(INVITE_ALPHABET, 12)

const usableLink = (link: InviteRow | null | undefined) =>
	link && link.expiration > now() && (link.max_uses === 0 || link.uses < link.max_uses)
		? Effect.succeed(link)
		: inviteInvalid('Invite is invalid or expired')

/**
 * What the link shares, shown before accepting. The latest ready version's preview goes beside it:
 * no file keys or pool access, which only members get. There is none while no version is ready or
 * the instance is quarantined.
 */
const previewInvite = Effect.fn('sharing.invites.previewInvite')(
	function* (id: string) {
		const sql = yield* D1Client
		const link = yield* usableLink(
			yield* first<InviteRow>`SELECT * FROM shared_instance_invites WHERE id = ${id}`,
		)
		const share = link.instance_id
		// A server's link invites to the server, by its Core's owner: it shows nothing of the
		// instance's members, whom players never see.
		const [[item], [version], [server], [manager], users] = yield* Effect.orDie(
			sql.batch([
				sql<InstanceRow>`SELECT * FROM shared_instances WHERE id = ${share}`,
				sql<VersionRow>`SELECT * FROM shared_instance_versions WHERE instance_id = ${share} AND ready = 1 ORDER BY version DESC LIMIT 1`,
				sql<{
					name: string
				}>`SELECT name FROM hosted_servers WHERE core_id = ${link.core_id} AND server_id = ${link.server_id}`,
				sql<{
					id: string
					name: string
					avatar: string | null
				}>`SELECT id, COALESCE(display_name, username) AS name, avatar_url AS avatar FROM users WHERE id = COALESCE((SELECT owner_id FROM cores WHERE id = ${link.core_id}), (SELECT owner_id FROM shared_instances WHERE id = ${share}))`,
				sql<InviteUser>`SELECT u.id,COALESCE(u.display_name,u.username) AS name,u.avatar_url AS avatar,m.joined_at AS joinedAt FROM shared_instance_users m JOIN users u ON u.id = m.user_id WHERE m.instance_id = ${share} AND ${link.server_id} IS NULL`,
			]),
		)
		if (!item || (link.server_id && !server)) return yield* NotFound.of('invite')
		const shown = item.quarantine ? undefined : version
		if (shown) yield* attach(yield* previewOf(shown))
		return {
			instanceId: item.id,
			instanceName: server?.name ?? item.name,
			instanceIcon: item.icon,
			instanceIconConfig: iconConfig(item),
			inviter: manager ?? null,
			managers: manager ? [{ type: 'user' as const, ...manager }] : [],
			instanceUsers: users,
			version: shown?.version ?? null,
		} satisfies Invite
	},
	Effect.catchTags({ InvalidInput: () => Effect.fail(NotFound.of('inviteGone')) }),
)

/**
 * A new invite link to the share `instanceId`, or with `server`, to be a player of that server.
 * The share's expired links go in the same write, and the one it `replaces`, if that is of the same
 * share or server: nothing reads the expired ones, and making a link is the only way to add more.
 */
export const createLink = Effect.fn('sharing.invites.createLink')(function* (
	link: NewInviteLink,
	instanceId: string,
	server?: HostedServerRow,
	replaces: string | null = null,
) {
	const sql = yield* D1Client
	const id = yield* inviteCode
	const maxAge = link.maxAge ?? 604800
	const expiration = yield* inIso((maxAge === 0 ? 31536000 : maxAge) * 1000)
	yield* Effect.orDie(
		sql.batch([
			sql`DELETE FROM shared_instance_invites WHERE instance_id = ${instanceId} AND (expiration <= ${now()} OR (id = ${replaces} AND core_id IS ${server?.core_id ?? null} AND server_id IS ${server?.server_id ?? null}))`,
			sql`INSERT INTO shared_instance_invites (id,instance_id,expiration,max_uses,core_id,server_id) VALUES (${id},${instanceId},${expiration},${link.maxUses ?? 0},${server?.core_id ?? null},${server?.server_id ?? null})`,
		]),
	)
	return { id }
})

/** Anyone may preview an invite, signed in or not. */
export const publicInviteHandlers = {
	GetInvite: ({ id }) => previewInvite(id),
} satisfies Handlers

/**
 * Joins `userId` to the share `id` with two writes, in one round trip with what `GetShare` answers,
 * which this does too: `joined` says whether they did. The share's members and the caller's other
 * Apps are told, and it counts as installed once someone other than its owner is in it.
 */
const join = Effect.fn('sharing.invites.join')(function* (
	id: string,
	userId: string,
	writes: (sql: D1Client) => readonly [Statement.Statement<object>, Statement.Statement<object>],
) {
	const sql = yield* D1Client
	const [, , , , online, ...rows] = yield* Effect.orDie(
		sql.batch([
			...writes(sql),
			readInvites(sql, id, userId),
			sql`UPDATE shared_instances SET installed_once = 1 WHERE id = ${id} AND installed_once = 0 AND owner_id != ${userId} AND (EXISTS (SELECT 1 FROM shared_instance_users WHERE instance_id = ${id} AND user_id = ${userId} AND joined_at IS NOT NULL) OR EXISTS (SELECT 1 FROM ${Statement.literal(PLAYERS)} WHERE s.instance_id = ${id} AND p.user_id = ${userId} AND p.joined_at IS NOT NULL))`,
			onlineMembers(sql, id, userId),
			...shareReads(sql, id, userId),
		]),
	)
	const share = yield* shareFrom(rows, userId)
	if (share.joined)
		yield* Effect.all(
			[tellMembers(online, { id, list: 'users' }), accountChanged(userId, ['shares'])],
			{ concurrency: 'unbounded', discard: true },
		)
	return share
})

export const memberHandlers = {
	InviteInstanceUsers: Effect.fn('sharing.invites.InviteInstanceUsers')(function* ({
		id,
		userIds,
	}) {
		const user = yield* sharer
		const item = yield* owned(id, user.id)
		// Everyone who accepts sharing invitations is invited; the rest come back in `failed`.
		const { allowed, failed } = yield* inviteesOf(user.id, userIds)
		const sql = yield* D1Client
		const [, told, invited, players, , , online, users, links] = yield* Effect.orDie(
			sql.batch([
				sql`INSERT OR IGNORE INTO shared_instance_users (instance_id,user_id,join_type) SELECT ${item.id}, value, 'invite' FROM json_each(${idList(allowed)})`,
				...readyInvites(sql, item.id),
				onlineMembers(sql, item.id, user.id),
				...userReads(sql, item.id),
			]),
		)
		yield* tellInvited(told, invited, players)
		yield* tellMembers(online, { id: item.id, list: 'users' })
		return { failed, users: usersFrom(users, links, true) }
	}),
	RemoveInstanceUsers: Effect.fn('sharing.invites.RemoveInstanceUsers')(function* ({
		id,
		userIds,
	}) {
		// Leaving is open to an account barred from sharing.
		const user = yield* CurrentAccount
		const sql = yield* D1Client
		const item = yield* readable(id, user.id).pipe(
			Effect.catchTags({ NotMember: revokedForbidden }),
		)
		const ids = [...new Set(userIds)]
		if (ids.some((other) => other !== user.id)) {
			yield* sharer
			yield* owner(item, user.id)
		}
		if (ids.includes(item.owner_id)) return yield* Forbidden.of('ownerCannotLeave')
		const answer = () => (item.owner_id === user.id ? shareUsers(item.id) : Effect.succeed(null))
		if (!ids.length) return yield* answer()
		const [players, , dropped, , left = []] = yield* Effect.orDie(
			sql.batch([
				// A member who leaves or is kicked can no longer pass the share on through their servers.
				...(yield* dropServers(item.id, ids)),
				sql`DELETE FROM shared_instance_users WHERE instance_id = ${item.id} AND user_id IN (SELECT value FROM json_each(${idList(ids)}))`,
				// Leaving a share a player reads also leaves the servers it came through.
				...(ids.includes(user.id)
					? [
							sql<{
								core_id: string
							}>`DELETE FROM hosted_server_players WHERE user_id = ${user.id} AND (core_id, server_id) IN (SELECT core_id, server_id FROM hosted_servers WHERE instance_id = ${item.id}) RETURNING core_id`,
						]
					: []),
			]),
		)
		yield* playersChanged([...dropped, ...left].map(({ core_id }) => core_id))
		yield* notifyMembers({ id: item.id, list: 'users' }, user.id)
		const removed = ids.filter((other) => other !== user.id)
		yield* tellRemoved([
			...players,
			...removed.map((user_id) => ({ user_id, instance_id: item.id })),
		])
		if (ids.includes(user.id)) yield* accountChanged(user.id, ['shares'])
		return yield* answer()
	}),
	CreateInvite: Effect.fn('sharing.invites.CreateInvite')(function* ({ id, replaces, ...link }) {
		const user = yield* sharer
		yield* owned(id, user.id)
		const made = yield* createLink(link, id, undefined, replaces)
		return { ...made, users: yield* shareUsers(id) }
	}),
	// The invite to the share may have come as a member or as a player of a server following it;
	// accepting or declining answers every pending one.
	AcceptPendingInvite: Effect.fn('sharing.invites.AcceptPendingInvite')(function* ({ id }) {
		const user = yield* sharer
		const share = yield* join(id, user.id, (sql) => [
			sql`UPDATE shared_instance_users SET joined_at = COALESCE(joined_at,${now()}) WHERE instance_id = ${id} AND user_id = ${user.id}`,
			sql`UPDATE hosted_server_players SET joined_at = COALESCE(joined_at,${now()}) WHERE user_id = ${user.id} AND (core_id, server_id) IN (SELECT core_id, server_id FROM hosted_servers WHERE instance_id = ${id})`,
		]).pipe(Effect.catchTags({ NotMember: () => NotFound.of('pendingInvite') }))
		if (!share.joined) return yield* NotFound.of('pendingInvite')
		return share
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
				readInvites(sql, item.id, user.id),
			]),
		)
		yield* playersChanged(players.map(({ core_id }) => core_id))
		if (members.length || players.length)
			yield* notifyMembers({ id: item.id, list: 'users' }, user.id)
	}),
	AcceptInvite: Effect.fn('sharing.invites.AcceptInvite')(
		function* ({ id, inviteId }) {
			const user = yield* sharer
			const sql = yield* D1Client
			// A server's link makes them a player of that server; any other makes them a member.
			const [[item], [link], [member], [player]] = yield* Effect.orDie(
				sql.batch([
					sql<InstanceRow>`SELECT * FROM shared_instances WHERE id = ${id}`,
					sql<InviteRow>`SELECT * FROM shared_instance_invites WHERE id = ${inviteId}`,
					sql`SELECT 1 FROM shared_instance_users WHERE instance_id = ${id} AND user_id = ${user.id} AND joined_at IS NOT NULL`,
					sql`SELECT 1 FROM shared_instance_invites l JOIN hosted_server_players p ON p.core_id = l.core_id AND p.server_id = l.server_id WHERE l.id = ${inviteId} AND p.user_id = ${user.id} AND p.joined_at IS NOT NULL`,
				]),
			)
			if (!item) return yield* NotFound.of('share')
			if (item.owner_id === user.id || (link?.server_id ? player : member))
				return yield* readShare(id, user.id)
			const usable = yield* usableLink(link)
			if (usable.instance_id !== id) return yield* inviteInvalid('Invite was not found')
			const share = yield* join(id, user.id, (sql) => [
				usable.server_id
					? sql`INSERT INTO hosted_server_players (core_id,server_id,user_id,joined_at,join_type) SELECT l.core_id,l.server_id,${user.id},${now()},'link' FROM shared_instance_invites l JOIN hosted_servers s ON s.core_id = l.core_id AND s.server_id = l.server_id AND s.instance_id = l.instance_id WHERE ${Statement.literal(LIVE_SERVER)} AND l.id = ${inviteId} AND l.expiration > ${now()} AND (l.max_uses = 0 OR l.uses < l.max_uses) ON CONFLICT(core_id,server_id,user_id) DO UPDATE SET joined_at = excluded.joined_at,join_type = excluded.join_type`
					: sql`INSERT INTO shared_instance_users (instance_id,user_id,joined_at,join_type) SELECT instance_id,${user.id},${now()},'link' FROM shared_instance_invites WHERE id = ${inviteId} AND expiration > ${now()} AND (max_uses = 0 OR uses < max_uses) ON CONFLICT(instance_id,user_id) DO UPDATE SET joined_at = excluded.joined_at,join_type = excluded.join_type`,
				sql`UPDATE shared_instance_invites SET uses = uses + 1 WHERE id = ${inviteId} AND changes() > 0`,
			]).pipe(
				// Reading the share can still fail once they have joined, and trying again joins nobody.
				Effect.ensuring(usable.core_id ? playersChanged([usable.core_id]) : Effect.void),
			)
			// The link ran out in between.
			if (!share.joined) return yield* Forbidden.of('accessRevoked')
			return share
		},
		Effect.catchTags({ NotMember: revokedForbidden }),
	),
	DeleteInvite: Effect.fn('sharing.invites.DeleteInvite')(function* ({ id, inviteId }) {
		const user = yield* sharer
		yield* owned(id, user.id)
		yield* run`DELETE FROM shared_instance_invites WHERE id = ${inviteId} AND instance_id = ${id}`
		return yield* shareUsers(id)
	}),
} satisfies Handlers
