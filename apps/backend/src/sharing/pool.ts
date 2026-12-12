import { Statement } from 'effect/sql'
import type {
	StoreHost,
	StoredShare,
	VersionDownload,
	VersionUpload,
} from '@amberite/contracts/backend'
import { Effect } from 'effect'

import { isPrivateHost } from '../common/address'
import { all, Bindings } from '../common/services'
import { fetchTicket, storeTicket } from '../cores/tickets'

// The pool side of sharing: which Core holds a share, the manifest an owner's App sends, and the
// tickets that let Apps talk to stores. The backend never
// carries a file byte: it keeps manifests in R2, one row per version in D1, and signs tickets.

/** Ready versions a share keeps, files included. */
export const KEPT_VERSIONS = 5
/** How long an unconfirmed version blocks the next push: the store ticket's life. */
export const UNCONFIRMED_TTL_MS = 60 * 60_000
/** A Core that has not reported its storage for this long takes no new shares. */
const REPORT_FRESH_MS = 2 * 86_400_000
/** The hash of a version with no files: SHA-256 of nothing. */
export const EMPTY_ROOT = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

export const manifestKey = (instanceId: string, version: number) =>
	`manifests/${instanceId}/${version}`

/**
 * A version's objects beside its manifest, an `object size` line each, so a push counts what it
 * adds without reading a manifest of thousands of files.
 */
const objectsKey = (instanceId: string, version: number) =>
	`${manifestKey(instanceId, version)}.objects`

/** Everything R2 keeps of a version. */
export const versionKeys = (instanceId: string, version: number) => [
	manifestKey(instanceId, version),
	objectsKey(instanceId, version),
]

/** Stores a version: its manifest, as JSON text, and its objects by size. */
export const putVersion = (
	instanceId: string,
	version: number,
	manifest: string,
	objects: Map<string, number>,
) =>
	Effect.gen(function* () {
		const env = yield* Bindings
		const list = Array.from(objects, ([object, size]) => `${object} ${size}`).join('\n')
		yield* Effect.promise(() =>
			Promise.all([
				env.FILES.put(manifestKey(instanceId, version), manifest),
				env.FILES.put(objectsKey(instanceId, version), list),
			]),
		)
	})

const hex = (bytes: ArrayBuffer) =>
	Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')

/** Each lowercase hex digit's value, by character code. */
const HEX_DIGITS = new Uint8Array(128)
for (let digit = 0; digit < 16; digit++) HEX_DIGITS['0123456789abcdef'.charCodeAt(digit)] = digit

/** A version's hash: the hash of its distinct object hashes, sorted, as raw bytes. */
export const versionHash = (objects: Iterable<string>) => {
	const sorted = [...new Set(objects)].sort()
	// Decoded by character code: a version has up to 4,096 objects, and slicing and parsing each
	// costs a push's last request several ms.
	const bytes = new Uint8Array(sorted.length * 32)
	let at = 0
	for (const object of sorted)
		for (let char = 0; char < 64; char += 2)
			bytes[at++] =
				(HEX_DIGITS[object.charCodeAt(char)]! << 4) | HEX_DIGITS[object.charCodeAt(char + 1)]!
	return Effect.promise(() => crypto.subtle.digest('SHA-256', bytes)).pipe(Effect.map(hex))
}

/** The bytes of a version's distinct objects. */
export function versionBytes(objects: Map<string, number>): number {
	let total = 0
	for (const size of objects.values()) total += size
	return total
}

const HOLDER_COLUMNS =
	'id, address, public_address AS publicAddress, cert_fingerprint AS certFingerprint'

type Candidate = StoreHost & { owner_id: string; room: number }

/**
 * Cores that may take a new share: storage on, running as a service with a public address that is
 * not on a private network (neither required in local development), room under their cap, and a
 * storage report within two days.
 */
const eligibleCores = Effect.gen(function* () {
	const env = yield* Bindings
	const local = env.LOCAL_DEV === 'true'
	const rows =
		yield* all<Candidate>`SELECT c.${Statement.literal(HOLDER_COLUMNS.replaceAll(', ', ', c.'))}, c.owner_id, s.cap - s.used AS room FROM cores c JOIN core_storage s ON s.core_id = c.id WHERE s.enabled = 1 AND s.cap > s.used AND s.reported > ${new Date(Date.now() - REPORT_FRESH_MS).toISOString()} AND (${local ? 1 : 0} OR (s.service = 1 AND c.public_address IS NOT NULL)) AND c.cert_fingerprint IS NOT NULL`
	if (local) return rows
	return rows.filter(
		(core) => core.publicAddress && !isPrivateHost(new URL(core.publicAddress).hostname),
	)
})

/** A share's two copies. Either is null while it has none. */
export type Placement = { home: string | null; replica: string | null }

/** One of `cores` drawn by free space, so a new large disk does not take every share at once. */
function draw(cores: Candidate[], exclude: string[]): string | null {
	const open = cores.filter((core) => !exclude.includes(core.id))
	const total = open.reduce((sum, core) => sum + core.room, 0)
	if (!total) return null
	let left = Math.random() * total
	for (const core of open) {
		left -= core.room
		if (left < 0) return core.id
	}
	return open[open.length - 1]?.id ?? null
}

/**
 * Where a share's two copies go. An owner with a
 * private Core, one with storage off, keeps every share there alone. Otherwise a share whose
 * instance has a server on `serverCore`, one of the owner's Cores, is homed there, and the rest
 * live on other people's Cores, or on the owner's own when no one else's can take them. A share
 * with no members takes no replica: only its server reads it. Copies on a Core that still qualifies stay put, so a push moves nothing it need not.
 * `home` is null when no Core can take the share.
 */
export const place = (
	ownerId: string,
	current: Placement,
	{ serverCore, members }: { serverCore: string | null; members: boolean },
) =>
	Effect.gen(function* () {
		const own = yield* all<{
			id: string
			enabled: number
		}>`SELECT c.id, s.enabled FROM cores c JOIN core_storage s ON s.core_id = c.id WHERE c.owner_id = ${ownerId} AND s.reported > ${new Date(Date.now() - REPORT_FRESH_MS).toISOString()} AND c.cert_fingerprint IS NOT NULL`
		const privateCores = own.filter((core) => !core.enabled).map((core) => core.id)
		if (privateCores.length) {
			const home =
				[serverCore, current.home].find((id) => id && privateCores.includes(id)) ?? privateCores[0]
			return { home: home ?? null, replica: null } satisfies Placement
		}
		const server = own.find((core) => core.id === serverCore)?.id ?? null
		const held = [current.home, current.replica].filter((id): id is string => id !== null)
		const offering = held.length
			? new Set(
					(yield* all<{
						id: string
					}>`SELECT c.id FROM cores c JOIN core_storage s ON s.core_id = c.id WHERE s.enabled = 1 AND c.owner_id != ${ownerId} AND c.id IN (SELECT value FROM json_each(${JSON.stringify(held)}))`).map(
						(row) => row.id,
					),
				)
			: new Set<string>()
		const kept = held.filter((id) => offering.has(id))
		// Read only when a copy needs a new Core, so a push whose copies stay put reads no other Core.
		const eligible = yield* Effect.cached(eligibleCores)
		const candidates = (mine: boolean) =>
			Effect.map(eligible, (cores) => cores.filter((core) => (core.owner_id === ownerId) === mine))
		// With no one else's Core to take it, the owner's own Core that offers storage does, as the
		// pool's first Core must for its owner; a later push moves it once another Core can.
		const home =
			server ?? kept[0] ?? draw(yield* candidates(false), []) ?? draw(yield* candidates(true), [])
		if (!home || !members) return { home, replica: null } satisfies Placement
		return {
			home,
			replica: kept.find((id) => id !== home) ?? draw(yield* candidates(false), [home]),
		} satisfies Placement
	})

/** A Core as `cores` holds it: one that does not serve HTTPS yet has no fingerprint. */
type HolderRow = Omit<StoreHost, 'certFingerprint'> & { certFingerprint: string | null }

/** The rows among `rows` with these ids, in the given order, that the App can reach. */
function reachable(ids: string[], rows: readonly HolderRow[]): StoreHost[] {
	return ids.flatMap((id) =>
		rows.flatMap(({ certFingerprint, ...row }) =>
			row.id === id && certFingerprint !== null ? [{ ...row, certFingerprint }] : [],
		),
	)
}

/** The Cores with these ids, in the given order, as the App reaches them. */
export const holders = (ids: (string | null)[]) =>
	Effect.gen(function* () {
		const wanted = ids.filter((id): id is string => id !== null)
		if (!wanted.length) return []
		const rows =
			yield* all<HolderRow>`SELECT ${Statement.literal(HOLDER_COLUMNS)} FROM cores WHERE id IN (SELECT value FROM json_each(${JSON.stringify(wanted)}))`
		return reachable(wanted, rows)
	})

/** The Cores that confirmed holding `root` among `ids`. */
export const confirmedHolders = (ids: (string | null)[], root: string) =>
	Effect.gen(function* () {
		const wanted = ids.filter((id): id is string => id !== null)
		if (!wanted.length) return []
		const rows =
			yield* all<HolderRow>`SELECT ${Statement.literal(HOLDER_COLUMNS.replaceAll(', ', ', c.').replace('id', 'c.id'))} FROM cores c JOIN core_holdings h ON h.core_id = c.id WHERE h.version_hash = ${root} AND c.id IN (SELECT value FROM json_each(${JSON.stringify(wanted)}))`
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

/**
 * What the owner needs to upload a version: the home Core and a store ticket for it. None once
 * that Core is gone; the owner's next push places the share again.
 */
export const versionUpload = (homeId: string, root: string, bytes: number) =>
	Effect.gen(function* () {
		const [core] = yield* holders([homeId])
		if (!core) return undefined
		const { ticket, expires } = yield* storeTicket(core.id, root, bytes)
		return { core, ticket, expires } satisfies VersionUpload
	})

/** The objects of a stored version, by size. */
export const versionObjects = (instanceId: string, version: number) =>
	Effect.gen(function* () {
		const env = yield* Bindings
		const list = yield* Effect.promise(async () =>
			(await env.FILES.get(objectsKey(instanceId, version)))?.text(),
		)
		const objects = new Map<string, number>()
		if (list)
			for (const line of list.split('\n')) objects.set(line.slice(0, 64), Number(line.slice(65)))
		return objects
	})

/** The bytes of `objects` that `before` did not have. */
export function addedBytes(objects: Map<string, number>, before: Map<string, number>): number {
	let added = 0
	for (const [object, size] of objects) if (!before.has(object)) added += size
	return added
}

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

/**
 * Every share `ownerId` owns, with its kept versions: the ready ones, and one still uploading
 * within its store ticket's life, so pushes to several shares at once cannot each see the others
 * as empty.
 */
export const ownerShares = (ownerId: string) =>
	Effect.gen(function* () {
		const [rows, own] = yield* Effect.all(
			[
				all<{
					id: string
					name: string
					home: string | null
					replica: string | null
					version: number | null
					bytes: number
					added: number | null
					ready: number
					created: string
				}>`SELECT i.id, i.name, i.home, i.replica, v.version, v.bytes, v.added, v.ready, v.created
				FROM shared_instances i LEFT JOIN shared_instance_versions v ON v.instance_id = i.id AND (v.ready = 1 OR v.created > ${new Date(Date.now() - UNCONFIRMED_TTL_MS).toISOString()})
				WHERE i.owner_id = ${ownerId} ORDER BY i.created, i.id, v.version`,
				all<{ id: string }>`SELECT id FROM cores WHERE owner_id = ${ownerId}`,
			],
			{ concurrency: 'unbounded' },
		)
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
					cores: [row.home, row.replica].filter(
						(id): id is string => id !== null && ownIds.has(id),
					),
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
	})
