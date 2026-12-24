import { D1Client } from '@effect/sql-d1/D1Client'
import {
	Conflict,
	type CreatedVersion,
	type FaultKind,
	Forbidden,
	InvalidInput,
	LimitReached,
	type NewInstanceVersion,
	NoStorage,
	NotFound,
	PushInFlight,
	type VersionUpload,
} from '@amberite/contracts/backend'
import { ALLOWANCE_BYTES, MAX_SHARE_BYTES } from '@amberite/contracts/limits'
import * as Digest from 'effect/crypto/Digest'
import * as Effect from 'effect/Effect'
import { Statement } from 'effect/sql'

import { received } from '../common/attachments'
import type { OnlineRow } from '../common/notifications'
import { writeR2 } from '../common/r2'
import { Bindings, first, run } from '../common/services'
import { iso, nowMillis } from '../common/time'
import { offerPull } from '../cores/link'
import type { Handlers } from '../served'
import { type InstanceRow, PLAYERS, now, owned, readable, sharer } from './access'
import { readyInvites, tellInvited } from './invites'
import {
	ENTRY_BYTES,
	HASH_BYTES,
	KEPT_VERSIONS,
	type Placement,
	UNCONFIRMED_TTL_MS,
	type VersionRow,
	addedBytes,
	holderRead,
	objectsOf,
	placeFrom,
	placementReads,
	shareReads,
	shareUsage,
	sharesFrom,
	sizesOf,
	uploadTo,
	versionKey,
	versionUpload,
} from './pool'
import { summaryRow } from './read'
import { tellListed, updateShare } from './shares'

// A share's versions: pushing one and dropping old ones. Every version lists all of the share's
// files, so dropping older ones loses nothing.

const invalid = (message: string) => new InvalidInput({ message })

const pushInFlight = () =>
	new PushInFlight({
		message: 'Another push of this instance is still uploading. Try again when it finishes.',
	})

/** The newest complete version, or the one being uploaded when none is complete yet. */
const latestVersion = Effect.fn('sharing.versions.latestVersion')(function* (id: string) {
	const result =
		yield* first<VersionRow>`SELECT * FROM shared_instance_versions WHERE instance_id = ${id} ORDER BY ready DESC, version DESC LIMIT 1`
	if (!result) return yield* NotFound.of('shareWithoutVersion')
	return result
})

/**
 * A version became ready: its home Core confirmed it holds the files. Invites waiting on
 * something to install go out, everyone who installed the share is told so their App shows the
 * update, the replica is told to copy it, and older versions go: all but the latest
 * `KEPT_VERSIONS`, and uploads abandoned before this one. Answers the hashes of those.
 */
export const versionReady = Effect.fn('sharing.versions.versionReady')(function* (
	id: string,
	version: number,
) {
	const env = yield* Bindings
	const sql = yield* D1Client
	const versions = sql.literal('shared_instance_versions')
	const [[updated], [share], people, pruned, [row], invited, members, players] =
		yield* Effect.orDie(
			sql.batch([
				sql<
					Pick<VersionRow, 'version_hash' | 'bytes'>
				>`UPDATE ${versions} SET ready = 1 WHERE instance_id = ${id} AND version = ${version} AND ready = 0 RETURNING version_hash, bytes`,
				sql<Placement>`SELECT home, replica FROM shared_instances WHERE id = ${id}`,
				sql<OnlineRow>`SELECT o.user_id FROM online_accounts o WHERE o.user_id IN (SELECT user_id FROM shared_instance_users WHERE instance_id = ${id} AND joined_at IS NOT NULL UNION SELECT owner_id FROM shared_instances WHERE id = ${id} UNION SELECT p.user_id FROM ${sql.literal(PLAYERS)} WHERE s.instance_id = ${id} AND p.joined_at IS NOT NULL)`,
				sql<
					Pick<VersionRow, 'version' | 'version_hash'>
				>`DELETE FROM ${versions} WHERE instance_id = ${id} AND (
				version < (SELECT MIN(version) FROM (SELECT version FROM ${versions} WHERE instance_id = ${id} AND ready = 1 ORDER BY version DESC LIMIT ${KEPT_VERSIONS}))
				OR (ready = 0 AND version < (SELECT MAX(version) FROM ${versions} WHERE instance_id = ${id} AND ready = 1)))
			RETURNING version, version_hash`,
				summaryRow(sql, id),
				...readyInvites(sql, id),
			]),
		)
	if (!updated || !share) return []
	yield* tellInvited(invited, members, players)
	yield* tellListed(id, 'versions', people, row)
	if (share.home && share.replica && updated.bytes)
		yield* offerPull(share.replica, share.home, updated.version_hash)
	if (pruned.length)
		yield* Effect.promise(() => env.FILES.delete(pruned.map((row) => versionKey(id, row.version))))
	return pruned.map((row) => row.version_hash)
})

/** An unconfirmed version created before this is no longer uploading: its store ticket ran out. */
const staleBefore = () => iso(nowMillis() - UNCONFIRMED_TTL_MS)

const uploadingVersion = (version: number, upload: VersionUpload | undefined): CreatedVersion => ({
	version,
	ready: false,
	...(upload ? { upload } : {}),
})

/** What a push's attachment says of its files. Nothing else in it is read, only stored. */
const pushedObjects = Effect.fn('sharing.versions.pushedObjects')(function* (
	push: NewInstanceVersion,
) {
	const attachment = yield* received
	if (attachment.length <= push.objects * ENTRY_BYTES + push.preview)
		return yield* invalid('The push is cut short')
	const hashes = attachment.subarray(0, push.objects * HASH_BYTES)
	if ((yield* (yield* Digest.Digest).digestHex(Digest.sha256, hashes)) !== push.versionHash)
		return yield* invalid('versionHash does not match the files')
	const sizes = sizesOf(attachment, push.objects)
	// Encrypting adds to every file, so an empty one is a size made up to take no storage.
	if (sizes.includes(0)) return yield* invalid('A shared file has no size')
	return { attachment, hashes, sizes, bytes: sizes.reduce((sum, size) => sum + size, 0) }
})

/** A share nobody pushed to yet, as `createVersion` inserts it. */
const newShare = (id: string, ownerId: string, name: string): InstanceRow => ({
	id,
	owner_id: ownerId,
	name,
	icon: null,
	icon_config: null,
	quarantine: 0,
	installed_once: 0,
	home: null,
	replica: null,
	core_id: null,
	server_id: null,
})

/**
 * Stores a pushed version, which is ready once its home Core confirms. The same files as an
 * unconfirmed version resume it; others wait until it is confirmed or an hour old. `existing` is
 * null for a first push, which makes the share, homed on `core` if given (see `placeFrom`).
 */
const createVersion = Effect.fn('sharing.versions.createVersion')(function* (
	existing: InstanceRow | null,
	id: string,
	userId: string,
	push: NewInstanceVersion,
	core: string | null = push.serverCore ?? null,
) {
	const env = yield* Bindings
	const sql = yield* D1Client
	const item = existing ?? newShare(id, userId, push.name)
	const { attachment, hashes, sizes, bytes } = yield* pushedObjects(push)
	const hash = push.versionHash
	if (bytes > MAX_SHARE_BYTES) return yield* LimitReached.shareGigabytes(1)
	const store = (version: number) =>
		writeR2(() => env.FILES.put(versionKey(id, version), attachment))

	// Every D1 round trip costs CPU, so what the push depends on is read in one.
	const [uploading, members, rows, cores, own, offering] = yield* Effect.orDie(
		sql.batch([
			sql<VersionRow>`SELECT * FROM shared_instance_versions WHERE instance_id = ${id} AND ready = 0 AND created > ${staleBefore()} ORDER BY version DESC LIMIT 1`,
			sql`SELECT 1 FROM shared_instance_users WHERE instance_id = ${id} AND join_type != 'owner' UNION ALL SELECT 1 FROM ${sql.literal(PLAYERS)} WHERE s.instance_id = ${id} LIMIT 1`,
			...shareReads(sql, userId),
			...placementReads(sql, userId, item),
		]),
	)
	// One push at a time: an unconfirmed version younger than its store ticket is still being
	// uploaded, unless this push is the same version again, which resumes it.
	const [pending] = uploading
	if (pending) {
		if (pending.version_hash !== hash) return yield* pushInFlight()
		yield* store(pending.version)
		yield* run`UPDATE shared_instance_versions SET objects = ${push.objects}, preview = ${push.preview}, game_version = ${push.gameVersion}, loader = ${push.loader} WHERE instance_id = ${id} AND version = ${pending.version}`
		yield* updateShare(item, push)
		if (!bytes) {
			yield* versionReady(id, pending.version)
			return { version: pending.version, ready: true } satisfies CreatedVersion
		}
		const upload = item.home ? yield* versionUpload(item.home, hash, bytes) : undefined
		return uploadingVersion(pending.version, upload)
	}
	const ready = rows.filter((row) => row.id === id && row.ready === 1)
	const previous = ready.at(-1)
	if ((previous?.version ?? 0) !== push.base) return yield* Conflict.of('newerVersion')

	// Where the files go, and what they add to the owner's usage: the share's kept versions once
	// this one is ready and those beyond the owner's setting are dropped.
	let placement: Placement = item
	let added = bytes
	if (bytes) {
		placement = yield* placeFrom(userId, item, own, offering, {
			serverCore: core,
			members: members.length > 0,
		})
		if (!placement.home)
			return yield* new NoStorage({
				message: 'No storage is available for shared files right now. Try again later.',
			})
		if (previous?.version) {
			const before = yield* objectsOf({ ...previous, version: previous.version, instance_id: id })
			added = addedBytes({ hashes, sizes }, before?.hashes)
		}
		const counted = [placement.home, placement.replica].some(
			(holder) => holder !== null && !cores.some((core) => core.id === holder),
		)
		if (counted) {
			const after = [...ready, { bytes, added }]
			const others = sharesFrom(rows, cores)
				.filter((other) => other.id !== id)
				.reduce((sum, other) => sum + other.used, 0)
			if (others + shareUsage(after.slice(-KEPT_VERSIONS)) > ALLOWANCE_BYTES)
				return yield* LimitReached.storageGigabytes(ALLOWANCE_BYTES / 1024 ** 3)
		}
	}
	const { home, replica } = placement
	const stale = staleBefore()
	const isFirst = existing ? 0 : 1
	const [, , , , [version], [homeCore], [held]] = yield* Effect.orDie(
		sql.batch([
			sql`INSERT INTO shared_instances (id,owner_id,name,created) SELECT ${id},${userId},${push.name},${now()} WHERE ${isFirst}`,
			sql`INSERT INTO shared_instance_users (instance_id,user_id,joined_at,join_type) SELECT ${id},${userId},${now()},'owner' WHERE ${isFirst}`,
			sql`UPDATE shared_instances SET home = ${home}, replica = ${replica} WHERE id = ${id} AND (home IS NOT ${home} OR replica IS NOT ${replica}) AND NOT EXISTS (SELECT 1 FROM shared_instance_versions WHERE instance_id = ${id} AND ready = 0 AND created > ${stale})`,
			// An abandoned upload would come back beside this version if its files are ever confirmed.
			sql`DELETE FROM shared_instance_versions WHERE instance_id = ${id} AND ready = 0 AND created <= ${stale}`,
			// The insert itself picks the number and refuses beside another upload or on a newer
			// version, so two pushes at once never share one or both get a store ticket. The row starts
			// unready, so nobody reads it before its manifest is in R2; a failed write takes it back.
			sql<VersionRow>`INSERT INTO shared_instance_versions (instance_id,version,version_hash,bytes,added,ready,created,game_version,loader,objects,preview) SELECT ${id},COALESCE(m,0)+1,${hash},${bytes},${added},0,${now()},${push.gameVersion},${push.loader},${push.objects},${push.preview} FROM (SELECT MAX(version) AS m FROM shared_instance_versions WHERE instance_id = ${id}) WHERE NOT EXISTS (SELECT 1 FROM shared_instance_versions WHERE instance_id = ${id} AND ready = 0 AND created > ${stale}) AND ${push.base} = (SELECT COALESCE(MAX(version),0) FROM shared_instance_versions WHERE instance_id = ${id} AND ready = 1) RETURNING *`,
			holderRead(sql, home),
			sql`SELECT 1 FROM core_holdings WHERE core_id = ${home} AND version_hash = ${hash} AND bytes <= ${bytes}`,
		]),
	)
	if (!version) return yield* pushInFlight()
	yield* store(version.version).pipe(
		Effect.onError(() =>
			Effect.orDie(
				sql.batch(
					existing
						? [
								sql`DELETE FROM shared_instance_versions WHERE instance_id = ${id} AND version = ${version.version}`,
								sql`UPDATE shared_instances SET home = ${item.home}, replica = ${item.replica} WHERE id = ${id} AND home IS ${home} AND replica IS ${replica}`,
							]
						: [sql`DELETE FROM shared_instances WHERE id = ${id}`],
				),
			),
		),
	)
	yield* updateShare(item, push)
	// Ready at once with no files, or when the home already holds these exact objects.
	if (!bytes || held) {
		yield* versionReady(id, version.version)
		return { version: version.version, ready: true } satisfies CreatedVersion
	}
	return uploadingVersion(version.version, homeCore && (yield* uploadTo(homeCore, hash, bytes)))
})

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

/** {@link createVersion} of `ownerId`'s share. The App names a new share itself, so a push whose
 * answer was lost can be sent again without making a second one. */
export const push = Effect.fn('sharing.versions.push')(function* (
	item: InstanceRow | null,
	id: string,
	ownerId: string,
	version: NewInstanceVersion,
	core?: string,
) {
	if (!item && (version.base || !UUID.test(id))) return yield* NotFound.of('share')
	if (item?.quarantine) return yield* Forbidden.of('quarantined')
	return yield* createVersion(item, id, ownerId, version, core)
})

/**
 * A member says a version's bytes were wrong. `object`: a Core served bytes that did not hash to
 * their name. `content`: they decrypted to the wrong file, which only a new push fixes. The report
 * stays with the reporter and is shown to the owner; nothing is marked broken for everyone.
 */
const reportVersion = (
	item: InstanceRow,
	version: VersionRow,
	userId: string,
	fault: { coreId: string; kind: FaultKind },
) =>
	run`INSERT OR REPLACE INTO shared_instance_reports (instance_id,version,user_id,core_id,kind,created) VALUES (${item.id},${version.version},${userId},${fault.coreId},${fault.kind},${now()})`

/**
 * The owner deletes an older version to free space. The current version, which members install,
 * stays, and so does one still uploading. The next version's added bytes are counted again
 * against the version before the deleted one, so usage stays right.
 */
const deleteVersion = Effect.fn('sharing.versions.deleteVersion')(function* (
	item: InstanceRow,
	version: VersionRow,
) {
	const env = yield* Bindings
	const sql = yield* D1Client
	const current = yield* latestVersion(item.id)
	if (!version.ready || current.version === version.version)
		return yield* Conflict.of(version.ready ? 'versionCurrent' : 'versionUploading')
	const neighbour = (direction: '<' | '>') =>
		first<VersionRow>`SELECT * FROM shared_instance_versions WHERE instance_id = ${item.id} AND ready = 1 AND version ${Statement.literal(direction)} ${version.version} ORDER BY version ${Statement.literal(direction === '<' ? 'DESC' : 'ASC')} LIMIT 1`
	const [previous, next] = yield* Effect.all([neighbour('<'), neighbour('>')], {
		concurrency: 'unbounded',
	})
	const remove = sql`DELETE FROM shared_instance_versions WHERE instance_id = ${item.id} AND version = ${version.version}`
	if (previous && next) {
		const [after, before] = yield* Effect.all([objectsOf(next), objectsOf(previous)], {
			concurrency: 'unbounded',
		})
		yield* Effect.orDie(
			sql.batch([
				remove,
				sql`UPDATE shared_instance_versions SET added = ${after && addedBytes(after, before?.hashes)} WHERE instance_id = ${item.id} AND version = ${next.version}`,
			]),
		)
	} else yield* Effect.orDie(sql.batch([remove]))
	yield* Effect.promise(() => env.FILES.delete(versionKey(item.id, version.version)))
})

const versionRow = Effect.fn('sharing.versions.versionRow')(function* (
	id: string,
	version: number,
) {
	const row =
		yield* first<VersionRow>`SELECT * FROM shared_instance_versions WHERE instance_id = ${id} AND version = ${version}`
	if (!row) return yield* NotFound.of('shareVersion')
	return row
})

/** A version one of the share's people names. Only its owner sees one still uploading. */
const namedVersion = Effect.fn('sharing.versions.namedVersion')(function* (
	item: InstanceRow,
	userId: string,
	version: number,
) {
	if (item.quarantine) return yield* Forbidden.of('quarantined')
	const row = yield* versionRow(item.id, version)
	if (!row.ready && item.owner_id !== userId) return yield* NotFound.of('shareVersion')
	return row
})

export const versionHandlers = {
	CreateVersion: Effect.fn('sharing.versions.CreateVersion')(function* ({ id, ...version }) {
		const user = yield* sharer
		const item = yield* first<InstanceRow>`SELECT * FROM shared_instances WHERE id = ${id}`
		if (item && item.owner_id !== user.id) return yield* Forbidden.of('notOwner')
		return yield* push(item, id, user.id, version)
	}),
	DeleteVersion: Effect.fn('sharing.versions.DeleteVersion')(function* ({ id, version }) {
		const user = yield* sharer
		const item = yield* owned(id, user.id)
		yield* deleteVersion(item, yield* namedVersion(item, user.id, version))
	}),
	ReportVersion: Effect.fn('sharing.versions.ReportVersion')(function* ({ id, version, ...fault }) {
		const user = yield* sharer
		const item = yield* readable(id, user.id)
		const row = yield* namedVersion(item, user.id, version)
		yield* reportVersion(item, row, user.id, fault)
	}),
} satisfies Handlers
