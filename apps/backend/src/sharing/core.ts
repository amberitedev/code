import { CurrentCore, Forbidden, NotFound } from '@amberite/contracts/backend'
import * as Effect from 'effect/Effect'
import { SecureRandom } from 'effect/crypto'

import type { CoreRow } from '../common/auth'
import { first, run } from '../common/services'
import type { Handlers } from '../served'
import { type InstanceRow, instance, now } from './access'
import { joinedShare } from './read'
import { deleteShare, updateShare } from './shares'
import { push } from './versions'

// Sharing as a Core reaches it with its own key, acting for its owner.

/**
 * The calling Core. Its owner's lock and sharing ban come with its key's lookup, so they cost no
 * further read.
 */
const sharingCore = Effect.fn('sharing.core.sharingCore')(function* (alwaysAllowed = false) {
	const core = yield* CurrentCore
	// An owner may always delete their share, locked or not.
	if (!alwaysAllowed) {
		if (core.owner_locked) return yield* Forbidden.of('coreOwnerLocked')
		if (core.owner_blacklisted) return yield* Forbidden.of('sharingBlocked')
	}
	return core
})

/**
 * The share `id` of the Core's own server. The owner check matters because a Core picks its own
 * id when it pairs: a share left from an earlier pairing of that id is not this Core's.
 */
const notItsShare = () => Forbidden.of('coreScope')

const itsShare = Effect.fn('sharing.core.itsShare')(function* (core: CoreRow, item: InstanceRow) {
	if (item.core_id !== core.id || item.owner_id !== core.owner_id) return yield* notItsShare()
})

const coreShare = Effect.fn('sharing.core.coreShare')(function* (core: CoreRow, id: string) {
	const item = yield* instance(id)
	yield* itsShare(core, item)
	return item
})

/**
 * A Core, with its key, writing the share of one of its server-first servers (one that follows no
 * instance) as the share's owner: create (answering the existing share), rename, delete, its icon
 * and its versions. It also reads the latest version of any share its owner is in, which a server
 * may follow (`content::shared` in Core). It reaches no other share.
 */
export const coreKeyHandlers = {
	CreateServerShare: Effect.fn('sharing.core.CreateServerShare')(function* ({ name, serverId }) {
		const core = yield* sharingCore()
		yield* run`INSERT INTO shared_instances (id,owner_id,name,created,core_id,server_id) VALUES (${SecureRandom.uuidV4Unsafe()},${core.owner_id},${name},${now()},${core.id},${serverId}) ON CONFLICT DO NOTHING`
		const row = yield* first<{
			id: string
		}>`SELECT id FROM shared_instances WHERE core_id = ${core.id} AND server_id = ${serverId} AND owner_id = ${core.owner_id}`
		if (!row) return yield* notItsShare()
		return { id: row.id }
	}),
	UpdateServerShare: Effect.fn('sharing.core.UpdateServerShare')(function* ({ id, ...update }) {
		yield* updateShare(yield* coreShare(yield* sharingCore(), id), update)
	}),
	DeleteServerShare: Effect.fn('sharing.core.DeleteServerShare')(function* ({ id }) {
		yield* coreShare(yield* sharingCore(true), id)
		yield* deleteShare(id)
	}),
	CreateServerShareVersion: Effect.fn('sharing.core.CreateServerShareVersion')(function* ({
		id,
		...version
	}) {
		const core = yield* sharingCore()
		// `CreateServerShare` makes the share, never a push.
		return yield* push(
			id,
			core.owner_id,
			version,
			(item) => (item ? itsShare(core, item) : Effect.fail(NotFound.of('share'))),
			core.id,
		)
	}),
	/**
	 * Read for its owner, so a Core reads nothing its owner cannot. An owner removed from the share
	 * gets `NotMember`, which is how a Core learns to stop following it.
	 */
	GetLatestShareVersion: Effect.fn('sharing.core.GetLatestShareVersion')(function* ({ id }) {
		const core = yield* sharingCore()
		const { latest } = yield* joinedShare(id, core.owner_id)
		if (!latest) return yield* NotFound.of('shareWithoutVersion')
		const { reports: _reports, ...version } = latest
		return version
	}),
} satisfies Handlers
