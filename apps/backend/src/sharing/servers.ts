import { D1Client } from '@effect/sql-d1/D1Client'
import { idList } from '../common/json'
import { SqlSchema, Statement } from 'effect/sql'
import {
	type FollowedShare,
	Forbidden,
	type InstanceUser,
	InviteLink,
	NotFound,
} from '@amberite/contracts/backend'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import { notifyMembers, notifyUsers } from '../common/notifications'
import { all, first, run } from '../common/services'
import { playersChanged } from '../cores/link'
import type { Handlers } from '../served'
import { type InstanceRow, PLAYERS, instance, now, sharer } from './access'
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
	Effect.map(D1Client, (sql) => {
		const cores = sql`core_id IN (SELECT id FROM cores WHERE owner_id IN (SELECT value FROM json_each(${idList(ownerIds)})))`
		return [
			sql`DELETE FROM shared_instance_invites WHERE instance_id = ${instanceId} AND server_id IS NOT NULL AND ${cores}`,
			sql`DELETE FROM hosted_servers WHERE instance_id = ${instanceId} AND ${cores}`,
		]
	})

/**
 * A Core's server was deleted or stopped following an instance (`ForgetPlayers`): its
 * players and links go, and the share's members are told. With `shareId`, only while the server
 * still follows that share, so a late call from the Core keeps the players of a share it follows
 * since.
 */
export const forgetServer = Effect.fn('sharing.servers.forgetServer')(function* (
	coreId: string,
	serverId: string,
	shareId: string | null = null,
) {
	const sql = yield* D1Client
	const server = yield* first<{
		instance_id: string
	}>`SELECT instance_id FROM hosted_servers WHERE core_id = ${coreId} AND server_id = ${serverId}`
	if (!server || (shareId !== null && server.instance_id !== shareId)) return
	// Keyed on the share read above, so a share followed in between keeps its players and links.
	yield* Effect.orDie(
		sql.batch(
			['shared_instance_invites', 'hosted_servers'].map(
				(table) =>
					sql`DELETE FROM ${Statement.literal(table)} WHERE core_id = ${coreId} AND server_id = ${serverId} AND instance_id = ${server.instance_id}`,
			),
		),
	)
	yield* notifyMembers(server.instance_id, 'users')
	yield* playersChanged([coreId])
})

/** The Cores with a server that follows one of the shares, for `playersChanged` once it is gone. */
export const coresFollowing = (instanceIds: readonly string[]) =>
	Effect.map(
		all<{
			core_id: string
		}>`SELECT DISTINCT core_id FROM hosted_servers WHERE instance_id IN (SELECT value FROM json_each(${idList(instanceIds)}))`,
		(rows) => rows.map(({ core_id }) => core_id),
	)

/**
 * Record which share a Core server follows and what it is called. The share is the server's own
 * server-first share, or one the Core's owner owns or has joined; a player cannot pass on what
 * they were given. Changing the share drops the server's players and links, as the Core does when
 * the server follows another instance: they were given the old one.
 */
const followShare = Effect.fn('sharing.servers.followShare')(function* (
	userId: string,
	coreId: string,
	serverId: string,
	followed: FollowedShare,
) {
	const item = yield* instance(followed.instanceId)
	const own = item.core_id === coreId && item.server_id === serverId
	const joined =
		own ||
		item.owner_id === userId ||
		(yield* first`SELECT 1 FROM shared_instance_users WHERE instance_id = ${item.id} AND user_id = ${userId} AND joined_at IS NOT NULL`)
	if ((item.core_id !== null && !own) || !joined)
		return yield* Forbidden.of('serverFollowsOwnShare')
	if (item.quarantine) return yield* Forbidden.of('quarantined')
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
	const current = yield* first<{
		instance_id: string
	}>`SELECT instance_id FROM hosted_servers WHERE core_id = ${coreId} AND server_id = ${serverId}`
	if (current && current.instance_id !== item.id) yield* forgetServer(coreId, serverId)
	yield* run`INSERT INTO hosted_servers (core_id,server_id,instance_id,name,port,outside) VALUES (${coreId},${serverId},${item.id},${server.name},${server.port},${server.outside}) ON CONFLICT(core_id,server_id) DO UPDATE SET name = excluded.name, port = excluded.port, outside = COALESCE(excluded.outside, outside)`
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
export const cameThrough = Effect.fn('sharing.servers.cameThrough')(function* (
	item: InstanceRow,
	userId: string,
) {
	if (item.owner_id === userId) return null
	return yield* first<
		HostedServerRow & { address: string; public_address: string | null }
	>`SELECT s.*, c.address, c.public_address FROM ${Statement.literal(PLAYERS)} JOIN cores c ON c.id = s.core_id WHERE s.instance_id = ${item.id} AND p.user_id = ${userId} AND NOT EXISTS (SELECT 1 FROM shared_instance_users WHERE instance_id = ${item.id} AND user_id = ${userId}) ORDER BY p.joined_at IS NULL, p.joined_at LIMIT 1`
})

/**
 * Who the caller is to a Core's server, for its players calls (the App's Play tab): the Core's
 * owner invites players, directly or by link, and removes them; so can the owner of the share the
 * server follows. The players read that share without being its members.
 */
const serverRoles = Effect.fn('sharing.servers.serverRoles')(function* (
	userId: string,
	coreId: string,
	serverId: string,
) {
	const core = yield* first<{ owner_id: string }>`SELECT owner_id FROM cores WHERE id = ${coreId}`
	if (!core) return yield* NotFound.of('serverCore')
	const server =
		yield* first<HostedServerRow>`SELECT * FROM hosted_servers WHERE core_id = ${coreId} AND server_id = ${serverId}`
	return {
		server,
		coreOwner: core.owner_id === userId,
		shareOwner: server ? (yield* instance(server.instance_id)).owner_id === userId : false,
	}
})

/** A server's links that still work, as a query's `FROM`. */
const playerLinks = (coreId: string, serverId: string) =>
	Statement.literal(
		'FROM shared_instance_invites WHERE core_id = ? AND server_id = ? AND expiration > ?',
		[coreId, serverId, now()],
	)

/** A server's links that still work, soonest to expire first. */
const serverLinks = SqlSchema.findAll({
	Request: Schema.Struct({ coreId: Schema.String, serverId: Schema.String }),
	Result: InviteLink,
	execute: ({ coreId, serverId }) =>
		Effect.flatMap(
			D1Client,
			(sql) =>
				sql`SELECT id,expiration,max_uses AS maxUses,uses ${playerLinks(coreId, serverId)} ORDER BY expiration`,
		),
})

/** The Core's owner, refused for anyone else. */
const requireCoreOwner = Effect.fn('sharing.servers.requireCoreOwner')(function* (
	userId: string,
	coreId: string,
	serverId: string,
) {
	if (!(yield* serverRoles(userId, coreId, serverId)).coreOwner)
		return yield* Forbidden.of('serverOwnerOnly')
})

export const playerHandlers = {
	ListPlayers: Effect.fn('sharing.servers.ListPlayers')(function* ({ coreId, serverId }) {
		const user = yield* sharer
		const roles = yield* serverRoles(user.id, coreId, serverId)
		if (!roles.coreOwner && !roles.shareOwner) return yield* Forbidden.of('serverOwnerOnly')
		const users =
			yield* all<InstanceUser>`SELECT user_id AS id, joined_at AS joinedAt, join_type AS joinType, NULL AS lastPlayed FROM hosted_server_players WHERE core_id = ${coreId} AND server_id = ${serverId} ORDER BY joined_at IS NULL, joined_at`
		const tokens = yield* first<{
			count: number
		}>`SELECT COUNT(*) AS count ${playerLinks(coreId, serverId)} AND (max_uses = 0 OR uses < max_uses)`
		return { users, tokens: tokens?.count ?? 0 }
	}),
	InvitePlayers: Effect.fn('sharing.servers.InvitePlayers')(function* ({
		coreId,
		serverId,
		userIds,
		...share
	}) {
		const user = yield* sharer
		yield* requireCoreOwner(user.id, coreId, serverId)
		const followed = yield* followShare(user.id, coreId, serverId, share)
		// Everyone who accepts sharing invitations is invited; the rest come back in `failed`.
		const { allowed, failed } = yield* inviteesOf(user.id, userIds)
		if (allowed.length)
			yield* run`INSERT OR IGNORE INTO hosted_server_players (core_id,server_id,user_id,join_type) SELECT ${coreId}, ${serverId}, value, 'invite' FROM json_each(${idList(allowed)})`
		yield* playersChanged([coreId])
		yield* notifyReadyInvites(followed.instance_id)
		yield* notifyMembers(followed.instance_id, 'users', user.id)
		return { failed }
	}),
	RemovePlayers: Effect.fn('sharing.servers.RemovePlayers')(function* ({
		coreId,
		serverId,
		userIds,
	}) {
		const user = yield* sharer
		const roles = yield* serverRoles(user.id, coreId, serverId)
		const ids = [...new Set(userIds)]
		// A player may leave; the Core's owner and the share's owner remove anyone.
		if (!roles.coreOwner && !roles.shareOwner && ids.some((id) => id !== user.id))
			return yield* Forbidden.of('serverOwnerOnly')
		if (ids.length)
			yield* run`DELETE FROM hosted_server_players WHERE core_id = ${coreId} AND server_id = ${serverId} AND user_id IN (SELECT value FROM json_each(${idList(ids)}))`
		yield* playersChanged([coreId])
		if (roles.server) {
			const share = roles.server.instance_id
			yield* notifyMembers(share, 'users', user.id)
			yield* notifyUsers(
				ids.filter((id) => id !== user.id),
				share,
				'users',
			)
		}
	}),
	ListPlayerLinks: Effect.fn('sharing.servers.ListPlayerLinks')(function* ({ coreId, serverId }) {
		const user = yield* sharer
		yield* requireCoreOwner(user.id, coreId, serverId)
		return yield* Effect.orDie(serverLinks({ coreId, serverId }))
	}),
	CreatePlayerLink: Effect.fn('sharing.servers.CreatePlayerLink')(function* ({
		coreId,
		serverId,
		instanceId,
		name,
		port,
		outside,
		...link
	}) {
		const user = yield* sharer
		yield* requireCoreOwner(user.id, coreId, serverId)
		const share = { instanceId, name, port, outside }
		const followed = yield* followShare(user.id, coreId, serverId, share)
		return yield* createLink(link, followed.instance_id, followed)
	}),
	DeletePlayerLink: Effect.fn('sharing.servers.DeletePlayerLink')(function* ({
		coreId,
		serverId,
		inviteId,
	}) {
		const user = yield* sharer
		yield* requireCoreOwner(user.id, coreId, serverId)
		yield* run`DELETE FROM shared_instance_invites WHERE id = ${inviteId} AND core_id = ${coreId} AND server_id = ${serverId}`
	}),
} satisfies Handlers
