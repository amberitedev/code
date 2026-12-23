import { D1Client } from '@effect/sql-d1/D1Client'
import { parseUnchecked, uncheckedJson } from '../common/json'
import { iso, nowMillis } from '../common/time'
import { Statement } from 'effect/sql'
import {
	Conflict,
	type CreatedVersion,
	type ExternalFile,
	type FaultKind,
	Forbidden,
	InvalidInput,
	LimitReached,
	type NewInstanceVersion,
	NoStorage,
	NotFound,
	PushInFlight,
	type VersionFiles,
	type VersionManifest,
	type VersionUpload,
} from '@amberite/contracts/backend'
import {
	ALLOWANCE_BYTES,
	MAX_SHARE_BYTES,
	MAX_VERSION_FILES,
	PUSH_BATCH_FILES,
} from '@amberite/contracts/limits'
import * as Effect from 'effect/Effect'

import { notifyUsers } from '../common/notifications'
import { around, writeR2 } from '../common/r2'
import { all, Bindings, first, run } from '../common/services'
import { type Handlers, StoredManifest, type StreamedVersion } from '../served'
import { type InstanceRow, PLAYERS, now, owned, readable, sharer } from './access'
import { notifyReadyInvites } from './invites'
import { checkContent, checkFiles } from './parse'
import {
	EMPTY_ROOT,
	KEPT_VERSIONS,
	type Objects,
	type Placement,
	UNCONFIRMED_TTL_MS,
	addedBytes,
	confirmedHolders,
	hashOf,
	holderRead,
	manifestKey,
	objectsText,
	placeFrom,
	placementReads,
	putVersionObjects,
	readObjects,
	shareReads,
	shareUsage,
	sharesFrom,
	uploadTo,
	versionDownload,
	versionKeys,
	versionObjects,
	versionUpload,
} from './pool'

// A share's versions: pushing one, reading one, and dropping old ones. Every version lists all of
// the share's files, so dropping older ones loses nothing.

export type VersionRow = {
	instance_id: string
	version: number
	version_hash: string
	bytes: number
	added: number | null
	ready: number
	created: string
}

const batchMissing = () =>
	new InvalidInput({ message: 'A batch of this push is missing. Push again.' })

const pushInFlight = () =>
	new PushInFlight({
		message: 'Another push of this instance is still uploading. Try again when it finishes.',
	})

/** A version's manifest as R2 stores it. Written from a checked push, so no reader checks it. */
const manifestObject = Effect.fn('sharing.versions.manifestObject')(function* (
	item: Pick<VersionRow, 'instance_id' | 'version'>,
) {
	const env = yield* Bindings
	const object = yield* Effect.promise(() =>
		env.FILES.get(manifestKey(item.instance_id, item.version)),
	)
	if (!object) return yield* NotFound.of('shareVersion')
	return object
})

/** The manifest of a version, parsed: a big one costs CPU, so only for what cannot stream it. */
export const readManifest = Effect.fn('sharing.versions.readManifest')(function* (
	item: Pick<VersionRow, 'instance_id' | 'version'>,
) {
	const object = yield* manifestObject(item)
	const text = yield* Effect.promise(() => object.text())
	return (yield* Effect.orDie(parseUnchecked(text))) as VersionManifest
})

/**
 * A version as the App reads it: the stored manifest plus what the pool adds. A member of a ready
 * version gets the confirmed holders and a fetch ticket; the owner of an unconfirmed one gets the
 * home and a store ticket, so a crashed push resumes, and how many members reported broken files.
 * A Core's read (`userId` null) gets no owner extras.
 */
export const versionResponse = Effect.fn('sharing.versions.versionResponse')(function* (
	item: InstanceRow,
	version: VersionRow,
	userId: string | null,
) {
	const manifest = new StoredManifest(yield* manifestObject(version))
	const ownerRead = item.owner_id === userId
	const files = version.version_hash !== EMPTY_ROOT
	const download =
		files && version.ready
			? yield* versionDownload(
					yield* confirmedHolders([item.home, item.replica], version.version_hash),
					version.version_hash,
				)
			: undefined
	const upload =
		files && !version.ready && ownerRead && item.home
			? yield* versionUpload(item.home, version.version_hash, version.bytes)
			: undefined
	const reports = ownerRead
		? yield* first<{
				content: number
			}>`SELECT COUNT(*) AS content FROM shared_instance_reports WHERE instance_id = ${item.id} AND version = ${version.version} AND kind = 'content'`
		: null
	return {
		manifest,
		version: version.version,
		ready: version.ready === 1,
		...(download ? { download } : {}),
		...(upload ? { upload } : {}),
		...(ownerRead ? { reports: { content: reports?.content ?? 0 } } : {}),
	} satisfies StreamedVersion
})

/** The newest complete version, or the one being uploaded when none is complete yet. */
const latestVersion = Effect.fn('sharing.versions.latestVersion')(function* (id: string) {
	const result =
		yield* first<VersionRow>`SELECT * FROM shared_instance_versions WHERE instance_id = ${id} ORDER BY ready DESC, version DESC LIMIT 1`
	if (!result) return yield* NotFound.of('shareWithoutVersion')
	return result
})

/**
 * Keeps the latest `KEPT_VERSIONS` complete versions and drops uploads abandoned before the
 * newest one, with their manifests. Deletes by name, so a push does not pay for listing the
 * instance's manifests. The Cores holding the files drop them at their next storage report.
 */
const pruneVersions = Effect.fn('sharing.versions.pruneVersions')(function* (id: string) {
	const env = yield* Bindings
	const results = yield* all<{
		version: number
	}>`DELETE FROM shared_instance_versions WHERE instance_id = ${id} AND (
				version < (SELECT MIN(version) FROM (SELECT version FROM shared_instance_versions WHERE instance_id = ${id} AND ready = 1 ORDER BY version DESC LIMIT ${KEPT_VERSIONS}))
				OR (ready = 0 AND version < (SELECT MAX(version) FROM shared_instance_versions WHERE instance_id = ${id} AND ready = 1)))
			RETURNING version`
	if (results.length)
		yield* Effect.promise(() =>
			env.FILES.delete(results.flatMap((row) => versionKeys(id, row.version))),
		)
})

/**
 * A version became ready: its home Core confirmed it holds the files. Invites waiting on
 * something to install go out, everyone who installed the share is told so their App shows the
 * update, and older versions are pruned.
 */
export const versionReady = Effect.fn('sharing.versions.versionReady')(function* (
	id: string,
	version: number,
) {
	const updated =
		yield* first`UPDATE shared_instance_versions SET ready = 1 WHERE instance_id = ${id} AND version = ${version} AND ready = 0 RETURNING 1`
	if (!updated) return
	yield* notifyReadyInvites(id)
	const results = yield* all<{
		user_id: string
	}>`SELECT user_id FROM shared_instance_users WHERE instance_id = ${id} AND joined_at IS NOT NULL UNION SELECT owner_id FROM shared_instances WHERE id = ${id} UNION SELECT p.user_id FROM ${Statement.literal(PLAYERS)} WHERE s.instance_id = ${id} AND p.joined_at IS NOT NULL`
	yield* notifyUsers(
		results.map((row) => row.user_id),
		id,
		'versions',
	)
	yield* pruneVersions(id)
})

/**
 * Where a push's batches wait for its last request, one push at a time. `.files` lists the files
 * of every batch so far as the manifest does, and `.objects` their objects, so each batch adds to
 * what the one before it left and the last request finds the whole push in two objects.
 */
const batchKey = (instanceId: string, batch: number) => `manifests/${instanceId}/batches/${batch}`
/** Everything a push may leave waiting, so one push clears what an abandoned one left. */
const batchKeys = (instanceId: string) =>
	Array.from({ length: Math.ceil(MAX_VERSION_FILES / PUSH_BATCH_FILES) }, (_, batch) => [
		`${batchKey(instanceId, batch)}.files`,
		`${batchKey(instanceId, batch)}.objects`,
	]).flat()

const FILES_START = '{"externalFiles":['

const NO_OBJECTS = { versionHash: EMPTY_ROOT, bytes: 0, hashes: '', sizes: '' } satisfies Objects

/** The objects of the push of `versionHash` up to and with batch `batch`. */
const batchObjects = Effect.fn('sharing.versions.batchObjects')(function* (
	instanceId: string,
	batch: number,
	versionHash: string,
) {
	const objects = yield* readObjects(`${batchKey(instanceId, batch)}.objects`)
	if (objects?.versionHash !== versionHash) return yield* batchMissing()
	return objects
})

/** `before` and the objects of `files`, which come after it in order. */
const withObjects = Effect.fn('sharing.versions.withObjects')(function* (
	before: Objects,
	files: readonly ExternalFile[],
) {
	const names = new Set(files.map((file) => `${file.fileType}:${file.fileName}`))
	if (names.size < files.length)
		return yield* new InvalidInput({ message: 'Duplicate external file' })
	const added = []
	let last = before.hashes.slice(-64)
	for (const file of files) {
		if (file.object < last)
			return yield* new InvalidInput({ message: 'Files must be sorted by object' })
		// Files with the same content share one object.
		if (file.object !== last) added.push(file)
		last = file.object
	}
	const sizes = added.map((file) => file.objectSize)
	return {
		...before,
		bytes: sizes.reduce((sum, size) => sum + size, before.bytes),
		hashes: before.hashes + added.map((file) => file.object).join(''),
		sizes: [before.sizes, ...sizes].filter((size) => size !== '').join(' '),
	} satisfies Objects
})

/**
 * Marks a batch's files list as part of the push of `versionHash`. Two Apps may push one share at
 * once, and the list and its objects are two writes, so each says whose it is.
 */
const listOf = (versionHash: string): R2PutOptions => ({ customMetadata: { versionHash } })

/** Writes the files list at `from`, of the push of `versionHash`, with `after` behind it to `to`. */
const extendFiles = Effect.fn('sharing.versions.extendFiles')(function* (
	versionHash: string,
	from: string,
	after: string,
	to: string,
) {
	const env = yield* Bindings
	const written = yield* writeR2(async () => {
		const files = await env.FILES.get(from)
		if (files?.customMetadata?.versionHash !== versionHash) return false
		const { readable, sent } = around('', files, after)
		await Promise.all([env.FILES.put(to, readable, listOf(versionHash)), sent])
		return true
	})
	// Another push of the share wrote its own batch here meanwhile, or finished and cleared them.
	if (!written) return yield* batchMissing()
})

/** An unconfirmed version created before this is no longer uploading: its store ticket ran out. */
const staleBefore = () => iso(nowMillis() - UNCONFIRMED_TTL_MS)

const uploadingVersion = (version: number, upload: VersionUpload | undefined): CreatedVersion => ({
	version,
	ready: false,
	...(upload ? { upload } : {}),
})

/** One batch of a push's files. Sent in order, each adds to what the last one left. */
export const addVersionFiles = Effect.fn('sharing.versions.addVersionFiles')(function* (
	item: InstanceRow,
	{ versionHash, batch, files }: VersionFiles,
) {
	const env = yield* Bindings
	yield* checkFiles(files)
	// The first batch learns what the last request would: another push is still uploading.
	if (batch === 0) {
		const other =
			yield* first`SELECT 1 FROM shared_instance_versions WHERE instance_id = ${item.id} AND ready = 0 AND created > ${staleBefore()} AND version_hash != ${versionHash}`
		if (other) return yield* pushInFlight()
	}
	const before = batch
		? yield* batchObjects(item.id, batch - 1, versionHash)
		: { ...NO_OBJECTS, versionHash }
	const objects = yield* withObjects(before, files)
	const key = batchKey(item.id, batch)
	const list = uncheckedJson(files).slice(1, -1)
	if (batch)
		yield* extendFiles(
			versionHash,
			`${batchKey(item.id, batch - 1)}.files`,
			`,${list}`,
			`${key}.files`,
		)
	else yield* writeR2(() => env.FILES.put(`${key}.files`, FILES_START + list, listOf(versionHash)))
	// Last, since the next request takes it to mean the batch is whole.
	yield* writeR2(() => env.FILES.put(`${key}.objects`, objectsText(objects)))
})

/**
 * The owner's App pushed: it sent the files, encrypted and named, in batches (`addVersionFiles`),
 * and gets back the home Core and a store ticket. The version is ready once that Core confirms. A
 * push of the same files as an unconfirmed version resumes it; other files wait until it is
 * confirmed or an hour old. `serverCore` homes the share (see `placeFrom`).
 */
export const createVersion = Effect.fn('sharing.versions.createVersion')(function* (
	item: InstanceRow,
	userId: string,
	push: NewInstanceVersion,
	core: string | null = null,
) {
	const env = yield* Bindings
	const sql = yield* D1Client
	const content = yield* checkContent(push.content)
	const objects = push.batches
		? yield* batchObjects(item.id, push.batches - 1, push.versionHash)
		: NO_OBJECTS
	const hash = yield* hashOf(objects)
	if (push.versionHash !== hash)
		return yield* new InvalidInput({ message: 'versionHash does not match the files' })
	const { bytes } = objects
	if (bytes > MAX_SHARE_BYTES) return yield* LimitReached.shareGigabytes(1)

	const store = Effect.fn('sharing.versions.store')(function* (version: number) {
		const end = `],"content":${uncheckedJson(content)},"versionHash":"${hash}"}`
		const key = manifestKey(item.id, version)
		if (push.batches)
			yield* extendFiles(hash, `${batchKey(item.id, push.batches - 1)}.files`, end, key)
		else yield* writeR2(() => env.FILES.put(key, FILES_START + end))
		yield* putVersionObjects(item.id, version, objects)
		yield* writeR2(() => env.FILES.delete(batchKeys(item.id)))
	})

	// Every D1 round trip costs CPU, so what the push depends on is read in one.
	const [uploading, members, rows, cores, own, offering] = yield* Effect.orDie(
		sql.batch([
			sql<VersionRow>`SELECT * FROM shared_instance_versions WHERE instance_id = ${item.id} AND ready = 0 AND created > ${staleBefore()} ORDER BY version DESC LIMIT 1`,
			sql`SELECT 1 FROM shared_instance_users WHERE instance_id = ${item.id} AND join_type != 'owner' UNION ALL SELECT 1 FROM ${sql.literal(PLAYERS)} WHERE s.instance_id = ${item.id} LIMIT 1`,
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
		const upload = bytes && item.home ? yield* versionUpload(item.home, hash, bytes) : undefined
		return uploadingVersion(pending.version, upload)
	}

	// Where the files go, and what they add to the owner's usage: the share's kept versions once
	// this one is ready and those beyond the owner's setting are dropped.
	let placement: Placement = item
	let added = bytes
	if (bytes) {
		placement = yield* placeFrom(userId, item, own, offering, {
			serverCore: core ?? push.serverCore ?? null,
			members: members.length > 0,
		})
		if (!placement.home)
			return yield* new NoStorage({
				message: 'No storage is available for shared files right now. Try again later.',
			})
		const ready = rows.filter((row) => row.id === item.id && row.ready === 1)
		const previous = ready.at(-1)?.version
		if (previous) added = addedBytes(objects, yield* versionObjects(item.id, previous))
		const counted = [placement.home, placement.replica].some(
			(id) => id !== null && !cores.some((core) => core.id === id),
		)
		if (counted) {
			const after = [...ready, { bytes, added }]
			const others = sharesFrom(rows, cores)
				.filter((other) => other.id !== item.id)
				.reduce((sum, other) => sum + other.used, 0)
			if (others + shareUsage(after.slice(-KEPT_VERSIONS)) > ALLOWANCE_BYTES)
				return yield* LimitReached.storageGigabytes(ALLOWANCE_BYTES / 1024 ** 3)
		}
	}
	const { home, replica } = placement
	const stale = staleBefore()
	// The number is allocated in the insert itself, so two pushes at once never share one, and
	// the insert refuses while another version is still uploading, so two pushes cannot both get
	// a store ticket. The row starts unready, so nobody reads it before its manifest is in R2; a
	// failed write takes the row back, and the share stays where its ready versions are.
	const [, [version], [homeCore], [held]] = yield* Effect.orDie(
		sql.batch([
			sql`UPDATE shared_instances SET home = ${home}, replica = ${replica} WHERE id = ${item.id} AND (home IS NOT ${home} OR replica IS NOT ${replica}) AND NOT EXISTS (SELECT 1 FROM shared_instance_versions WHERE instance_id = ${item.id} AND ready = 0 AND created > ${stale})`,
			sql<VersionRow>`INSERT INTO shared_instance_versions (instance_id,version,version_hash,bytes,added,ready,created,game_version,loader) SELECT ${item.id},COALESCE(m,0)+1,${hash},${bytes},${added},0,${now()},${content.gameVersion},${content.loader} FROM (SELECT MAX(version) AS m FROM shared_instance_versions WHERE instance_id = ${item.id}) WHERE NOT EXISTS (SELECT 1 FROM shared_instance_versions WHERE instance_id = ${item.id} AND ready = 0 AND created > ${stale}) RETURNING *`,
			holderRead(sql, home),
			sql`SELECT 1 FROM core_holdings WHERE core_id = ${home} AND version_hash = ${hash}`,
		]),
	)
	if (!version) return yield* pushInFlight()
	yield* store(version.version).pipe(
		Effect.onError(() =>
			Effect.orDie(
				sql.batch([
					sql`DELETE FROM shared_instance_versions WHERE instance_id = ${item.id} AND version = ${version.version}`,
					sql`UPDATE shared_instances SET home = ${item.home}, replica = ${item.replica} WHERE id = ${item.id} AND home IS ${home} AND replica IS ${replica}`,
				]),
			),
		),
	)
	// Ready at once with no files, or when the home already holds these exact objects.
	if (!bytes || held) {
		yield* versionReady(item.id, version.version)
		return { version: version.version, ready: true } satisfies CreatedVersion
	}
	return uploadingVersion(version.version, homeCore && (yield* uploadTo(homeCore, hash, bytes)))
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
		first<{
			version: number
		}>`SELECT version FROM shared_instance_versions WHERE instance_id = ${item.id} AND ready = 1 AND version ${Statement.literal(direction)} ${version.version} ORDER BY version ${Statement.literal(direction === '<' ? 'DESC' : 'ASC')} LIMIT 1`
	const [previous, next] = yield* Effect.all([neighbour('<'), neighbour('>')], {
		concurrency: 'unbounded',
	})
	const remove = sql`DELETE FROM shared_instance_versions WHERE instance_id = ${item.id} AND version = ${version.version}`
	if (previous && next) {
		const [after, before] = yield* Effect.all(
			[versionObjects(item.id, next.version), versionObjects(item.id, previous.version)],
			{ concurrency: 'unbounded' },
		)
		yield* Effect.orDie(
			sql.batch([
				remove,
				sql`UPDATE shared_instance_versions SET added = ${after ? addedBytes(after, before) : null} WHERE instance_id = ${item.id} AND version = ${next.version}`,
			]),
		)
	} else yield* Effect.orDie(sql.batch([remove]))
	yield* Effect.promise(() => env.FILES.delete(versionKeys(item.id, version.version)))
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

/**
 * A version a member reads: the latest without `version`. Members only see versions once they are
 * ready; the App reads the 404 as "never ready".
 */
export const memberVersion = Effect.fn('sharing.versions.memberVersion')(function* (
	item: InstanceRow,
	userId: string,
	version?: number,
) {
	if (item.quarantine) return yield* Forbidden.of('quarantined')
	if (version === undefined) return yield* latestVersion(item.id)
	const row = yield* versionRow(item.id, version)
	if (!row.ready && item.owner_id !== userId) return yield* NotFound.of('shareVersion')
	return row
})

export const versionHandlers = {
	GetLatestVersion: Effect.fn('sharing.versions.GetLatestVersion')(function* ({ id }) {
		const user = yield* sharer
		// A pending invitee reads it too: the App previews what an invite installs before accepting.
		const item = yield* readable(id, user.id, true)
		return yield* versionResponse(item, yield* memberVersion(item, user.id), user.id)
	}),
	GetVersion: Effect.fn('sharing.versions.GetVersion')(function* ({ id, version }) {
		const user = yield* sharer
		const item = yield* readable(id, user.id)
		return yield* versionResponse(item, yield* memberVersion(item, user.id, version), user.id)
	}),
	AddVersionFiles: Effect.fn('sharing.versions.AddVersionFiles')(function* ({ id, ...batch }) {
		const user = yield* sharer
		const item = yield* owned(id, user.id)
		if (item.quarantine) return yield* Forbidden.of('quarantined')
		yield* addVersionFiles(item, batch)
	}),
	CreateVersion: Effect.fn('sharing.versions.CreateVersion')(function* ({ id, ...push }) {
		const user = yield* sharer
		const item = yield* owned(id, user.id)
		if (item.quarantine) return yield* Forbidden.of('quarantined')
		return yield* createVersion(item, user.id, push)
	}),
	DeleteVersion: Effect.fn('sharing.versions.DeleteVersion')(function* ({ id, version }) {
		const user = yield* sharer
		const item = yield* owned(id, user.id)
		yield* deleteVersion(item, yield* memberVersion(item, user.id, version))
	}),
	ReportVersion: Effect.fn('sharing.versions.ReportVersion')(function* ({ id, version, ...fault }) {
		const user = yield* sharer
		const item = yield* readable(id, user.id)
		const row = yield* memberVersion(item, user.id, version)
		yield* reportVersion(item, row, user.id, fault)
	}),
} satisfies Handlers
