import type { FriendsServerMessage, Notification } from '@amberite/contracts/backend'
import { notificationBodyJson } from './json'
import * as Effect from 'effect/Effect'
import { nowIso } from '../common/time'

import { notifyUser } from '../social/socket'
import { randomId } from './crypto'
import { all, run } from './services'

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

/** Sends the App a stored notification as it arrives. */
export const pushNotification = (row: NotificationRow) =>
	notifyUser(row.user_id, { _tag: 'Notified', notification: notificationResponse(row) })

export const addNotification = Effect.fn('common.notifications.addNotification')(function* (
	userId: string,
	body: Notification['body'],
) {
	const id = yield* randomId()
	const created = yield* nowIso
	yield* run`INSERT INTO notifications (id,user_id,body,created) VALUES (${id},${userId},${notificationBodyJson(body)},${created})`
	yield* pushNotification({
		id,
		user_id: userId,
		body: notificationBodyJson(body),
		created,
		read: 0,
	})
	return id
})

/**
 * The accounts that joined a shared instance, and its owner, other than `except`. A server's share
 * has no member row for its owner, so the owner comes from the share.
 */
export const joinedMembers = (instanceId: string, except: string | null = null) =>
	all<{
		user_id: string
	}>`SELECT user_id FROM shared_instance_users WHERE instance_id = ${instanceId} AND joined_at IS NOT NULL AND user_id IS NOT ${except} UNION SELECT owner_id FROM shared_instances WHERE id = ${instanceId} AND owner_id IS NOT ${except}`.pipe(
		Effect.map((rows) => rows.map(({ user_id }) => user_id)),
	)

type SharedInstanceList = Extract<FriendsServerMessage, { _tag: 'SharedInstanceChanged' }>['list']

/**
 * Tells the online Apps of `users` that a shared instance's `list` changed, so an open page
 * fetches it again instead of polling. Members who were just removed, or whose share was deleted,
 * are told too: their App finds out it lost access.
 */
export const notifyUsers = (
	users: readonly string[],
	instanceId: string,
	list: SharedInstanceList,
) =>
	Effect.forEach(
		users,
		(user) =>
			notifyUser(user, { _tag: 'SharedInstanceChanged', sharedInstanceId: instanceId, list }),
		{ concurrency: 'unbounded', discard: true },
	)

/** {@link notifyUsers} for the share's members. `except` already knows: it was their action. */
export const notifyMembers = (
	instanceId: string,
	list: SharedInstanceList,
	except: string | null = null,
) =>
	Effect.flatMap(joinedMembers(instanceId, except), (members) =>
		notifyUsers(members, instanceId, list),
	)
