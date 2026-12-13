import { Statement } from 'effect/sql'
import { iso, nowMillis } from '../common/time'
import {
	CurrentAccount,
	Forbidden,
	NotFound,
	NotMember,
	type SharedInstance,
} from '@amberite/contracts/backend'
import * as Effect from 'effect/Effect'

import { first } from '../common/services'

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

export const now = () => iso(nowMillis())
export const quarantined = () => new Forbidden({ message: 'Shared instance is quarantined' })
export const blacklisted = () => new Forbidden({ message: 'This account cannot use sharing' })
const notOwner = () => new Forbidden({ message: 'Only the owner can change this shared instance' })

/**
 * For calls whose callers learn only that they may not, as
 * `Effect.catchTag('NotMember', revokedForbidden)`: a revoked member is refused.
 */
export const revokedForbidden = ({ message }: NotMember) => Effect.fail(new Forbidden({ message }))

export const instance = Effect.fn('sharing.access.instance')(function* (id: string) {
	const result = yield* first<InstanceRow>`SELECT * FROM shared_instances WHERE id = ${id}`
	if (!result) return yield* new NotFound({ message: 'Shared instance was not found' })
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
export const joinedMember = Effect.fn('sharing.access.joinedMember')(function* (
	item: InstanceRow,
	userId: string,
) {
	if (item.owner_id === userId) return true
	return !!(yield* first`SELECT 1 FROM shared_instance_users WHERE instance_id = ${item.id} AND user_id = ${userId} AND joined_at IS NOT NULL`)
})

/**
 * Whoever reads the share: its owner, its members, and the players of every server that follows
 * it. Pending ones too with `allowPending`, so an invite can be previewed.
 */
export const member = Effect.fn('sharing.access.member')(function* (
	item: InstanceRow,
	userId: string,
	allowPending = false,
) {
	if (item.owner_id === userId) return
	const row = yield* first<{
		reads: number
	}>`SELECT EXISTS (SELECT 1 FROM shared_instance_users WHERE instance_id = ${item.id} AND user_id = ${userId} AND (${allowPending ? 1 : 0} OR joined_at IS NOT NULL))
				OR EXISTS (SELECT 1 FROM ${Statement.literal(PLAYERS)} WHERE s.instance_id = ${item.id} AND p.user_id = ${userId} AND (${allowPending ? 1 : 0} OR p.joined_at IS NOT NULL)) AS reads`
	if (!row?.reads) return yield* new NotMember({ message: 'Shared instance access was revoked' })
})

export const owner = Effect.fn('sharing.access.owner')(function* (
	item: InstanceRow,
	userId: string,
) {
	if (item.owner_id !== userId) return yield* notOwner()
})

/** The signed-in caller, refused while sharing is closed to them. */
export const sharer = Effect.gen(function* () {
	const user = yield* CurrentAccount
	if (user.blacklisted) return yield* blacklisted()
	return user
})

/** A share the caller reads, pending invitees too with `allowPending`. */
export const readable = Effect.fn('sharing.access.readable')(function* (
	id: string,
	userId: string,
	allowPending = false,
) {
	const item = yield* instance(id)
	yield* member(item, userId, allowPending)
	return item
})

/** A share the caller owns. Anyone else's is `Forbidden`, members' too. */
export const owned = Effect.fn('sharing.access.owned')(function* (id: string, userId: string) {
	const item = yield* instance(id)
	yield* owner(item, userId)
	return item
})

export function iconConfig(item: InstanceRow): SharedInstance['iconConfig'] {
	return item.icon_config ? JSON.parse(item.icon_config) : null
}
