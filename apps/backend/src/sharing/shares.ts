import { D1Client } from '@effect/sql-d1/D1Client'
import {
	CurrentAccount,
	InvalidInput,
	NotFound,
	type ShareIcon,
	type ShareList,
} from '@amberite/contracts/backend'
import { ALLOWANCE_BYTES } from '@amberite/contracts/limits'
import * as Arr from 'effect/Array'
import { SecureRandom } from 'effect/crypto'
import * as Effect from 'effect/Effect'
import type { Statement } from 'effect/sql'

import { IMAGE_HEADERS, imageType } from '../common/images'
import { iconConfigJson } from '../common/json'
import { onlineReaders, type OnlineRow, onlineMembers, tellMembers } from '../common/notifications'
import { writeR2 } from '../common/r2'
import { Bindings, Origin, run } from '../common/services'
import { playersChanged } from '../cores/link'
import { holdingsOf, orderDrops } from '../cores/orders'
import type { Handlers } from '../served'
import { type InstanceRow, owned, sharer } from './access'
import { shareReads, sharesFrom, versionKey } from './pool'
import { readShare, type SummaryRow, summary, summaryRow } from './read'
import { coresFollowing } from './servers'

// A share itself: naming and deleting it, its icon, and what it stores. Its first push makes it.

/**
 * What is stored of the shares `which` picks from `shared_instances i`, in R2 and on Cores, who
 * reads them, and the Cores that follow them: read before they go, for `dropStored` and for telling
 * those readers and Cores. `remove` runs with the reads, so nobody joins in between unseen.
 */
export const leavingShares = Effect.fn('sharing.shares.leavingShares')(function* (
	which: Statement.Fragment,
	...remove: readonly Statement.Statement<unknown>[]
) {
	const sql = yield* D1Client
	const [rows, holdings, readers, cores] = yield* Effect.orDie(
		sql.batch([
			sql<{
				id: string
				icon: string | null
				version: number | null
			}>`SELECT i.id, i.icon, v.version FROM shared_instances i LEFT JOIN shared_instance_versions v ON v.instance_id = i.id WHERE ${which}`,
			holdingsOf(sql, which),
			onlineReaders(sql, which),
			coresFollowing(sql, sql`SELECT i.id FROM shared_instances i WHERE ${which}`),
			...remove,
		]),
	)
	const keys = rows.flatMap(({ id, icon, version }) => [
		...(version === null ? [] : [versionKey(id, version)]),
		...(icon === null ? [] : [iconKey(id, uploadOf(icon))]),
	])
	return { keys: Arr.dedupe(keys), holdings, readers, cores }
})
type Leaving = Effect.Success<ReturnType<typeof leavingShares>>

/** The most keys R2 deletes in one request. */
const MAX_KEYS = 1000

const deleteKeys = Effect.fn('sharing.shares.deleteKeys')(function* (keys: readonly string[]) {
	const env = yield* Bindings
	yield* Effect.forEach(
		Arr.chunksOf(keys, MAX_KEYS),
		(chunk) => Effect.promise(() => env.FILES.delete(chunk)),
		{ discard: true },
	)
})

/** Drops what the shares that `leavingShares` read before they went left in R2 and on Cores. */
export const dropStored = Effect.fn('sharing.shares.dropStored')(function* ({
	keys,
	holdings,
}: Pick<Leaving, 'keys' | 'holdings'>) {
	yield* deleteKeys(keys)
	yield* orderDrops(holdings)
})

export const deleteShare = Effect.fn('sharing.shares.deleteShare')(function* (id: string) {
	const sql = yield* D1Client
	const leaving = yield* leavingShares(
		sql`i.id = ${id}`,
		sql`DELETE FROM shared_instances WHERE id = ${id}`,
	)
	yield* playersChanged(leaving.cores.map(({ core_id }) => core_id))
	yield* tellMembers(leaving.readers, { id, list: 'users', summary: null })
	yield* dropStored(leaving)
})

/**
 * Tells `people` how their list shows the share `id` now, `row` of `summaryRow`: not at all while
 * there is nothing to install. A Core's own share is never in its owner's list, so they are told
 * without.
 */
export const tellListed = Effect.fn('sharing.shares.tellListed')(function* (
	id: string,
	list: ShareList,
	people: readonly OnlineRow[],
	row: SummaryRow | undefined,
) {
	const listed = (person: OnlineRow) => !row?.core_id || person.user_id !== row.owner_id
	yield* tellMembers(people.filter(listed), { id, list, summary: row ? summary(row) : null })
	yield* tellMembers(
		people.filter((person) => !listed(person)),
		{ id, list },
	)
})

/** Where an uploaded icon is kept in R2. */
const iconKey = (share: string, upload: string) => `icons/${share}/${upload}`

/** The upload an icon's URL names. */
const uploadOf = (icon: string) => icon.slice(icon.lastIndexOf('/') + 1)

/** The type of an icon's image, refused for anything a browser would not show as one. */
export const iconType = (image: Uint8Array) =>
	Effect.fromNullishOr(imageType(image)).pipe(
		Effect.mapError(
			() => new InvalidInput({ message: 'Icons must be PNG, JPEG, GIF or WebP images' }),
		),
	)

/** Keeps `image` as an icon of the share, and answers the URL this backend serves it at. */
const uploadIcon = Effect.fn('sharing.shares.uploadIcon')(function* (
	share: string,
	image: Uint8Array,
) {
	const env = yield* Bindings
	const contentType = yield* iconType(image)
	const upload = SecureRandom.uuidV4Unsafe()
	yield* writeR2(() =>
		env.FILES.put(iconKey(share, upload), image, { httpMetadata: { contentType } }),
	)
	return `${yield* Origin}/v1/icons/${share}/${upload}`
})

/** Renames the share and changes its icon, as far as `update` says and they differ. */
export const updateShare = Effect.fn('sharing.shares.updateShare')(function* (
	item: InstanceRow,
	update: { readonly name?: string; readonly icon?: ShareIcon },
) {
	const name = update.name ?? item.name
	const icon = update.icon?._tag === 'Image' ? yield* uploadIcon(item.id, update.icon.image) : null
	const config = update.icon?._tag === 'Generated' ? iconConfigJson(update.icon.config) : null
	const next = update.icon ? { icon, config } : { icon: item.icon, config: item.icon_config }
	if (name === item.name && next.icon === item.icon && next.config === item.icon_config) return
	yield* run`UPDATE shared_instances SET name = ${name}, icon = ${next.icon}, icon_config = ${next.config} WHERE id = ${item.id}`
	if (item.icon !== null && next.icon !== item.icon)
		yield* deleteKeys([iconKey(item.id, uploadOf(item.icon))])
})

/** Anyone may fetch an icon, signed in or not: invite previews show it before anyone signs in. */
export const getIcon = Effect.fn('sharing.shares.getIcon')(function* ({
	id,
	upload,
}: {
	id: string
	upload: string
}) {
	const env = yield* Bindings
	const object = yield* Effect.promise(() => env.FILES.get(iconKey(id, upload)))
	if (!object) return yield* NotFound.of('icon')
	return new Response(object.body, {
		headers: {
			'Content-Type': object.httpMetadata?.contentType ?? 'image/png',
			...IMAGE_HEADERS,
		},
	})
})

export const shareHandlers = {
	GetShare: Effect.fn('sharing.shares.GetShare')(function* ({ id, have }) {
		const user = yield* sharer
		return yield* readShare(id, user.id, have)
	}),
	UpdateShare: Effect.fn('sharing.shares.UpdateShare')(function* ({ id, ...update }) {
		const user = yield* sharer
		yield* updateShare(yield* owned(id, user.id), update)
		const sql = yield* D1Client
		const [people, [row]] = yield* Effect.orDie(
			sql.batch([onlineMembers(sql, id, null), summaryRow(sql, id)]),
		)
		yield* tellListed(id, 'users', people, row)
	}),
	DeleteSharedInstance: Effect.fn('sharing.shares.DeleteSharedInstance')(function* ({ id }) {
		// An owner may always delete their share, barred from sharing or not.
		const user = yield* CurrentAccount
		yield* owned(id, user.id)
		yield* deleteShare(id)
	}),
	GetShareStorage: Effect.fn('sharing.shares.GetShareStorage')(function* () {
		const user = yield* CurrentAccount
		const sql = yield* D1Client
		const shares = sharesFrom(...(yield* Effect.orDie(sql.batch(shareReads(sql, user.id)))))
		return {
			used: shares.reduce((sum, share) => sum + share.used, 0),
			allowance: ALLOWANCE_BYTES,
			shares,
		}
	}),
} satisfies Handlers
