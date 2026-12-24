import { D1Client } from '@effect/sql-d1/D1Client'
import type { FriendsServerMessage, Notification } from '@amberite/contracts/backend'
import { notificationBodyJson } from './json'
import * as Effect from 'effect/Effect'
import { nowIso } from '../common/time'

import { accountChanged, send } from '../social/socket'
import { randomId } from './crypto'
import { run } from './services'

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

export const addNotification = Effect.fn('common.notifications.addNotification')(function* (
	userId: string,
	body: Notification['body'],
) {
	const id = yield* randomId()
	const created = yield* nowIso
	yield* run`INSERT INTO notifications (id,user_id,body,created) VALUES (${id},${userId},${notificationBodyJson(body)},${created})`
	yield* pushNotifications([
		{ id, user_id: userId, body: notificationBodyJson(body), created, read: 0 },
	])
	return id
})

/** An account with an App open. */
export type OnlineRow = { user_id: string }

/**
 * The accounts that joined a shared instance, and its owner, other than `except`, of those with an
 * App open: nobody else can be told. A server's share has no member row for its owner, so the
 * owner comes from the share.
 */
export const onlineMembers = (sql: D1Client, instanceId: string, except: string | null) =>
	sql<OnlineRow>`SELECT user_id FROM online_accounts WHERE user_id IS NOT ${except} AND user_id IN (SELECT user_id FROM shared_instance_users WHERE instance_id = ${instanceId} AND joined_at IS NOT NULL UNION SELECT owner_id FROM shared_instances WHERE id = ${instanceId})`

type SharedInstanceChanged = Extract<FriendsServerMessage, { _tag: 'SharedInstanceChanged' }>
type Change = { id: string } & Pick<SharedInstanceChanged, 'list' | 'summary'>

/**
 * Tells the Apps of `users` that a shared instance changed, so an open page reads it again instead
 * of polling. Everyone in a deleted share is told too, with a null `summary`.
 */
export const notifyUsers = (users: readonly string[], { id, ...change }: Change) => {
	const messages = [{ _tag: 'SharedInstanceChanged' as const, sharedInstanceId: id, ...change }]
	return send(users.map((to) => ({ to, messages })))
}

/**
 * Tells accounts that were removed from the share `id`. Each gets its whole list of shares, as it
 * may still read this one as a member or a player.
 */
export const tellRemoved = (users: readonly string[], id: string) =>
	Effect.forEach(
		users,
		(user) =>
			accountChanged(user, ['shares'], {
				_tag: 'SharedInstanceChanged',
				sharedInstanceId: id,
				list: 'users',
			}),
		{ concurrency: 'unbounded', discard: true },
	)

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
