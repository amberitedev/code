import type { SharedIconConfig } from '@amberite/contracts/schema/backend'
import { Effect } from 'effect'

import { CurrentUser } from '../common/auth'
import { refuse } from '../common/failure'
import { Db } from '../common/services'

// Who reaches a share, and the rows that decide it. Every sharing domain builds on these.

export type InstanceRow = {
	id: string
	owner_id: string
	name: string
	/** URL of an uploaded image, kept in R2 at `iconKey`. NULL for an icon editor icon. */
	icon: string | null
	/** JSON of the icon editor settings, which clients draw themselves. NULL for an uploaded
	 * image. See `iconConfig`. */
	icon_config: string | null
	quarantine: number
	installed_once: number
	home: string | null
	replica: string | null
	/** The Core whose key writes this share, for a server-first share; see `core.ts`. */
	core_id: string | null
	server_id: string | null
}

export const now = () => new Date().toISOString()
export const quarantined = () => refuse('quarantined', 'Shared instance is quarantined')
export const blacklisted = () => refuse('blacklisted', 'This account cannot use sharing')

export const instance = (id: string) =>
	Effect.gen(function* () {
		const db = yield* Db
		const result = yield* db.first<InstanceRow>('SELECT * FROM shared_instances WHERE id = ?', id)
		if (!result) return yield* refuse('instance_not_found', 'Shared instance was not found')
		return result
	})

/**
 * SQL true while the server `s` may pass its share on: its Core's owner still owns the share it
 * follows or is a joined member of it. A member who leaves or is kicked takes their servers'
 * players with them, even before `dropServers` deletes the rows.
 */
export const LIVE_SERVER = `EXISTS (SELECT 1 FROM cores lc JOIN shared_instances li ON li.id = s.instance_id WHERE lc.id = s.core_id
	AND (li.owner_id = lc.owner_id OR EXISTS (SELECT 1 FROM shared_instance_users lm WHERE lm.instance_id = li.id AND lm.user_id = lc.owner_id AND lm.joined_at IS NOT NULL)))`

/**
 * SQL joining a server's players (`p`) to the server (`s`), which names the share it follows.
 * Only servers that may pass it on (`LIVE_SERVER`), so everything players read goes through it.
 */
export const PLAYERS = `hosted_server_players p JOIN hosted_servers s ON s.core_id = p.core_id AND s.server_id = p.server_id AND ${LIVE_SERVER}`

/** Whether `userId` owns the share or has joined it as a member. Players are not members. */
export const joinedMember = (item: InstanceRow, userId: string) =>
	Effect.gen(function* () {
		if (item.owner_id === userId) return true
		const db = yield* Db
		return !!(yield* db.first(
			'SELECT 1 FROM shared_instance_users WHERE instance_id = ? AND user_id = ? AND joined_at IS NOT NULL',
			item.id,
			userId,
		))
	})

/**
 * Whoever reads the share: its owner, its members, and the players of every server that follows
 * it. Pending ones too with `allowPending`, so an invite can be previewed.
 */
export const member = (item: InstanceRow, userId: string, allowPending = false) =>
	Effect.gen(function* () {
		if (item.owner_id === userId) return
		const db = yield* Db
		const row = yield* db.first<{ reads: number }>(
			`SELECT EXISTS (SELECT 1 FROM shared_instance_users WHERE instance_id = ?1 AND user_id = ?2 AND (?3 OR joined_at IS NOT NULL))
				OR EXISTS (SELECT 1 FROM ${PLAYERS} WHERE s.instance_id = ?1 AND p.user_id = ?2 AND (?3 OR p.joined_at IS NOT NULL)) AS reads`,
			item.id,
			userId,
			allowPending ? 1 : 0,
		)
		if (!row?.reads) return yield* refuse('not_member', 'Shared instance access was revoked')
	})

export const owner = (item: InstanceRow, userId: string) =>
	Effect.gen(function* () {
		if (item.owner_id !== userId)
			return yield* refuse('not_owner', 'Only the owner can change this shared instance')
	})

/** The signed-in caller, refused while sharing is closed to them. */
export const sharer = Effect.gen(function* () {
	const user = yield* CurrentUser
	if (user.blacklisted) return yield* blacklisted()
	return user
})

/** A share the caller reads, pending invitees too with `allowPending`. */
export const readable = (id: string, userId: string, allowPending = false) =>
	Effect.gen(function* () {
		const item = yield* instance(id)
		yield* member(item, userId, allowPending)
		return item
	})

export const owned = (id: string, userId: string) =>
	Effect.gen(function* () {
		const item = yield* readable(id, userId, true)
		yield* owner(item, userId)
		return item
	})

export function iconConfig(item: InstanceRow): SharedIconConfig | null {
	return item.icon_config ? JSON.parse(item.icon_config) : null
}
