import { D1Client } from '@effect/sql-d1/D1Client'
import type { PullOrder, StorageAnswer } from '@amberite/contracts/backend'
import * as Arr from 'effect/Array'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import type { Statement } from 'effect/sql'

import { rowsJson } from '../common/json'
import { all, Bindings, run } from '../common/services'
import { iso } from '../common/time'
import { UNCONFIRMED_TTL_MS, holders } from '../sharing/pool'
import { pullTicket } from './tickets'

// What a Core's store is told to do: drop versions no share there keeps any more, and copy those it
// should have. A Core hears of a change at once on the link it holds (`link.ts`), of what it
// missed when it links again, and of everything in the answer to a full storage report.

/** Pull orders at once, so a Core is never asked to copy everything together. */
const MAX_PULLS = 20

/** Cores one call tells to drop versions. The rest learn when they next link or report. */
const MAX_TOLD = 10

/** A version a Core said it holds. */
type Holding = { core_id: string; version_hash: string; bytes: number; confirmed: string }

/** The versions of the shares `which` picks from `shared_instances i`, and each of its Cores holding one. */
export const holdingsOf = (sql: D1Client, which: Statement.Fragment) =>
	sql<{
		core_id: string
		hash: string
	}>`SELECT DISTINCT h.core_id, h.version_hash AS hash FROM shared_instances i JOIN shared_instance_versions v ON v.instance_id = i.id JOIN core_holdings h ON h.core_id IN (i.home, i.replica) AND h.version_hash = v.version_hash WHERE ${which}`

/**
 * Those of `holdings` that no share homed or replicated on their Core keeps any more, for it to
 * drop. They stop counting as held at once: a push of the same files uploads them again.
 */
export const dropUnneeded = Effect.fn('cores.orders.dropUnneeded')(function* (
	holdings: readonly { core_id: string; hash: string }[],
) {
	if (!holdings.length) return []
	const fresh = iso((yield* Clock.currentTimeMillis) - UNCONFIRMED_TTL_MS)
	return yield* all<Holding>`DELETE FROM core_holdings AS h WHERE (h.core_id, h.version_hash) IN (SELECT value ->> 'core_id', value ->> 'hash' FROM json_each(${rowsJson(holdings)}))
			AND NOT EXISTS (SELECT 1 FROM shared_instance_versions v JOIN shared_instances i ON i.id = v.instance_id
				WHERE v.version_hash = h.version_hash AND (i.home = h.core_id OR i.replica = h.core_id) AND (v.ready = 1 OR v.created > ${fresh})) RETURNING core_id, version_hash, bytes, confirmed`
})

/** Sends a Core its orders on its link. False when it has none open. */
const order = Effect.fn('cores.orders.order')(
	function* (coreId: string, orders: StorageAnswer) {
		const env = yield* Bindings
		return yield* Effect.promise(() => env.CORE_LINK.getByName(coreId).order(orders))
	},
	Effect.catchCause((cause) =>
		Effect.as(Effect.logWarning('Could not tell a Core what to store', Cause.squash(cause)), false),
	),
)

/** Lists `holdings` as held again: their Cores did not hear that they are to drop them. */
const relist = Effect.fn('cores.orders.relist')(function* (holdings: readonly Holding[]) {
	if (!holdings.length) return
	yield* run`INSERT OR IGNORE INTO core_holdings (core_id,version_hash,bytes,confirmed) SELECT value ->> 'core_id', value ->> 'version_hash', value ->> 'bytes', value ->> 'confirmed' FROM json_each(${rowsJson(holdings)}) WHERE value ->> 'core_id' IN (SELECT id FROM cores)`
})

/**
 * Tells the Cores in `holdings` to drop what no share there keeps any more. What a Core that is
 * off holds stays listed, for `dropList` to find when it is back.
 */
export const orderDrops = Effect.fn('cores.orders.orderDrops')(function* (
	holdings: readonly { core_id: string; hash: string }[],
) {
	const told = new Set(Arr.dedupe(holdings.map((row) => row.core_id)).slice(0, MAX_TOLD))
	const dropped = yield* dropUnneeded(holdings.filter((row) => told.has(row.core_id)))
	const missed = yield* Effect.filter(
		Object.values(Arr.groupBy(dropped, (row) => row.core_id)),
		(rows) =>
			Effect.map(
				order(rows[0].core_id, { drop: rows.map((row) => row.version_hash), pull: [] }),
				(sent) => !sent,
			),
		{ concurrency: 'unbounded' },
	)
	yield* relist(missed.flat())
})

/** Tells `replica` to copy the version `hash` from `home`, which has just confirmed it. */
export const orderCopy = Effect.fn('cores.orders.orderCopy')(function* (
	replica: string,
	home: string,
	hash: string,
) {
	const [source] = yield* holders([home])
	if (!source) return
	const ticket = yield* pullTicket(replica, hash, source)
	yield* order(replica, { drop: [], pull: [{ root: hash, ticket }] })
})

/** Tells a Core that just linked what changed while it had no link. */
export const orderMissed = Effect.fn('cores.orders.orderMissed')(
	function* (coreId: string) {
		// What is to drop stops being listed as it is read, so that comes last.
		const pull = yield* pullList(coreId)
		const dropped = yield* dropList(coreId)
		if (!dropped.length && !pull.length) return
		const drop = dropped.map((row) => row.version_hash)
		if (!(yield* order(coreId, { drop, pull }))) yield* relist(dropped)
	},
	// The link is worth having without them.
	Effect.catchCause((cause) =>
		Effect.logError('Could not find what a Core missed', Cause.squash(cause)),
	),
)

/**
 * Roots this Core holds that no share on it needs: not a kept version (ready, or still being
 * uploaded) of a share homed or replicated here, and not the newest version this Core itself
 * confirmed for such a share, so a replica keeps an old version until it holds a newer one. They
 * stop counting as held at once, as in `dropUnneeded`.
 */
export const dropList = Effect.fn('cores.orders.dropList')(function* (coreId: string) {
	const fresh = iso((yield* Clock.currentTimeMillis) - UNCONFIRMED_TTL_MS)
	return yield* all<Holding>`DELETE FROM core_holdings AS h WHERE h.core_id = ${coreId}
			AND h.version_hash NOT IN (
				SELECT v.version_hash FROM shared_instance_versions v JOIN shared_instances i ON i.id = v.instance_id
				WHERE (i.home = ${coreId} OR i.replica = ${coreId}) AND (v.ready = 1 OR v.created > ${fresh}))
			AND h.version_hash NOT IN (
				SELECT v.version_hash FROM shared_instance_versions v JOIN shared_instances i ON i.id = v.instance_id
				WHERE (i.home = ${coreId} OR i.replica = ${coreId})
				AND v.version = (SELECT MAX(v2.version) FROM shared_instance_versions v2 JOIN core_holdings h2 ON h2.core_id = ${coreId} AND h2.version_hash = v2.version_hash WHERE v2.instance_id = i.id)) RETURNING core_id, version_hash, bytes, confirmed`
})

/**
 * Versions this Core should hold but does not, each with a pull ticket for the other holder that
 * has it: every kept ready version of every share homed or replicated here, newest first.
 */
export const pullList = Effect.fn('cores.orders.pullList')(function* (coreId: string) {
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
