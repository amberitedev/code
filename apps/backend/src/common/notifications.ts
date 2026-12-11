import type { Notification, SharedInstanceList } from '@amberite/contracts/schema/backend'
import { Effect } from 'effect'

import { notifyUser } from '../social/socket'
import { randomId } from './crypto'
import { Db } from './services'

export interface NotificationRow {
	id: string
	user_id: string
	body: string
	created: string
	read: number
}

export function notificationResponse(row: NotificationRow): Notification {
	// Every notification is stored with a `type`.
	const body: Notification['body'] = JSON.parse(row.body)
	const invite = body.type === 'shared_instance_invite'
	return {
		id: row.id,
		user_id: row.user_id,
		body,
		created: row.created,
		read: Boolean(row.read),
		name: invite ? 'You have been invited to a shared instance!' : '',
		text: invite ? `An invite has been sent for you to join ${body.shared_instance_name}` : '',
		link: invite ? '#' : '',
		actions: invite
			? [
					{ name: 'Accept', action_route: ['POST', ''] },
					{ name: 'Deny', action_route: ['POST', ''] },
				]
			: [],
	}
}

export const addNotification = (userId: string, body: Notification['body']) =>
	Effect.gen(function* () {
		const db = yield* Db
		const id = randomId()
		const created = new Date().toISOString()
		yield* db.run(
			'INSERT INTO notifications (id,user_id,body,created) VALUES (?,?,?,?)',
			id,
			userId,
			JSON.stringify(body),
			created,
		)
		yield* notifyUser(
			userId,
			notificationResponse({ id, user_id: userId, body: JSON.stringify(body), created, read: 0 }),
		)
		return id
	})

/**
 * The accounts that joined a shared instance, and its owner, other than `except`. A server's share
 * has no member row for its owner, so the owner comes from the share.
 */
export const joinedMembers = (instanceId: string, except: string | null = null) =>
	Effect.flatMap(Db, (db) =>
		db.all<{ user_id: string }>(
			'SELECT user_id FROM shared_instance_users WHERE instance_id = ?1 AND joined_at IS NOT NULL AND user_id IS NOT ?2 UNION SELECT owner_id FROM shared_instances WHERE id = ?1 AND owner_id IS NOT ?2',
			instanceId,
			except,
		),
	).pipe(Effect.map((rows) => rows.map(({ user_id }) => user_id)))

/**
 * Tells the online Apps of `users` that a shared instance's `type` list changed, so an open page
 * fetches it again instead of polling. Members who were just removed, or whose share was deleted,
 * are told too: their App finds out it lost access.
 */
export const notifyUsers = (
	users: readonly string[],
	instanceId: string,
	type: SharedInstanceList,
) =>
	Effect.forEach(
		users,
		(user) => notifyUser(user, { body: { type, shared_instance_id: instanceId } }),
		{ concurrency: 'unbounded', discard: true },
	)

/** {@link notifyUsers} for the share's members. `except` already knows: it was their action. */
export const notifyMembers = (
	instanceId: string,
	type: SharedInstanceList,
	except: string | null = null,
) =>
	Effect.flatMap(joinedMembers(instanceId, except), (members) =>
		notifyUsers(members, instanceId, type),
	)
