import { D1Client } from '@effect/sql-d1/D1Client'
import { heldJson, idList, movesJson } from '../common/json'
import type { PullOrder, StorageReport } from '@amberite/contracts/backend'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { nowIso, iso } from '../common/time'

import { all, run } from '../common/services'
import { versionReady } from '../sharing'
import {
	REPORT_FRESH_MS,
	UNCONFIRMED_TTL_MS,
	eligibleCores,
	holders,
	placeFrom,
} from '../sharing/pool'
import { pullTicket } from './tickets'

// A Core's storage report: what its store holds and how much room it has. It sends everything on
// starting and twice a day, and after an upload or a pull only what changed. The backend confirms
// the versions whose home it is and tells it which to drop, and on a full report also moves what
// it no longer offers room for and tells it what to pull. Only what changed is written.

/** Pull orders per report, so one report cannot ask a Core to copy everything at once. */
const MAX_PULLS = 20
/** A report that changed nothing still refreshes `reported` once it is this old. */
const REFRESH_MS = 12 * 3_600_000

type StoringCore = { id: string; owner_id: string }

/** Core, signed in: its storage now. */
export const reportStorage = Effect.fn('cores.storage.reportStorage')(function* (
	core: StoringCore,
	report: StorageReport,
) {
	const sql = yield* D1Client
	const nowText = yield* nowIso
	const refreshed = iso((yield* Clock.currentTimeMillis) - REFRESH_MS)
	const flag = (value: boolean) => (value ? 1 : 0)
	const roots = idList(report.versions.map((version) => version.root))
	const held = heldJson(report.versions)
	const gone = report.gone
		? sql`IN (SELECT value FROM json_each(${idList(report.gone)}))`
		: sql`NOT IN (SELECT value FROM json_each(${roots}))`
	const [, , , confirmed] = yield* Effect.orDie(
		sql.batch([
			sql`INSERT INTO core_storage (core_id,enabled,service,cap,used,free,egress_cap,egress_today,reported) VALUES (${core.id},${flag(report.enabled)},${flag(report.service)},${report.cap},${report.used},${report.free},${report.egressCap},${report.egressToday},${nowText})
				ON CONFLICT(core_id) DO UPDATE SET enabled = excluded.enabled, service = excluded.service, cap = excluded.cap, used = excluded.used, free = excluded.free, egress_cap = excluded.egress_cap, egress_today = excluded.egress_today, reported = excluded.reported
				WHERE (enabled,service,cap,used,free,egress_cap,egress_today) != (excluded.enabled,excluded.service,excluded.cap,excluded.used,excluded.free,excluded.egress_cap,excluded.egress_today) OR reported < ${refreshed}`,
			sql`DELETE FROM core_holdings WHERE core_id = ${core.id} AND version_hash ${gone}`,
			sql`INSERT INTO core_holdings (core_id,version_hash,bytes,confirmed) SELECT ${core.id}, value ->> 'root', value ->> 'bytes', ${nowText} FROM json_each(${held}) WHERE true
				ON CONFLICT(core_id,version_hash) DO UPDATE SET bytes = excluded.bytes, confirmed = excluded.confirmed WHERE bytes != excluded.bytes`,
			// Versions whose home this Core is and whose objects it now holds are ready. One pushed as
			// smaller than it is would count for less than it takes, so it never is.
			sql<{
				instance_id: string
				version: number
			}>`SELECT v.instance_id, v.version FROM json_each(${held}) r CROSS JOIN shared_instance_versions v ON v.version_hash = r.value ->> 'root' AND v.bytes >= r.value ->> 'bytes' AND v.ready = 0 JOIN shared_instances i ON i.id = v.instance_id AND i.home = ${core.id}`,
		]),
	)
	const pruned: string[] = []
	for (const row of confirmed) pruned.push(...(yield* versionReady(row.instance_id, row.version)))

	if (report.gone)
		return { drop: pruned.length ? yield* unneeded(core.id, pruned) : [], pull: [] }
	if (!report.enabled) yield* handOn(core)
	return { drop: yield* dropList(core.id), pull: yield* pullList(core.id) }
})

/**
 * Those of `hashes` this Core holds that no share homed or replicated on it keeps any more, for it
 * to drop. They stop counting as held at once: a push of the same files uploads them again.
 */
const unneeded = Effect.fn('cores.storage.unneeded')(function* (
	coreId: string,
	hashes: readonly string[],
) {
	const fresh = iso((yield* Clock.currentTimeMillis) - UNCONFIRMED_TTL_MS)
	const rows = yield* all<{
		version_hash: string
	}>`DELETE FROM core_holdings AS h WHERE h.core_id = ${coreId} AND h.version_hash IN (SELECT value FROM json_each(${idList(hashes)}))
			AND NOT EXISTS (SELECT 1 FROM shared_instance_versions v JOIN shared_instances i ON i.id = v.instance_id
				WHERE v.version_hash = h.version_hash AND (i.home = ${coreId} OR i.replica = ${coreId}) AND (v.ready = 1 OR v.created > ${fresh})) RETURNING version_hash`
	return rows.map((row) => row.version_hash)
})

/** Shares moved per report, so one report never carries more than it can place. */
const MAX_MOVES = 500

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
			AND i.home IS NOT NULL AND i.replica IS NOT NULL LIMIT ${MAX_MOVES}`
	if (!shares.length) return
	const owners = idList(shares.map((share) => share.owner_id))
	const holding = idList(shares.flatMap((share) => [share.home, share.replica]))
	const reported = iso((yield* Clock.currentTimeMillis) - REPORT_FRESH_MS)
	const sql = yield* D1Client
	const [own, offering] = yield* Effect.orDie(
		sql.batch([
			sql<{
				id: string
				owner_id: string
				enabled: number
			}>`SELECT c.id, c.owner_id, s.enabled FROM cores c JOIN core_storage s ON s.core_id = c.id WHERE c.owner_id IN (SELECT value FROM json_each(${owners})) AND s.reported > ${reported} AND c.cert_fingerprint IS NOT NULL`,
			sql<{
				id: string
				owner_id: string
			}>`SELECT c.id, c.owner_id FROM cores c JOIN core_storage s ON s.core_id = c.id WHERE s.enabled = 1 AND c.id IN (SELECT value FROM json_each(${holding}))`,
		]),
	)
	const eligible = yield* Effect.cached(eligibleCores)
	const moves: { id: string; home: string; replica: string | null }[] = []
	for (const share of shares) {
		const { home, replica } = yield* placeFrom(
			share.owner_id,
			share,
			own.filter((other) => other.owner_id === share.owner_id),
			offering.filter((other) => other.owner_id !== share.owner_id),
			{ serverCore: share.home, members: share.members === 1, eligible },
		)
		if (home) moves.push({ id: share.id, home, replica })
	}
	yield* run`UPDATE shared_instances SET home = m.value ->> 'home', replica = m.value ->> 'replica' FROM json_each(${movesJson(moves)}) m WHERE shared_instances.id = m.value ->> 'id'`
})

/**
 * Roots this Core holds that no share on it needs: not a kept version (ready, or still being
 * uploaded) of a share homed or replicated here, and not the newest version this Core itself
 * confirmed for such a share, so a replica keeps an old version until it holds a newer one. They
 * stop counting as held at once, as in `unneeded`.
 */
const dropList = Effect.fn('cores.storage.dropList')(function* (coreId: string) {
	const fresh = iso((yield* Clock.currentTimeMillis) - UNCONFIRMED_TTL_MS)
	const rows = yield* all<{
		version_hash: string
	}>`DELETE FROM core_holdings AS h WHERE h.core_id = ${coreId}
			AND h.version_hash NOT IN (
				SELECT v.version_hash FROM shared_instance_versions v JOIN shared_instances i ON i.id = v.instance_id
				WHERE (i.home = ${coreId} OR i.replica = ${coreId}) AND (v.ready = 1 OR v.created > ${fresh}))
			AND h.version_hash NOT IN (
				SELECT v.version_hash FROM shared_instance_versions v JOIN shared_instances i ON i.id = v.instance_id
				WHERE (i.home = ${coreId} OR i.replica = ${coreId})
				AND v.version = (SELECT MAX(v2.version) FROM shared_instance_versions v2 JOIN core_holdings h2 ON h2.core_id = ${coreId} AND h2.version_hash = v2.version_hash WHERE v2.instance_id = i.id)) RETURNING version_hash`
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
