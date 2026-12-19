import { D1Client } from '@effect/sql-d1/D1Client'
import { idList } from '../common/json'
import type { PullOrder, StorageReport } from '@amberite/contracts/backend'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { nowIso, iso } from '../common/time'

import { all, first, run } from '../common/services'
import { versionReady } from '../sharing'
import { UNCONFIRMED_TTL_MS, holders, place } from '../sharing/pool'
import { pullTicket } from './tickets'

// A Core's storage report: what its store holds and how much room it has, sent after every
// completed upload or pull and once an hour. The backend confirms the versions whose home it is,
// tells it which versions to drop and which to pull, and writes only what changed.

/** Pull orders per report, so one report cannot ask a Core to copy everything at once. */
const MAX_PULLS = 20
/** A report that changed nothing still refreshes `reported` once it is this old. */
const REFRESH_MS = 12 * 3_600_000

interface StorageRow {
	core_id: string
	enabled: number
	service: number
	cap: number
	used: number
	free: number
	egress_cap: number
	egress_today: number
	reported: string
}

const STORAGE_FIELDS = [
	'enabled',
	'service',
	'cap',
	'used',
	'free',
	'egress_cap',
	'egress_today',
] as const

type StoringCore = { id: string; owner_id: string }

/** Core, signed in: its storage now. */
export const reportStorage = Effect.fn('cores.storage.reportStorage')(function* (
	core: StoringCore,
	report: StorageReport,
) {
	const sql = yield* D1Client
	const next = {
		enabled: report.enabled ? 1 : 0,
		service: report.service ? 1 : 0,
		cap: report.cap,
		used: report.used,
		free: report.free,
		egress_cap: report.egressCap,
		egress_today: report.egressToday,
	}
	const versions = new Map(report.versions.map((version) => [version.root, version.bytes]))
	const nowText = yield* nowIso

	const stored = yield* first<StorageRow>`SELECT * FROM core_storage WHERE core_id = ${core.id}`
	const changed =
		!stored ||
		STORAGE_FIELDS.some((field) => stored[field] !== next[field]) ||
		Date.parse(stored.reported) < (yield* Clock.currentTimeMillis) - REFRESH_MS
	const held = yield* all<{
		version_hash: string
		bytes: number
	}>`SELECT version_hash, bytes FROM core_holdings WHERE core_id = ${core.id}`
	const before = new Map(held.map((row) => [row.version_hash, row.bytes]))
	const statements = [
		...(changed
			? [
					sql`INSERT OR REPLACE INTO core_storage (core_id,enabled,service,cap,used,free,egress_cap,egress_today,reported) VALUES (${core.id},${next.enabled},${next.service},${next.cap},${next.used},${next.free},${next.egress_cap},${next.egress_today},${nowText})`,
				]
			: []),
		...held
			.filter((row) => !versions.has(row.version_hash))
			.map(
				(row) =>
					sql`DELETE FROM core_holdings WHERE core_id = ${core.id} AND version_hash = ${row.version_hash}`,
			),
		...[...versions]
			.filter(([root, bytes]) => before.get(root) !== bytes)
			.map(
				([root, bytes]) =>
					sql`INSERT OR REPLACE INTO core_holdings (core_id,version_hash,bytes,confirmed) VALUES (${core.id},${root},${bytes},${nowText})`,
			),
	]
	if (statements.length) yield* Effect.orDie(sql.batch(statements))

	// Versions whose home this Core is and whose objects it now holds are ready.
	const newRoots = [...versions.keys()].filter((root) => !before.has(root))
	if (newRoots.length) {
		const confirmed = yield* all<{
			instance_id: string
			version: number
		}>`SELECT v.instance_id, v.version FROM shared_instance_versions v JOIN shared_instances i ON i.id = v.instance_id WHERE v.ready = 0 AND i.home = ${core.id} AND v.version_hash IN (SELECT value FROM json_each(${idList(newRoots)}))`
		for (const row of confirmed) yield* versionReady(row.instance_id, row.version)
	}

	if (!next.enabled) yield* handOn(core)

	return { drop: yield* dropList(core.id), pull: yield* pullList(core.id) }
})

/**
 * A Core with storage off runs privately, so other people's shares on it move to Cores that
 * offer storage, and it drops them once they are gone from it. Only a share with another holder
 * moves now: the new Core copies from that one. A share held here alone stays until its owner's
 * next push puts it somewhere else.
 */
const handOn = Effect.fn('cores.storage.handOn')(function* (core: StoringCore) {
	const shares = yield* all<{
		id: string
		owner_id: string
		home: string
		replica: string
		members: number
	}>`SELECT i.id, i.owner_id, i.home, i.replica,
				(EXISTS (SELECT 1 FROM shared_instance_users m WHERE m.instance_id = i.id AND m.join_type != 'owner')
					OR EXISTS (SELECT 1 FROM hosted_server_players p JOIN hosted_servers s USING (core_id, server_id) WHERE s.instance_id = i.id)) AS members
			FROM shared_instances i WHERE (i.home = ${core.id} OR i.replica = ${core.id}) AND i.owner_id != ${core.owner_id}
			AND i.home IS NOT NULL AND i.replica IS NOT NULL`
	for (const share of shares) {
		const placement = yield* place(share.owner_id, share, {
			serverCore: share.home,
			members: share.members === 1,
		})
		if (!placement.home) continue
		yield* run`UPDATE shared_instances SET home = ${placement.home}, replica = ${placement.replica} WHERE id = ${share.id}`
	}
})

/**
 * Roots this Core holds that no share on it needs: not a kept version (ready, or still being
 * uploaded) of a share homed or replicated here, and not the newest version this Core itself
 * confirmed for such a share, so a replica keeps an old version until it holds a newer one.
 */
const dropList = Effect.fn('cores.storage.dropList')(function* (coreId: string) {
	const fresh = iso((yield* Clock.currentTimeMillis) - UNCONFIRMED_TTL_MS)
	const rows = yield* all<{
		version_hash: string
	}>`SELECT h.version_hash FROM core_holdings h WHERE h.core_id = ${coreId}
			AND h.version_hash NOT IN (
				SELECT v.version_hash FROM shared_instance_versions v JOIN shared_instances i ON i.id = v.instance_id
				WHERE (i.home = ${coreId} OR i.replica = ${coreId}) AND (v.ready = 1 OR v.created > ${fresh}))
			AND h.version_hash NOT IN (
				SELECT v.version_hash FROM shared_instance_versions v JOIN shared_instances i ON i.id = v.instance_id
				WHERE (i.home = ${coreId} OR i.replica = ${coreId})
				AND v.version = (SELECT MAX(v2.version) FROM shared_instance_versions v2 JOIN core_holdings h2 ON h2.core_id = ${coreId} AND h2.version_hash = v2.version_hash WHERE v2.instance_id = i.id))`
	return rows.map((row) => row.version_hash)
})

/**
 * Versions this Core should hold but does not, each with a pull ticket for the other holder that
 * has it: every kept ready version of every share homed or replicated here, newest first.
 */
const pullList = Effect.fn('cores.storage.pullList')(function* (coreId: string) {
	const rows = yield* all<{
		version_hash: string
		source: string
	}>`SELECT DISTINCT v.version_hash, CASE WHEN i.home = ${coreId} THEN i.replica ELSE i.home END AS source
			FROM shared_instance_versions v JOIN shared_instances i ON i.id = v.instance_id
			WHERE (i.home = ${coreId} OR i.replica = ${coreId}) AND v.ready = 1
			AND v.version_hash NOT IN (SELECT version_hash FROM core_holdings WHERE core_id = ${coreId})
			AND EXISTS (SELECT 1 FROM core_holdings s WHERE s.version_hash = v.version_hash AND s.core_id = CASE WHEN i.home = ${coreId} THEN i.replica ELSE i.home END)
			ORDER BY v.created DESC LIMIT ${MAX_PULLS}`
	const sources = yield* holders([...new Set(rows.map((row) => row.source))])
	const orders: PullOrder[] = []
	for (const row of rows) {
		const source = sources.find((core) => core.id === row.source)
		if (source)
			orders.push({
				root: row.version_hash,
				ticket: yield* pullTicket(coreId, row.version_hash, source),
			})
	}
	return orders
})
