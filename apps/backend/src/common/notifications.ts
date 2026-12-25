import { D1Client } from '@effect/sql-d1/D1Client'
import type { MainServerMessage, Notification } from '@amberite/contracts/backend'
import * as Arr from 'effect/Array'
import * as Effect from 'effect/Effect'
import type { Statement } from 'effect/sql'

import { LIVE_SERVER } from '../sharing/access'
import { type Letter, send } from '../social/socket'

export interface NotificationRow {
	id: string
	user_id: string
	body: string
	created: string
	read: number
}

/** A stored notification with what upstream's pages show for it. Only an invite has anything to show. */
export function notificationResponse(row: NotificationRow): Notification {
	// Every notification is stored with a `type`.
	const body: Notification['body'] = JSON.parse(row.body)
	const invite = body.type === 'shared_instance_invite'
	return {
		id: row.id,
		userId: row.user_id,
		read: Boolean(row.read),
		created: row.created,
		body,
		name: invite ? 'You have been invited to a shared instance!' : '',
		text: invite ? `An invite has been sent for you to join ${body.shared_instance_name}` : '',
		link: invite ? '#' : '',
		actions: invite ? ['Accept', 'Deny'].map((name) => ({ name, actionRoute: ['POST', ''] })) : [],
	}
}

/** Sends the Apps of each account its stored notification as it arrives. */
export const pushNotifications = (rows: readonly NotificationRow[]) =>
	send(
		rows.map((row) => ({
			to: row.user_id,
			messages: [{ _tag: 'Notified', notification: notificationResponse(row) }],
		})),
	)

/** An account with an App open. */
export type OnlineRow = { user_id: string }

/**
 * The accounts that joined a shared instance, and its owner, other than `except`, of those with an
 * App open: nobody else can be told. A server's share has no member row for its owner, so the
 * owner comes from the share.
 */
export const onlineMembers = (sql: D1Client, instanceId: string, except: string | null) =>
	sql<OnlineRow>`SELECT user_id FROM online_accounts WHERE user_id IS NOT ${except} AND user_id IN (SELECT user_id FROM shared_instance_users WHERE instance_id = ${instanceId} AND joined_at IS NOT NULL UNION SELECT owner_id FROM shared_instances WHERE id = ${instanceId})`

/** Someone with an App open, and a share they read. */
export type OnlineReader = OnlineRow & { instance_id: string }

// Each person is looked up in `online_accounts` by itself: D1 would read a joined one whole.
const online = (person: string) =>
	`EXISTS (SELECT 1 FROM online_accounts o WHERE o.user_id = ${person})`

/** Players with an App open of the servers `which` picks from `hosted_servers s`. */
export const onlinePlayers = (sql: D1Client, which: Statement.Fragment) =>
	sql<OnlineReader>`SELECT p.user_id, s.instance_id FROM hosted_servers s CROSS JOIN hosted_server_players p ON p.core_id = s.core_id AND p.server_id = s.server_id AND p.joined_at IS NOT NULL AND ${sql.literal(online('p.user_id'))} WHERE ${sql.literal(LIVE_SERVER)} AND ${which}`

/**
 * Everyone with an App open who reads the shares `which` picks from `shared_instances i`: their
 * owners, members and players.
 */
export const onlineReaders = (sql: D1Client, which: Statement.Fragment) => {
	const shares = sql`SELECT i.id FROM shared_instances i WHERE ${which}`
	return sql<OnlineReader>`SELECT i.owner_id AS user_id, i.id AS instance_id FROM shared_instances i WHERE ${sql.literal(online('i.owner_id'))} AND ${which}
		UNION SELECT m.user_id, m.instance_id FROM shared_instance_users m WHERE m.instance_id IN (${shares}) AND m.joined_at IS NOT NULL AND ${sql.literal(online('m.user_id'))}
		UNION ${onlinePlayers(sql, sql`s.instance_id IN (${shares})`)}`
}

type SharedInstanceChanged = Extract<MainServerMessage, { _tag: 'SharedInstanceChanged' }>
type Change = { id: string } & Pick<SharedInstanceChanged, 'list' | 'summary'>

/**
 * Tells the Apps of `users` that a shared instance changed, so an open page reads it again instead
 * of polling. Everyone in a deleted share is told too, with a null `summary`.
 */
const notifyUsers = (users: readonly string[], { id, ...change }: Change) => {
	const messages = [{ _tag: 'SharedInstanceChanged' as const, sharedInstanceId: id, ...change }]
	return send(users.map((to) => ({ to, messages })))
}

/**
 * Tells accounts that each lost a way into a share. Each gets its whole list of shares, as it may
 * still read this one as a member or a player.
 */
export const removedLetters = (readers: readonly OnlineReader[]): Letter[] =>
	Object.entries(Arr.groupBy(readers, (reader) => reader.user_id)).map(([to, shares]) => ({
		to,
		messages: shares.map(({ instance_id }) => ({
			_tag: 'SharedInstanceChanged',
			sharedInstanceId: instance_id,
			list: 'users',
		})),
		parts: ['shares'],
	}))

/** Sends {@link removedLetters} to `readers`. */
export const tellRemoved = (readers: readonly OnlineReader[]) => send(removedLetters(readers))

/** {@link notifyUsers} for what `onlineMembers` read. */
export const tellMembers = (members: readonly OnlineRow[], change: Change) =>
	notifyUsers(
		members.map((row) => row.user_id),
		change,
	)

/** {@link notifyUsers} for the share's members. `except` already knows: it was their action. */
export const notifyMembers = Effect.fn('common.notifications.notifyMembers')(function* (
	change: Change,
	except: string | null = null,
) {
	const sql = yield* D1Client
	yield* tellMembers(yield* Effect.orDie(onlineMembers(sql, change.id, except)), change)
})
