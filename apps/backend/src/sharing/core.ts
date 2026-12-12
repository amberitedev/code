import { CurrentCore, Forbidden } from '@amberite/contracts/backend'
import { Effect } from 'effect'

import type { CoreRow } from '../common/auth'
import { first, run } from '../common/services'
import type { Handlers } from '../served'
import { blacklisted, instance, member, now, quarantined } from './access'
import { deleteShare, renameShare, setIcon, uploadIcon } from './shares'
import { addVersionFiles, createVersion, memberVersion, versionResponse } from './versions'

// Sharing as a Core reaches it with its own key, acting for its owner.

/**
 * The calling Core. Its owner's lock and sharing ban come with its key's lookup, so they cost no
 * further read.
 */
const sharingCore = (alwaysAllowed = false) =>
	Effect.gen(function* () {
		const core = yield* CurrentCore
		// An owner may always delete their share, locked or not.
		if (!alwaysAllowed) {
			if (core.owner_locked)
				return yield* new Forbidden({ message: 'The account of this Core is locked' })
			if (core.owner_blacklisted) return yield* blacklisted()
		}
		return core
	})

/**
 * The share `id` of the Core's own server. The owner check matters because a Core picks its own
 * id when it pairs: a share left from an earlier pairing of that id is not this Core's.
 */
const notItsShare = () =>
	new Forbidden({ message: 'A Core reaches only the shares of its own servers' })

const coreShare = (core: CoreRow, id: string) =>
	Effect.gen(function* () {
		const item = yield* instance(id)
		if (item.core_id !== core.id || item.owner_id !== core.owner_id) return yield* notItsShare()
		return item
	})

/** The share `id` of the calling Core's own server, refused while its owner may not share. */
const ownShare = (id: string) => Effect.flatMap(sharingCore(), (core) => coreShare(core, id))

/**
 * A version a Core reads for its owner: of its own server's share, or of a share a server follows.
 * The owner must read the share, so a Core reads nothing its owner cannot, an unready version
 * included. Its owner's lock and sharing ban come with its key. An owner removed from the share
 * gets `NotMember`, which is how a Core learns to stop following it.
 */
const coreVersion = (id: string, version?: number) =>
	Effect.gen(function* () {
		const core = yield* sharingCore()
		const item = yield* instance(id)
		yield* member(item, core.owner_id)
		return yield* versionResponse(item, yield* memberVersion(item, core.owner_id, version), null)
	})

/**
 * A Core, with its key, writing the share of one of its server-first servers (a server that
 * follows no instance) as the share's owner, its own owner account: create (answering the
 * server's existing share if it has one), rename, delete, its icon, and its versions. It also reads the
 * versions of any share its owner reads, which a server may follow (`content::shared` in Core).
 * It reaches no other share.
 */
export const coreKeyHandlers = {
	CreateServerShare: ({ name, serverId }) =>
		Effect.gen(function* () {
			const core = yield* sharingCore()
			yield* run`INSERT INTO shared_instances (id,owner_id,name,created,core_id,server_id) VALUES (${crypto.randomUUID()},${core.owner_id},${name},${now()},${core.id},${serverId}) ON CONFLICT DO NOTHING`
			const row = yield* first<{
				id: string
			}>`SELECT id FROM shared_instances WHERE core_id = ${core.id} AND server_id = ${serverId} AND owner_id = ${core.owner_id}`
			if (!row) return yield* notItsShare()
			return { id: row.id }
		}),
	RenameServerShare: ({ id, name }) =>
		Effect.gen(function* () {
			yield* ownShare(id)
			yield* renameShare(id, name)
		}),
	DeleteServerShare: ({ id }) =>
		Effect.gen(function* () {
			yield* coreShare(yield* sharingCore(true), id)
			yield* deleteShare(id)
		}),
	SetServerShareIcon: ({ id, image }) =>
		Effect.gen(function* () {
			yield* uploadIcon(yield* ownShare(id), image)
		}),
	SetServerShareGeneratedIcon: ({ id, icon }) =>
		Effect.gen(function* () {
			yield* setIcon(yield* ownShare(id), null, icon)
		}),
	RemoveServerShareIcon: ({ id }) =>
		Effect.gen(function* () {
			yield* setIcon(yield* ownShare(id), null, null)
		}),
	AddServerShareVersionFiles: ({ id, ...batch }) =>
		Effect.gen(function* () {
			const item = yield* coreShare(yield* sharingCore(), id)
			if (item.quarantine) return yield* quarantined()
			yield* addVersionFiles(item, batch)
		}),
	CreateServerShareVersion: ({ id, ...push }) =>
		Effect.gen(function* () {
			const core = yield* sharingCore()
			const item = yield* coreShare(core, id)
			if (item.quarantine) return yield* quarantined()
			return yield* createVersion(item, core.owner_id, push, core.id)
		}),
	GetLatestShareVersion: ({ id }) => coreVersion(id),
	GetShareVersion: ({ id, version }) => coreVersion(id, version),
} satisfies Handlers
