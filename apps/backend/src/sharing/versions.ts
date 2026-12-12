import { D1Client } from '@effect/sql-d1/D1Client'
import { externalFilesJson, versionContentJson } from '../common/json'
import { iso, nowMillis } from '../common/time'
import { Statement } from 'effect/sql'
import {
	Conflict,
	type CreatedVersion,
	type ExternalFile,
	type FaultKind,
	type InstanceVersion,
	InvalidInput,
	LimitReached,
	MAX_VERSION_FILES,
	type NewInstanceVersion,
	NoStorage,
	NotFound,
	PushInFlight,
	type VersionFiles,
	VersionManifest,
} from '@amberite/contracts/backend'
import {
	ALLOWANCE_BYTES,
	MAX_SHARE_BYTES,
	PUSH_BATCH_FILES,
} from '@amberite/contracts/schema/protocol'
import { Clock, Effect, Schema } from 'effect'

import { notifyUsers } from '../common/notifications'
import { all, Bindings, first, run } from '../common/services'
import type { Handlers } from '../served'
import { type InstanceRow, PLAYERS, now, owned, quarantined, readable, sharer } from './access'
import { notifyReadyInvites } from './invites'
import { checkContent, checkFiles } from './parse'
import {
	EMPTY_ROOT,
	KEPT_VERSIONS,
	UNCONFIRMED_TTL_MS,
	addedBytes,
	confirmedHolders,
	manifestKey,
	ownerShares,
	place,
	putVersion,
	shareUsage,
	versionBytes,
	versionDownload,
	versionHash,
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

const versionNotFound = (message = 'Shared version was not found') => new NotFound({ message })
const pushInFlight = () =>
	new PushInFlight({
		message: 'Another push of this instance is still uploading. Try again when it finishes.',
	})

/** The manifest of a version, as stored in R2. */
const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(VersionManifest))

export const readManifest = Effect.fn('sharing.versions.readManifest')(function* (
	item: Pick<VersionRow, 'instance_id' | 'version'>,
) {
	const env = yield* Bindings
	const text = yield* Effect.promise(async () =>
		(await env.FILES.get(manifestKey(item.instance_id, item.version)))?.text(),
	)
	if (text === undefined) return yield* versionNotFound()
	// Stored by `createVersion` from a checked push, so one that does not decode is a defect.
	return yield* Effect.orDie(decodeManifest(text))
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
	const manifest = yield* readManifest(version)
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
	} satisfies InstanceVersion
})

/** The newest complete version, or the one being uploaded when none is complete yet. */
const latestVersion = Effect.fn('sharing.versions.latestVersion')(function* (id: string) {
	const result =
		yield* first<VersionRow>`SELECT * FROM shared_instance_versions WHERE instance_id = ${id} ORDER BY ready DESC, version DESC LIMIT 1`
	if (!result) return yield* versionNotFound('Shared instance has no version')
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

/** A push's answer. Only the owner pushes, so a version that is not ready gets a store ticket. */
const created = Effect.fn('sharing.versions.created')(function* (
	item: InstanceRow,
	version: VersionRow,
) {
	const upload =
		version.version_hash !== EMPTY_ROOT && !version.ready && item.home
			? yield* versionUpload(item.home, version.version_hash, version.bytes)
			: undefined
	return {
		version: version.version,
		ready: version.ready === 1,
		...(upload ? { upload } : {}),
	} satisfies CreatedVersion
})

/** Where batch `batch` of the share's push waits for its last request. One push at a time. */
const batchKey = (instanceId: string, batch: number) => `manifests/${instanceId}/batches/${batch}`
/** Every batch a push may send, so one push clears what an abandoned one left. */
const batchKeys = (instanceId: string) =>
	Array.from({ length: Math.ceil(MAX_VERSION_FILES / PUSH_BATCH_FILES) }, (_, batch) =>
		batchKey(instanceId, batch),
	)

/** A line per file: its object, the object's size and its name. Names hold no line breaks. */
const fileLines = (files: readonly ExternalFile[]) =>
	files.map((file) => `${file.object} ${file.objectSize} ${file.fileType}:${file.fileName}`)

/** Files as the manifest lists them, which the last request joins without reading them. */
const listed = (files: readonly ExternalFile[]) => externalFilesJson(files).slice(1, -1)

/** An unconfirmed version younger than its store ticket, which is still being uploaded. */
const pendingVersion = (id: string) =>
	Effect.map(
		first<VersionRow>`SELECT * FROM shared_instance_versions WHERE instance_id = ${id} AND ready = 0 ORDER BY version DESC LIMIT 1`,
		(row) => ({ row, fresh: !!row && Date.parse(row.created) > nowMillis() - UNCONFIRMED_TTL_MS }),
	)

/**
 * A batch of a push too large for one request. It waits in R2, as the version's hash, its
 * `fileLines` and its `listed` files, a line each, for the push's last request.
 */
export const addVersionFiles = Effect.fn('sharing.versions.addVersionFiles')(function* (
	item: InstanceRow,
	{ versionHash, batch, files }: VersionFiles,
) {
	const env = yield* Bindings
	yield* checkFiles(files)
	// The first batch learns what the last request would: another push is still uploading.
	if (batch === 0) {
		const pending = yield* pendingVersion(item.id)
		if (pending.fresh && pending.row?.version_hash !== versionHash) return yield* pushInFlight()
	}
	const text = [versionHash, ...fileLines(files), listed(files)].join('\n')
	yield* Effect.promise(() => env.FILES.put(batchKey(item.id, batch), text))
})

/** The pushed files: the earlier batches', then the last request's. */
const pushedFiles = Effect.fn('sharing.versions.pushedFiles')(function* (
	item: InstanceRow,
	push: NewInstanceVersion,
) {
	const env = yield* Bindings
	const batches = yield* Effect.promise(() =>
		Promise.all(
			Array.from({ length: push.batches }, async (_, batch) =>
				(await env.FILES.get(batchKey(item.id, batch)))?.text(),
			),
		),
	)
	const lines: string[] = []
	const lists: string[] = []
	for (const text of batches) {
		const batch = text?.split('\n')
		if (batch?.[0] !== push.versionHash)
			return yield* new InvalidInput({ message: 'A batch of this push is missing. Push again.' })
		for (let line = 1; line < batch.length - 1; line++) lines.push(batch[line])
		lists.push(batch[batch.length - 1])
	}
	lines.push(...fileLines(push.files))
	lists.push(listed(push.files))
	return { lines, list: lists.filter(Boolean).join(',') }
})

/**
 * The owner's App pushed: it sends the files, encrypted and named, those past one request's in
 * batches first (`addVersionFiles`), and gets back the home Core and a store ticket. The version
 * is ready once that Core confirms. A push of the same files as an unconfirmed version resumes it;
 * other files wait until it is confirmed or an hour old. `serverCore` homes the share (see `place`).
 */
export const createVersion = Effect.fn('sharing.versions.createVersion')(function* (
	item: InstanceRow,
	userId: string,
	push: NewInstanceVersion,
	core: string | null = null,
) {
	const env = yield* Bindings
	yield* checkFiles(push.files)
	const content = yield* checkContent(push.content)
	const { lines, list } = yield* pushedFiles(item, push)
	if (lines.length > MAX_VERSION_FILES)
		return yield* new LimitReached({
			message: `A shared instance can hold at most ${MAX_VERSION_FILES} files`,
		})
	const names = new Set<string>()
	const objects = new Map<string, number>()
	for (const line of lines) {
		const space = line.indexOf(' ', 65)
		const name = line.slice(space + 1)
		if (names.has(name)) return yield* new InvalidInput({ message: 'Duplicate external file' })
		names.add(name)
		objects.set(line.slice(0, 64), Number(line.slice(65, space)))
	}
	const hash = yield* versionHash(objects.keys())
	if (lines.length && push.versionHash !== hash)
		return yield* new InvalidInput({ message: 'versionHash does not match the files' })
	const bytes = versionBytes(objects)
	if (bytes > MAX_SHARE_BYTES)
		return yield* new LimitReached({
			message: 'A shared instance can hold at most 1 GB of files',
		})
	const serverCore = core ?? push.serverCore ?? null
	const manifest = `{"content":${versionContentJson(content)},"versionHash":"${hash}","externalFiles":[${list}]}`
	const store = Effect.fn('sharing.versions.store')(function* (version: number) {
		yield* putVersion(item.id, version, manifest, objects)
		yield* Effect.promise(() => env.FILES.delete(batchKeys(item.id)))
	})
	const removeRow = (version: number) =>
		run`DELETE FROM shared_instance_versions WHERE instance_id = ${item.id} AND version = ${version}`

	// One push at a time: an unconfirmed version younger than its store ticket is still being
	// uploaded, unless this push is the same version again, which resumes it.
	const pending = yield* pendingVersion(item.id)
	if (pending.row) {
		if (pending.fresh && pending.row.version_hash === hash) {
			yield* store(pending.row.version)
			return yield* created(item, pending.row)
		}
		if (pending.fresh) return yield* pushInFlight()
		yield* removeRow(pending.row.version)
	}

	// Where the files go, and what they add to the owner's usage: the share's kept versions once
	// this one is ready and those beyond the owner's setting are dropped.
	let share = item
	let added = bytes
	if (bytes) {
		const members =
			yield* first`SELECT 1 FROM shared_instance_users WHERE instance_id = ${item.id} AND join_type != 'owner' UNION ALL SELECT 1 FROM ${Statement.literal(PLAYERS)} WHERE s.instance_id = ${item.id} LIMIT 1`
		const placement = yield* place(
			userId,
			{ home: item.home, replica: item.replica },
			{ serverCore, members: members !== null },
		)
		if (!placement.home)
			return yield* new NoStorage({
				message: 'No storage is available for shared files right now. Try again later.',
			})
		const ready = yield* all<
			Pick<VersionRow, 'version' | 'bytes' | 'added'>
		>`SELECT version, bytes, added FROM shared_instance_versions WHERE instance_id = ${item.id} AND ready = 1 ORDER BY version`
		const previous = ready.at(-1)
		if (previous) added = addedBytes(objects, yield* versionObjects(item.id, previous.version))
		const [shares, own] = yield* Effect.all(
			[ownerShares(userId), all<{ id: string }>`SELECT id FROM cores WHERE owner_id = ${userId}`],
			{ concurrency: 'unbounded' },
		)
		const counted = [placement.home, placement.replica].some(
			(id) => id !== null && !own.some((core) => core.id === id),
		)
		if (counted) {
			const after = [...ready, { bytes, added }]
			const others = shares
				.filter((other) => other.id !== item.id)
				.reduce((sum, other) => sum + other.used, 0)
			if (others + shareUsage(after.slice(-KEPT_VERSIONS)) > ALLOWANCE_BYTES)
				return yield* new LimitReached({
					message: `This push needs more than your ${ALLOWANCE_BYTES / 1024 ** 3} GB of shared storage. Delete old versions to free space.`,
				})
		}
		if (placement.home !== item.home || placement.replica !== item.replica) {
			yield* run`UPDATE shared_instances SET home = ${placement.home}, replica = ${placement.replica} WHERE id = ${item.id}`
			share = { ...item, ...placement }
		}
	}
	const home = share.home
	// The number is allocated in the insert itself, so two pushes at once never share one, and
	// the insert refuses while another version is still uploading, so two pushes cannot both get
	// a store ticket. The row starts unready, so nobody reads it before its manifest is in R2; a
	// failed write takes the row back.
	const version =
		yield* first<VersionRow>`INSERT INTO shared_instance_versions (instance_id,version,version_hash,bytes,added,ready,created) SELECT ${item.id},COALESCE(m,0)+1,${hash},${bytes},${added},0,${now()} FROM (SELECT MAX(version) AS m FROM shared_instance_versions WHERE instance_id = ${item.id}) WHERE NOT EXISTS (SELECT 1 FROM shared_instance_versions WHERE instance_id = ${item.id} AND ready = 0 AND created > ${iso((yield* Clock.currentTimeMillis) - UNCONFIRMED_TTL_MS)}) RETURNING *`
	if (!version) return yield* pushInFlight()
	yield* store(version.version).pipe(Effect.onError(() => removeRow(version.version)))
	// Ready at once with no files, or when the home already holds these exact objects.
	const held =
		bytes && home
			? yield* first`SELECT 1 FROM core_holdings WHERE core_id = ${home} AND version_hash = ${hash}`
			: null
	if (!bytes || held) {
		yield* versionReady(item.id, version.version)
		version.ready = 1
	}
	return yield* created(share, version)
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
		return yield* new Conflict({
			message: version.ready
				? 'The current version cannot be deleted.'
				: 'This version is still uploading.',
		})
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
				sql`UPDATE shared_instance_versions SET added = ${addedBytes(after, before)} WHERE instance_id = ${item.id} AND version = ${next.version}`,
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
	if (!row) return yield* versionNotFound()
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
	if (item.quarantine) return yield* quarantined()
	if (version === undefined) return yield* latestVersion(item.id)
	const row = yield* versionRow(item.id, version)
	if (!row.ready && item.owner_id !== userId) return yield* versionNotFound()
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
		if (item.quarantine) return yield* quarantined()
		yield* addVersionFiles(item, batch)
	}),
	CreateVersion: Effect.fn('sharing.versions.CreateVersion')(function* ({ id, ...push }) {
		const user = yield* sharer
		const item = yield* owned(id, user.id)
		if (item.quarantine) return yield* quarantined()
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
