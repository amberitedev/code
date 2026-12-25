import { D1Client } from '@effect/sql-d1/D1Client'
import { idList, movesJson, rowsJson } from '../common/json'
import type { StorageReport } from '@amberite/contracts/backend'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { nowIso, iso } from '../common/time'

import { all, run } from '../common/services'
import { versionReady } from '../sharing'
import { REPORT_FRESH_MS, eligibleCores, placeFrom } from '../sharing/pool'
import { dropList, dropUnneeded, pullList } from './orders'

// A Core's storage report: everything its store holds on starting and twice a day, and only what
// changed after an upload or a pull. It confirms versions, and the answer is what to drop, and on a
// full report what to pull. What changes between reports goes over the Core's link (`orders.ts`).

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
	const held = rowsJson(report.versions)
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
			// Versions whose home this Core is and whose objects it now holds are ready.
			sql<{
				instance_id: string
				version: number
			}>`SELECT v.instance_id, v.version FROM json_each(${held}) r CROSS JOIN shared_instance_versions v ON v.version_hash = r.value ->> 'root' AND v.ready = 0 JOIN shared_instances i ON i.id = v.instance_id AND i.home = ${core.id}`,
		]),
	)
	const pruned: string[] = []
	for (const row of confirmed) pruned.push(...(yield* versionReady(row.instance_id, row.version)))

	if (report.gone) {
		const dropped = yield* dropUnneeded(pruned.map((hash) => ({ core_id: core.id, hash })))
		return { drop: dropped.map((row) => row.version_hash), pull: [] }
	}
	if (!report.enabled) yield* handOn(core)
	const dropped = yield* dropList(core.id)
	return { drop: dropped.map((row) => row.version_hash), pull: yield* pullList(core.id) }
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
