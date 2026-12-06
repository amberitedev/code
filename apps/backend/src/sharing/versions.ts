import type {
	InstanceVersion,
	NewInstanceVersion,
	VersionFault,
	VersionManifest,
} from '@amberite/contracts/schema/backend'
import { ALLOWANCE_BYTES, MAX_SHARE_BYTES } from '@amberite/contracts/schema/protocol'
import { Effect } from 'effect'

import { invalid, refuse } from '../common/failure'
import { notifyUsers } from '../common/notifications'
import { Bindings, Db } from '../common/services'
import type { Handlers } from '../served'
import { type InstanceRow, PLAYERS, now, owner, quarantined, readable, sharer } from './access'
import { notifyReadyInvites } from './invites'
import { checkNewVersion } from './parse'
import {
	EMPTY_ROOT,
	KEPT_VERSIONS,
	UNCONFIRMED_TTL_MS,
	addedBytes,
	confirmedHolders,
	manifestKey,
	ownerShares,
	place,
	shareUsage,
	versionBytes,
	versionDownload,
	versionHash,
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

const versionNotFound = () => refuse('version_not_found', 'Shared version was not found')
const pushInFlight = () =>
	refuse(
		'push_in_flight',
		'Another push of this instance is still uploading. Try again when it finishes.',
	)

/** The manifest of a version, as stored in R2. */
export const readManifest = (item: Pick<VersionRow, 'instance_id' | 'version'>) =>
	Effect.gen(function* () {
		const env = yield* Bindings
		const text = yield* Effect.promise(async () =>
			(await env.FILES.get(manifestKey(item.instance_id, item.version)))?.text(),
		)
		if (text === undefined) return yield* versionNotFound()
		const manifest: VersionManifest = JSON.parse(text)
		return manifest
	})

/**
 * A version as the App reads it: the stored manifest plus what the pool adds.
 * A member of a ready version gets the confirmed holders and a fetch ticket; the owner of an
 * unconfirmed one gets the home and a store ticket, so a crashed push resumes; the owner also
 * sees how many members reported broken files. A Core's read (`userId` null) gets no owner
 * extras: its push takes the store ticket from creating the version.
 */
export const versionResponse = (item: InstanceRow, version: VersionRow, userId: string | null) =>
	Effect.gen(function* () {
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
			? yield* Effect.flatMap(Db, (db) =>
					db.first<{ content: number }>(
						"SELECT COUNT(*) AS content FROM shared_instance_reports WHERE instance_id = ? AND version = ? AND kind = 'content'",
						item.id,
						version.version,
					),
				)
			: null
		return {
			...manifest,
			version: version.version,
			ready: version.ready === 1,
			...(download ? { download } : {}),
			...(upload ? { upload } : {}),
			...(ownerRead ? { reports: { content: reports?.content ?? 0 } } : {}),
		} satisfies InstanceVersion
	})

/** The newest complete version, or the one being uploaded when none is complete yet. */
const latestVersion = (id: string) =>
	Effect.gen(function* () {
		const db = yield* Db
		const result = yield* db.first<VersionRow>(
			'SELECT * FROM shared_instance_versions WHERE instance_id = ? ORDER BY ready DESC, version DESC LIMIT 1',
			id,
		)
		if (!result) return yield* refuse('version_not_found', 'Shared instance has no version')
		return result
	})

/**
 * Keeps the latest `KEPT_VERSIONS` complete versions and drops uploads abandoned before the
 * newest one, with their manifests. Deletes by name, so a push does not pay for listing the
 * instance's manifests. The Cores holding the files drop them at their next storage report.
 */
const pruneVersions = (id: string) =>
	Effect.gen(function* () {
		const env = yield* Bindings
		const db = yield* Db
		const results = yield* db.all<{ version: number }>(
			`DELETE FROM shared_instance_versions WHERE instance_id = ?1 AND (
				version < (SELECT MIN(version) FROM (SELECT version FROM shared_instance_versions WHERE instance_id = ?1 AND ready = 1 ORDER BY version DESC LIMIT ?2))
				OR (ready = 0 AND version < (SELECT MAX(version) FROM shared_instance_versions WHERE instance_id = ?1 AND ready = 1)))
			RETURNING version`,
			id,
			KEPT_VERSIONS,
		)
		if (results.length)
			yield* Effect.promise(() =>
				env.FILES.delete(results.map((row) => manifestKey(id, row.version))),
			)
	})

/**
 * A version became ready: its home Core confirmed it holds the files. Invites waiting on
 * something to install go out, everyone who installed the share is told so their App shows the
 * update, and older versions are pruned.
 */
export const versionReady = (id: string, version: number) =>
	Effect.gen(function* () {
		const db = yield* Db
		const result = yield* db.run(
			'UPDATE shared_instance_versions SET ready = 1 WHERE instance_id = ? AND version = ? AND ready = 0',
			id,
			version,
		)
		if (!result.changes) return
		yield* notifyReadyInvites(id)
		const results = yield* db.all<{ user_id: string }>(
			`SELECT user_id FROM shared_instance_users WHERE instance_id = ?1 AND joined_at IS NOT NULL UNION SELECT owner_id FROM shared_instances WHERE id = ?1 UNION SELECT p.user_id FROM ${PLAYERS} WHERE s.instance_id = ?1 AND p.joined_at IS NOT NULL`,
			id,
		)
		yield* notifyUsers(
			results.map((row) => row.user_id),
			id,
			'shared_instance_versions',
		)
		yield* pruneVersions(id)
	})

/**
 * The owner's App pushed: it sends the manifest with every file already encrypted and named, and
 * gets back the home Core and a store ticket to upload to. The version is ready once that Core
 * confirms. A push with the same files as an unconfirmed version resumes it; one with other files
 * waits until that version is confirmed or an hour old. `server_core` names the owner's Core
 * running a server of this instance, where the share is then homed (see `place`). A Core pushing
 * its own server's share passes itself as `core`, which is that server's Core.
 */
export const createVersion = (
	item: InstanceRow,
	userId: string,
	{ server_core, ...body }: NewInstanceVersion,
	core: string | null = null,
) =>
	Effect.gen(function* () {
		const env = yield* Bindings
		const db = yield* Db
		const external = body.external_files
		const manifest: VersionManifest = {
			...body,
			version_hash: yield* versionHash(external.map((file) => file.object)),
		}
		if (external.length && body.version_hash !== manifest.version_hash)
			return yield* invalid('version_hash does not match the files')
		const bytes = versionBytes(external)
		if (bytes > MAX_SHARE_BYTES)
			return yield* refuse('share_too_large', 'A shared instance can hold at most 1 GB of files')
		const serverCore = core ?? server_core ?? null
		const putManifest = (version: number) =>
			Effect.promise(() => env.FILES.put(manifestKey(item.id, version), JSON.stringify(manifest)))
		const removeRow = (version: number) =>
			db.run(
				'DELETE FROM shared_instance_versions WHERE instance_id = ? AND version = ?',
				item.id,
				version,
			)

		// One push at a time: an unconfirmed version younger than its store ticket is still being
		// uploaded, unless this push is the same version again, which resumes it.
		const pending = yield* db.first<VersionRow>(
			'SELECT * FROM shared_instance_versions WHERE instance_id = ? AND ready = 0 ORDER BY version DESC LIMIT 1',
			item.id,
		)
		if (pending) {
			const fresh = Date.parse(pending.created) > Date.now() - UNCONFIRMED_TTL_MS
			if (fresh && pending.version_hash === manifest.version_hash) {
				yield* putManifest(pending.version)
				return yield* versionResponse(item, pending, userId)
			}
			if (fresh) return yield* pushInFlight()
			yield* removeRow(pending.version)
		}

		// Where the files go, and what they add to the owner's usage: the share's kept versions once
		// this one is ready and those beyond the owner's setting are dropped.
		let share = item
		let added = bytes
		if (bytes) {
			const members = yield* db.first(
				`SELECT 1 FROM shared_instance_users WHERE instance_id = ?1 AND join_type != 'owner' UNION ALL SELECT 1 FROM ${PLAYERS} WHERE s.instance_id = ?1 LIMIT 1`,
				item.id,
			)
			const placement = yield* place(
				userId,
				{ home: item.home, replica: item.replica },
				{ serverCore, members: members !== null },
			)
			if (!placement.home)
				return yield* refuse(
					'no_storage',
					'No storage is available for shared files right now. Try again later.',
				)
			const ready = yield* db.all<Pick<VersionRow, 'version' | 'bytes' | 'added'>>(
				'SELECT version, bytes, added FROM shared_instance_versions WHERE instance_id = ? AND ready = 1 ORDER BY version',
				item.id,
			)
			const previous = ready.at(-1)
			if (previous)
				added = addedBytes(
					new Map(external.map((file) => [file.object, file.object_size])),
					yield* versionObjects(item.id, previous.version),
				)
			const [shares, own] = yield* Effect.all(
				[
					ownerShares(userId),
					db.all<{ id: string }>('SELECT id FROM cores WHERE owner_id = ?', userId),
				],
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
					return yield* refuse(
						'storage_quota',
						`This push needs more than your ${ALLOWANCE_BYTES / 1024 ** 3} GB of shared storage. Delete old versions to free space.`,
					)
			}
			if (placement.home !== item.home || placement.replica !== item.replica) {
				yield* db.run(
					'UPDATE shared_instances SET home = ?, replica = ? WHERE id = ?',
					placement.home,
					placement.replica,
					item.id,
				)
				share = { ...item, ...placement }
			}
		}
		const home = share.home
		// The number is allocated in the insert itself, so two pushes at once never share one, and
		// the insert refuses while another version is still uploading, so two pushes cannot both get
		// a store ticket. The row starts unready, so nobody reads it before its manifest is in R2; a
		// failed write takes the row back.
		const version = yield* db.first<VersionRow>(
			'INSERT INTO shared_instance_versions (instance_id,version,version_hash,bytes,added,ready,created) SELECT ?1,COALESCE(m,0)+1,?2,?3,?6,0,?4 FROM (SELECT MAX(version) AS m FROM shared_instance_versions WHERE instance_id = ?1) WHERE NOT EXISTS (SELECT 1 FROM shared_instance_versions WHERE instance_id = ?1 AND ready = 0 AND created > ?5) RETURNING *',
			item.id,
			manifest.version_hash,
			bytes,
			now(),
			new Date(Date.now() - UNCONFIRMED_TTL_MS).toISOString(),
			added,
		)
		if (!version) return yield* pushInFlight()
		yield* putManifest(version.version).pipe(Effect.onError(() => removeRow(version.version)))
		// Ready at once with no files, or when the home already holds these exact objects.
		const held =
			bytes && home
				? yield* db.first(
						'SELECT 1 FROM core_holdings WHERE core_id = ? AND version_hash = ?',
						home,
						manifest.version_hash,
					)
				: null
		if (!bytes || held) {
			yield* versionReady(item.id, version.version)
			version.ready = 1
		}
		return yield* versionResponse(share, version, userId)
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
	fault: VersionFault,
) =>
	Effect.flatMap(Db, (db) =>
		db.run(
			'INSERT OR REPLACE INTO shared_instance_reports (instance_id,version,user_id,core_id,kind,created) VALUES (?,?,?,?,?,?)',
			item.id,
			version.version,
			userId,
			fault.core_id,
			fault.kind,
			now(),
		),
	)

/**
 * The owner deletes an older version to free space. The current version, which members install,
 * stays, and so does one still uploading. The next version's added bytes are counted again
 * against the version before the deleted one, so usage stays right.
 */
const deleteVersion = (item: InstanceRow, version: VersionRow) =>
	Effect.gen(function* () {
		const env = yield* Bindings
		const db = yield* Db
		const current = yield* latestVersion(item.id)
		if (!version.ready || current.version === version.version)
			return yield* refuse(
				'current_version',
				version.ready
					? 'The current version cannot be deleted.'
					: 'This version is still uploading.',
			)
		const neighbour = (direction: '<' | '>') =>
			db.first<{ version: number }>(
				`SELECT version FROM shared_instance_versions WHERE instance_id = ? AND ready = 1 AND version ${direction} ? ORDER BY version ${direction === '<' ? 'DESC' : 'ASC'} LIMIT 1`,
				item.id,
				version.version,
			)
		const [previous, next] = yield* Effect.all([neighbour('<'), neighbour('>')], {
			concurrency: 'unbounded',
		})
		const remove = db.prepare(
			'DELETE FROM shared_instance_versions WHERE instance_id = ? AND version = ?',
			item.id,
			version.version,
		)
		if (previous && next) {
			const [after, before] = yield* Effect.all(
				[versionObjects(item.id, next.version), versionObjects(item.id, previous.version)],
				{ concurrency: 'unbounded' },
			)
			yield* db.batch([
				remove,
				db.prepare(
					'UPDATE shared_instance_versions SET added = ? WHERE instance_id = ? AND version = ?',
					addedBytes(after, before),
					item.id,
					next.version,
				),
			])
		} else yield* db.batch([remove])
		yield* Effect.promise(() => env.FILES.delete(manifestKey(item.id, version.version)))
	})

const versionRow = (id: string, version: number) =>
	Effect.gen(function* () {
		const db = yield* Db
		const row = yield* db.first<VersionRow>(
			'SELECT * FROM shared_instance_versions WHERE instance_id = ? AND version = ?',
			id,
			version,
		)
		if (!row) return yield* versionNotFound()
		return row
	})

/**
 * A version a member reads: the latest without `version`. Members only see versions once they are
 * ready; the App reads the 404 as "never ready".
 */
export const memberVersion = (item: InstanceRow, userId: string, version?: number) =>
	Effect.gen(function* () {
		if (item.quarantine) return yield* quarantined()
		if (version === undefined) return yield* latestVersion(item.id)
		const row = yield* versionRow(item.id, version)
		if (!row.ready && item.owner_id !== userId) return yield* versionNotFound()
		return row
	})

export const versionHandlers = {
	GetLatestVersion: ({ id }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			// A pending invitee reads it too: the App previews what an invite installs before accepting.
			const item = yield* readable(id, user.id, true)
			return yield* versionResponse(item, yield* memberVersion(item, user.id), user.id)
		}),
	GetVersion: ({ id, version }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const item = yield* readable(id, user.id)
			return yield* versionResponse(item, yield* memberVersion(item, user.id, version), user.id)
		}),
	CreateVersion: ({ id, ...push }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const item = yield* readable(id, user.id)
			if (item.quarantine) return yield* quarantined()
			yield* owner(item, user.id)
			return yield* createVersion(item, user.id, yield* checkNewVersion(push))
		}),
	DeleteVersion: ({ id, version }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const item = yield* readable(id, user.id)
			const row = yield* memberVersion(item, user.id, version)
			yield* owner(item, user.id)
			yield* deleteVersion(item, row)
		}),
	ReportVersion: ({ id, version, ...fault }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const item = yield* readable(id, user.id)
			const row = yield* memberVersion(item, user.id, version)
			yield* reportVersion(item, row, user.id, fault)
		}),
} satisfies Handlers
