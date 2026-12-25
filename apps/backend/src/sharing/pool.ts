import { D1Client } from '@effect/sql-d1/D1Client'
import { Statement } from 'effect/sql'
import { idList } from '../common/json'
import { iso, nowMillis } from '../common/time'
import {
	NotFound,
	type StoredShare,
	type VersionDownload,
	type VersionUpload,
} from '@amberite/contracts/backend'
import type { StoreHost } from '@amberite/contracts/tickets'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Random from 'effect/Random'

import { isPrivateHost } from '../common/address'
import { all, Bindings } from '../common/services'
import { fetchTicket, storeTicket } from '../cores/tickets'

// The pool side of sharing: which Core holds a share, the manifest an owner's App sends, and the
// tickets that let Apps talk to stores. The backend never carries a file byte: it keeps manifests
// in R2, one row per version in D1, and signs tickets.

/** Ready versions a share keeps, files included. */
export const KEPT_VERSIONS = 5
/** How long an unconfirmed version blocks the next push: the store ticket's life. */
export const UNCONFIRMED_TTL_MS = 60 * 60_000
/** A Core that has not reported its storage for this long takes no new shares. */
export const REPORT_FRESH_MS = 2 * 86_400_000
/** The hash of a version with no files: SHA-256 of nothing. */
export const EMPTY_ROOT = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

export type VersionRow = {
	instance_id: string
	version: number
	version_hash: string
	bytes: number
	added: number | null
	ready: number
	created: string
	/** How many objects the version has, and how long its preview is: where its parts are in R2. */
	objects: number
	preview: number
}

/** A version's distinct objects: their hashes one after the other, sorted, and the size of each. */
export type Objects = { hashes: Uint8Array; sizes: Uint32Array }

/** What a push's attachment spends on each object: its hash, and its size. */
export const HASH_BYTES = 32
const SIZE_BYTES = 4
export const ENTRY_BYTES = HASH_BYTES + SIZE_BYTES

/** Where R2 keeps a version: the attachment its push came with, as it came. */
export const versionKey = (instanceId: string, version: number) =>
	`manifests/${instanceId}/${version}`

type StoredVersionRow = Pick<VersionRow, 'instance_id' | 'version' | 'objects' | 'preview'>

/** Part of a stored version, from `offset` for `length` bytes or to its end. */
const part = Effect.fn('sharing.pool.part')(function* (
	version: StoredVersionRow,
	offset: number,
	length?: number,
) {
	const env = yield* Bindings
	const object = yield* Effect.promise(() =>
		env.FILES.get(versionKey(version.instance_id, version.version), {
			range: length === undefined ? { offset } : { offset, length },
		}),
	)
	if (!object) return yield* NotFound.of('shareVersion')
	return { object, body: object.body, size: length ?? object.size - offset }
})

/** The version's `VersionManifest`, to send without reading it. */
export const manifestOf = (version: StoredVersionRow) =>
	part(version, version.objects * ENTRY_BYTES + version.preview)

/** The version's `VersionPreview`, to send without reading it. */
export const previewOf = (version: StoredVersionRow) =>
	part(version, version.objects * ENTRY_BYTES, version.preview)

/** The version's objects: their hashes, sorted, and sizes. Null when R2 has lost it. */
export const objectsOf = Effect.fn('sharing.pool.objectsOf')(
	function* (version: StoredVersionRow) {
		if (!version.objects) return { hashes: new Uint8Array(), sizes: new Uint32Array() }
		const { object } = yield* part(version, 0, version.objects * ENTRY_BYTES)
		const stored = new Uint8Array(yield* Effect.promise(() => object.arrayBuffer()))
		return {
			hashes: stored.subarray(0, version.objects * HASH_BYTES),
			sizes: sizesOf(stored, version.objects),
		}
	},
	Effect.catchTags({ NotFound: () => Effect.succeed(null) }),
)

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

/** Orders the hash at `a` in `left` and the one at `b` in `right`, four bytes at a time. */
const compareHashes = (left: DataView, a: number, right: DataView, b: number) => {
	for (let index = 0; index < HASH_BYTES; index += 4) {
		const difference = left.getUint32(a + index) - right.getUint32(b + index)
		if (difference) return difference
	}
	return 0
}

/** The bytes of the objects that are not in `before`: one walk, since both are sorted. */
export function addedBytes(
	{ hashes, sizes }: Objects,
	before: Uint8Array = new Uint8Array(),
): number {
	const next = viewOf(hashes)
	const last = viewOf(before)
	let added = 0
	let old = 0
	for (let index = 0; index < sizes.length; index++) {
		let order = 1
		while (old < before.length) {
			order = compareHashes(last, old, next, index * HASH_BYTES)
			if (order >= 0) break
			old += HASH_BYTES
		}
		if (order) added += sizes[index]!
	}
	return added
}

/** The sizes behind the hashes in a push's attachment, little endian as every Worker is. */
export const sizesOf = (attachment: Uint8Array, objects: number) => {
	const start = objects * HASH_BYTES
	return new Uint32Array(attachment.slice(start, start + objects * SIZE_BYTES).buffer)
}

/** A `HolderRow` of the Core `c`. */
export const HOLDER_COLUMNS =
	'c.id, c.address, c.public_address AS publicAddress, c.cert_fingerprint AS certFingerprint'

type Candidate = StoreHost & { owner_id: string; room: number }

/** Placement draws from this many Cores, however many offer storage. */
const MAX_CANDIDATES = 50

/**
 * Cores that may take a new share. Only the ones that reported last, which the index
 * `core_storage_open` gives without reading the rest: every Core reports twice a day, so each gets
 * its turn.
 */
export const eligibleCores = Effect.gen(function* () {
	const env = yield* Bindings
	const local = env.LOCAL_DEV === 'true'
	const service = Statement.literal(
		local ? '' : 'AND s.service = 1 AND c.public_address IS NOT NULL',
	)
	const rows =
		yield* all<Candidate>`SELECT ${Statement.literal(HOLDER_COLUMNS)}, c.owner_id, s.cap - s.used AS room FROM core_storage s JOIN cores c ON c.id = s.core_id WHERE s.enabled = 1 AND s.cap > s.used AND s.reported > ${iso((yield* Clock.currentTimeMillis) - REPORT_FRESH_MS)} ${service} AND c.cert_fingerprint IS NOT NULL ORDER BY s.reported DESC LIMIT ${MAX_CANDIDATES}`
	if (local) return rows
	return rows.filter(
		(core) => core.publicAddress && !isPrivateHost(new URL(core.publicAddress).hostname),
	)
})

/** A share's two copies. Either is null while it has none. */
export type Placement = { home: string | null; replica: string | null }

/** One of `cores` drawn by free space, so a new large disk does not take every share at once. */
function draw(cores: Candidate[], exclude: string[], roll: number): string | null {
	const open = cores.filter((core) => !exclude.includes(core.id))
	const total = open.reduce((sum, core) => sum + core.room, 0)
	if (!total) return null
	let left = roll * total
	for (const core of open) {
		left -= core.room
		if (left < 0) return core.id
	}
	return open[open.length - 1]?.id ?? null
}

/** What `placeFrom` decides from, for a caller to read with whatever else it needs. */
export const placementReads = (sql: D1Client, ownerId: string, shareId: string) =>
	[
		sql<{
			id: string
			enabled: number
		}>`SELECT c.id, s.enabled FROM cores c JOIN core_storage s ON s.core_id = c.id WHERE c.owner_id = ${ownerId} AND s.reported > ${iso(nowMillis() - REPORT_FRESH_MS)} AND c.cert_fingerprint IS NOT NULL`,
		sql<{
			id: string
		}>`SELECT c.id FROM cores c JOIN core_storage s ON s.core_id = c.id WHERE s.enabled = 1 AND c.owner_id != ${ownerId} AND c.id IN (SELECT home FROM shared_instances WHERE id = ${shareId} UNION ALL SELECT replica FROM shared_instances WHERE id = ${shareId})`,
	] as const

/**
 * Where a share's two copies go. A share whose instance has a server on `serverCore` is homed
 * there; the rest live on other people's Cores, or the owner's when no one else's can take them.
 * A share with no members takes no replica. `home` is null when no Core can take the share.
 * `own` and `offering` are what `placementReads` read.
 */
export const placeFrom = Effect.fn('sharing.pool.placeFrom')(function* (
	ownerId: string,
	current: Placement,
	own: readonly { id: string; enabled: number }[],
	offering: readonly { id: string }[],
	{
		serverCore,
		members,
		// Read only when a copy needs a new Core, so a push whose copies stay put reads no other Core.
		eligible = eligibleCores,
	}: { serverCore: string | null; members: boolean; eligible?: typeof eligibleCores },
) {
	const privateCores = own.filter((core) => !core.enabled).map((core) => core.id)
	if (privateCores.length) {
		const home =
			[serverCore, current.home].find((id) => id && privateCores.includes(id)) ?? privateCores[0]
		return { home: home ?? null, replica: null } satisfies Placement
	}
	const server = own.find((core) => core.id === serverCore)?.id ?? null
	const kept = [current.home, current.replica].filter(
		(id): id is string => id !== null && offering.some((core) => core.id === id),
	)
	const open = yield* Effect.cached(eligible)
	const candidates = (mine: boolean) =>
		Effect.map(open, (cores) => cores.filter((core) => (core.owner_id === ownerId) === mine))
	// With no one else's Core to take it, the owner's own Core that offers storage does, as the
	// pool's first Core must for its owner; a later push moves it once another Core can.
	const roll = yield* Random.next
	const home =
		server ??
		kept[0] ??
		draw(yield* candidates(false), [], roll) ??
		draw(yield* candidates(true), [], roll)
	if (!home || !members) return { home, replica: null } satisfies Placement
	return {
		home,
		replica: kept.find((id) => id !== home) ?? draw(yield* candidates(false), [home], roll),
	} satisfies Placement
})

/** A Core as `cores` holds it: one that does not serve HTTPS yet has no fingerprint. */
export type HolderRow = Omit<StoreHost, 'certFingerprint'> & { certFingerprint: string | null }

/** The rows among `rows` with these ids, in the given order, that the App can reach. */
export function reachable(ids: (string | null)[], rows: readonly HolderRow[]): StoreHost[] {
	return ids.flatMap((id) =>
		rows.flatMap(({ certFingerprint, ...row }) =>
			row.id === id && certFingerprint !== null ? [{ ...row, certFingerprint }] : [],
		),
	)
}

/** The Core `uploadTo` takes, for a caller to read with whatever else it needs. */
export const holderRead = (sql: D1Client, id: string | null) =>
	sql<HolderRow>`SELECT ${sql.literal(HOLDER_COLUMNS)} FROM cores c WHERE c.id = ${id}`

/** The Cores with these ids, in the given order, as the App reaches them. */
export const holders = Effect.fn('sharing.pool.holders')(function* (ids: (string | null)[]) {
	const wanted = ids.filter((id): id is string => id !== null)
	if (!wanted.length) return []
	const rows =
		yield* all<HolderRow>`SELECT ${Statement.literal(HOLDER_COLUMNS)} FROM cores c WHERE c.id IN (SELECT value FROM json_each(${idList(wanted)}))`
	return reachable(wanted, rows)
})

/** What a member needs to fetch a ready version: who holds it and a fetch ticket for it. */
export const versionDownload = (holderList: StoreHost[], root: string) =>
	Effect.map(
		fetchTicket(
			holderList.map((core) => core.id),
			root,
		),
		(ticket): VersionDownload => ({ holders: holderList, ticket }),
	)

/** What the owner needs to upload a version to `core`: that Core and a store ticket for it. */
export const uploadTo = Effect.fn('sharing.pool.uploadTo')(function* (
	{ certFingerprint, ...core }: HolderRow,
	root: string,
	bytes: number,
) {
	if (certFingerprint === null) return undefined
	const { ticket, expires } = yield* storeTicket(core.id, root, bytes)
	return { core: { ...core, certFingerprint }, ticket, expires } satisfies VersionUpload
})

/**
 * What the owner needs to upload a version to its home. None once that Core is gone; the owner's
 * next push places the share again.
 */
export const versionUpload = Effect.fn('sharing.pool.versionUpload')(function* (
	homeId: string,
	root: string,
	bytes: number,
) {
	const [core] = yield* holders([homeId])
	return core && (yield* uploadTo(core, root, bytes))
})

/** A kept version as usage counts it, oldest first. */
export type CountedVersion = { bytes: number; added: number | null }

/**
 * A share's usage: its oldest kept version whole, plus what each later one added. A file is
 * counted once however many versions keep it, unless it left and came back.
 */
export function shareUsage(versions: CountedVersion[]): number {
	return versions.reduce(
		(sum, version, index) => sum + (index === 0 ? version.bytes : (version.added ?? version.bytes)),
		0,
	)
}

type ShareRow = {
	id: string
	name: string
	home: string | null
	replica: string | null
	version: number | null
	bytes: number
	added: number | null
	ready: number
	created: string
	objects: number
	preview: number
}

/** What `sharesFrom` makes shares of, for a caller to read with whatever else it needs. */
export const shareReads = (sql: D1Client, ownerId: string) =>
	[
		sql<ShareRow>`SELECT i.id, i.name, i.home, i.replica, v.version, v.bytes, v.added, v.ready, v.created, v.objects, v.preview
			FROM shared_instances i LEFT JOIN shared_instance_versions v ON v.instance_id = i.id AND (v.ready = 1 OR v.created > ${iso(nowMillis() - UNCONFIRMED_TTL_MS)})
			WHERE i.owner_id = ${ownerId} ORDER BY i.created, i.id, v.version`,
		sql<{ id: string }>`SELECT id FROM cores WHERE owner_id = ${ownerId}`,
	] as const

/**
 * Every share an account owns, with its kept versions: the ready ones, and one still uploading
 * within its store ticket's life, so pushes to several shares at once cannot each see the others
 * as empty. `rows` and `own` are what `shareReads` read.
 */
export function sharesFrom(
	rows: readonly ShareRow[],
	own: readonly { id: string }[],
): StoredShare[] {
	const ownIds = new Set(own.map((core) => core.id))
	const shares = new Map<
		string,
		StoredShare & { versions: StoredShare['versions'][number][]; kept: CountedVersion[] }
	>()
	for (const row of rows) {
		let share = shares.get(row.id)
		if (!share) {
			share = {
				id: row.id,
				name: row.name,
				counted: [row.home, row.replica].some((id) => id !== null && !ownIds.has(id)),
				used: 0,
				size: 0,
				cores: [row.home, row.replica].filter((id): id is string => id !== null && ownIds.has(id)),
				versions: [],
				kept: [],
			}
			shares.set(row.id, share)
		}
		if (row.version === null) continue
		share.kept.push({ bytes: row.bytes, added: row.added })
		share.versions.unshift({
			version: row.version,
			created: row.created,
			bytes: row.bytes,
			ready: row.ready === 1,
			current: false,
		})
	}
	return [...shares.values()].map(({ kept, ...share }): StoredShare => {
		const current = share.versions.findIndex((version) => version.ready)
		const versions = share.versions.map((version, index) => ({
			...version,
			current: index === current,
		}))
		const size = shareUsage(kept)
		return { ...share, versions, size, used: share.counted ? size : 0 }
	})
}
