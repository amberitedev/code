/** The content store: the files instances link to, kept once. */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { Forbidden, Num, SessionEnded } from './shared'

export const StoreUsage = Schema.Struct({
	/** What the store takes on disk, each file once, game files and Java included. */
	uniqueBytes: Num.u64,
	/** Files more than one instance links to. */
	sharedBytes: Num.u64,
	/** Files no instance uses, which cleanup deletes. */
	unusedCacheBytes: Num.u64,
	/** What linking saves over a copy in every instance. */
	estimatedSavedBytes: Num.u64,
	/** Files copied into an instance because they could not be linked. */
	privateCopyBytes: Num.u64,
	objectCount: Num.u64,
	damagedObjects: Num.u64,
	/** How much unused files may take before cleanup deletes the oldest. */
	cacheLimitBytes: Num.u64,
})
export type StoreUsage = typeof StoreUsage.Type

export const StoreRpcs = RpcGroup.make(
	Rpc.make('GetStoreUsage', {
		success: StoreUsage,
		error: Schema.Union([SessionEnded, Forbidden]),
	}),
	/** Deletes cached files no instance uses, and answers the bytes freed. */
	Rpc.make('CleanStore', { success: Num.u64, error: Schema.Union([SessionEnded, Forbidden]) }),
	/** The bytes unused cached files may take before cleanup deletes them. */
	Rpc.make('SetStoreCacheLimit', {
		payload: { bytes: Num.u64 },
		error: Schema.Union([SessionEnded, Forbidden]),
	}),
)
