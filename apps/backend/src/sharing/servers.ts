import type { FollowedShare, InstanceUser, InviteLink } from '@amberite/contracts/schema/backend'
import { Effect } from 'effect'

import { refuse } from '../common/failure'
import { notifyMembers, notifyUsers } from '../common/notifications'
import { Db } from '../common/services'
import type { Handlers } from '../served'
import { type InstanceRow, PLAYERS, instance, now, quarantined, sharer } from './access'
import { createLink, inviteesOf, notifyReadyInvites } from './invites'

// A Core server's players: the people its Core's owner shares it with. They read the share the
// server follows without being its members, and join the game at the Core's address.

/** A Core server with players, and the share it follows. */
export type HostedServerRow = {
	core_id: string
	server_id: string
	instance_id: string
	name: string
	/** Its game port; players join it at the Core's address (`joinAddress`). */
	port: number
	/** `ip:port` the Core's router granted it on the internet, last known; see `joinAddress`. */
	outside: string | null
}

/**
 * Delete the servers of `ownerIds`' Cores that follow the share, with their players and links:
 * they lost the share, so their servers cannot pass it on. Statements for the caller's batch.
 */
export const dropServers = (instanceId: string, ownerIds: string[]) =>
	Effect.map(Db, (db) => {
		const cores =
			'core_id IN (SELECT id FROM cores WHERE owner_id IN (SELECT value FROM json_each(?2)))'
		return [
			db.prepare(
				`DELETE FROM shared_instance_invites WHERE instance_id = ?1 AND server_id IS NOT NULL AND ${cores}`,
				instanceId,
				JSON.stringify(ownerIds),
			),
			db.prepare(
				`DELETE FROM hosted_servers WHERE instance_id = ?1 AND ${cores}`,
				instanceId,
				JSON.stringify(ownerIds),
			),
		]
	})

/**
 * A Core's server was deleted or stopped following an instance (`ForgetPlayers`): its
 * players and links go, and the share's members are told. With `shareId`, only while the server
 * still follows that share, so a late call from the Core keeps the players of a share it follows
 * since.
 */
export const forgetServer = (coreId: string, serverId: string, shareId: string | null = null) =>
	Effect.gen(function* () {
		const db = yield* Db
		const server = yield* db.first<{ instance_id: string }>(
			'SELECT instance_id FROM hosted_servers WHERE core_id = ? AND server_id = ?',
			coreId,
			serverId,
		)
		if (!server || (shareId !== null && server.instance_id !== shareId)) return
		// Keyed on the share read above, so a share followed in between keeps its players and links.
		yield* db.batch(
			['shared_instance_invites', 'hosted_servers'].map((table) =>
				db.prepare(
					`DELETE FROM ${table} WHERE core_id = ? AND server_id = ? AND instance_id = ?`,
					coreId,
					serverId,
					server.instance_id,
				),
			),
		)
		yield* notifyMembers(server.instance_id, 'shared_instance_users')
	})

/**
 * Record which share a Core server follows and what it is called. The share is the server's own
 * server-first share, or one the Core's owner owns or has joined; a player cannot pass on what
 * they were given. Changing the share drops the server's players and links, as the Core does when
 * the server follows another instance: they were given the old one.
 */
const followShare = (userId: string, coreId: string, serverId: string, followed: FollowedShare) =>
	Effect.gen(function* () {
		const db = yield* Db
		const item = yield* instance(followed.instance_id)
		const own = item.core_id === coreId && item.server_id === serverId
		const joined =
			own ||
			item.owner_id === userId ||
			(yield* db.first(
				'SELECT 1 FROM shared_instance_users WHERE instance_id = ? AND user_id = ? AND joined_at IS NOT NULL',
				item.id,
				userId,
			))
		if ((item.core_id !== null && !own) || !joined)
			return yield* refuse(
				'members_only',
				'A server can only follow your own share or one you joined',
			)
		if (item.quarantine) return yield* quarantined()
		const server: HostedServerRow = {
			core_id: coreId,
			server_id: serverId,
			instance_id: item.id,
			name: followed.name,
			port: followed.port,
			outside: followed.outside
				? `${followed.outside.ip.includes(':') ? `[${followed.outside.ip}]` : followed.outside.ip}:${followed.outside.port}`
				: null,
		}
		const current = yield* db.first<{ instance_id: string }>(
			'SELECT instance_id FROM hosted_servers WHERE core_id = ? AND server_id = ?',
			coreId,
			serverId,
		)
		if (current && current.instance_id !== item.id) yield* forgetServer(coreId, serverId)
		yield* db.run(
			'INSERT INTO hosted_servers (core_id,server_id,instance_id,name,port,outside) VALUES (?,?,?,?,?,?) ON CONFLICT(core_id,server_id) DO UPDATE SET name = excluded.name, port = excluded.port, outside = COALESCE(excluded.outside, outside)',
			coreId,
			serverId,
			item.id,
			server.name,
			server.port,
			server.outside,
		)
		return server
	})

/**
 * Where players join a server: the `ip:port` its Core's router granted it, when known; otherwise
 * the host of the Core's last reported address, the one reached from outside when it has one,
 * with the server's port. Read each time, so it follows the Core's reports.
 */
export function joinAddress(
	server: HostedServerRow & { address: string; public_address: string | null },
): string {
	// The Core reports its public address on every change, so it wins over the outside address the
	// App last saw. That one is only kept for the router's port when it is still on the same IP.
	const host = (address: string) => new URL(address).hostname
	if (server.public_address) {
		const publicHost = host(server.public_address)
		return server.outside && host(`http://${server.outside}`) === publicHost
			? server.outside
			: `${publicHost}:${server.port}`
	}
	return server.outside ?? `${host(server.address)}:${server.port}`
}

/** The server a player reads the share through, with its Core's addresses; null for its owner and members. */
export const cameThrough = (item: InstanceRow, userId: string) =>
	Effect.gen(function* () {
		if (item.owner_id === userId) return null
		const db = yield* Db
		return yield* db.first<HostedServerRow & { address: string; public_address: string | null }>(
			`SELECT s.*, c.address, c.public_address FROM ${PLAYERS} JOIN cores c ON c.id = s.core_id WHERE s.instance_id = ?1 AND p.user_id = ?2 AND NOT EXISTS (SELECT 1 FROM shared_instance_users WHERE instance_id = ?1 AND user_id = ?2) ORDER BY p.joined_at IS NULL, p.joined_at LIMIT 1`,
			item.id,
			userId,
		)
	})

/**
 * Who the caller is to a Core's server, for its players calls (the App's Play tab): the Core's
 * owner invites players, directly or by link, and removes them; so can the owner of the share the
 * server follows. The players read that share without being its members.
 */
const serverRoles = (userId: string, coreId: string, serverId: string) =>
	Effect.gen(function* () {
		const db = yield* Db
		const core = yield* db.first<{ owner_id: string }>(
			'SELECT owner_id FROM cores WHERE id = ?',
			coreId,
		)
		if (!core) return yield* refuse('core_not_found', 'Core was not found')
		const server = yield* db.first<HostedServerRow>(
			'SELECT * FROM hosted_servers WHERE core_id = ? AND server_id = ?',
			coreId,
			serverId,
		)
		return {
			server,
			coreOwner: core.owner_id === userId,
			shareOwner: server ? (yield* instance(server.instance_id)).owner_id === userId : false,
		}
	})

const notServerOwner = () => refuse('not_owner', "Only the server's owner can share it")
const PLAYER_LINKS =
	'FROM shared_instance_invites WHERE core_id = ? AND server_id = ? AND expiration > ?'

/** The Core's owner, refused for anyone else. */
const requireCoreOwner = (userId: string, coreId: string, serverId: string) =>
	Effect.gen(function* () {
		if (!(yield* serverRoles(userId, coreId, serverId)).coreOwner) return yield* notServerOwner()
	})

export const playerHandlers = {
	ListPlayers: ({ core_id, server_id }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const db = yield* Db
			const roles = yield* serverRoles(user.id, core_id, server_id)
			if (!roles.coreOwner && !roles.shareOwner) return yield* notServerOwner()
			const users = yield* db.all<InstanceUser>(
				'SELECT user_id AS id, joined_at, join_type, NULL AS last_played FROM hosted_server_players WHERE core_id = ? AND server_id = ? ORDER BY joined_at IS NULL, joined_at',
				core_id,
				server_id,
			)
			const tokens = yield* db.first<{ count: number }>(
				`SELECT COUNT(*) AS count ${PLAYER_LINKS} AND (max_uses = 0 OR uses < max_uses)`,
				core_id,
				server_id,
				now(),
			)
			return { users, tokens: tokens?.count ?? 0 }
		}),
	InvitePlayers: ({ core_id, server_id, user_ids, ...share }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const db = yield* Db
			yield* requireCoreOwner(user.id, core_id, server_id)
			const followed = yield* followShare(user.id, core_id, server_id, share)
			// Everyone who accepts sharing invitations is invited; the rest come back in `failed`.
			const { allowed, failed } = yield* inviteesOf(user.id, user_ids)
			if (allowed.length)
				yield* db.run(
					"INSERT OR IGNORE INTO hosted_server_players (core_id,server_id,user_id,join_type) SELECT ?, ?, value, 'invite' FROM json_each(?)",
					core_id,
					server_id,
					JSON.stringify(allowed),
				)
			yield* notifyReadyInvites(followed.instance_id)
			yield* notifyMembers(followed.instance_id, 'shared_instance_users', user.id)
			return { failed }
		}),
	RemovePlayers: ({ core_id, server_id, user_ids }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const db = yield* Db
			const roles = yield* serverRoles(user.id, core_id, server_id)
			const ids = [...new Set(user_ids)]
			// A player may leave; the Core's owner and the share's owner remove anyone.
			if (!roles.coreOwner && !roles.shareOwner && ids.some((id) => id !== user.id))
				return yield* notServerOwner()
			if (ids.length)
				yield* db.run(
					'DELETE FROM hosted_server_players WHERE core_id = ? AND server_id = ? AND user_id IN (SELECT value FROM json_each(?))',
					core_id,
					server_id,
					JSON.stringify(ids),
				)
			if (roles.server) {
				const share = roles.server.instance_id
				yield* notifyMembers(share, 'shared_instance_users', user.id)
				yield* notifyUsers(
					ids.filter((id) => id !== user.id),
					share,
					'shared_instance_users',
				)
			}
		}),
	ListPlayerLinks: ({ core_id, server_id }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const db = yield* Db
			yield* requireCoreOwner(user.id, core_id, server_id)
			return yield* db.all<InviteLink>(
				`SELECT id,expiration,max_uses,uses ${PLAYER_LINKS} ORDER BY expiration`,
				core_id,
				server_id,
				now(),
			)
		}),
	CreatePlayerLink: ({ core_id, server_id, max_age, max_uses, ...share }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			yield* requireCoreOwner(user.id, core_id, server_id)
			const followed = yield* followShare(user.id, core_id, server_id, share)
			return yield* createLink({ max_age, max_uses }, followed.instance_id, followed)
		}),
	DeletePlayerLink: ({ core_id, server_id, invite_id }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const db = yield* Db
			yield* requireCoreOwner(user.id, core_id, server_id)
			yield* db.run(
				'DELETE FROM shared_instance_invites WHERE id = ? AND core_id = ? AND server_id = ?',
				invite_id,
				core_id,
				server_id,
			)
		}),
} satisfies Handlers
