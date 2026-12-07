import { localSharing } from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'
import { wire } from '@amberite/client-runtime/wire'
import { Effect, Schema } from 'effect'
import { Command } from 'effect/ui'

import {
	CachedSharedLibrary,
	getUninstalledSharedInstanceId,
	SHARED_INSTANCE_ID_PREFIX,
	toCachedSummary,
} from './queries.ts'
import type { UninstalledSharedInstance } from './types.ts'

/**
 * Keeps the settled library's shared instances as the cached list, here and on disk, so the next
 * start shows them at once. The caller runs it each time the settled list changes (compare
 * `JSON.stringify(list.map(toCachedSummary))`). A failed save only warns.
 */
export class SyncSharedInstanceLibrary extends Command.Service<SyncSharedInstanceLibrary>()(
	'shared-instances/library/SyncSharedInstanceLibrary',
	{
		args: {
			userId: Schema.String,
			sharedInstances: wire<ReadonlyArray<UninstalledSharedInstance>>(),
		},
		success: wire<ReadonlyArray<UninstalledSharedInstance>>(),
		writes: (sharedInstances, { userId }) => [CachedSharedLibrary.set({ userId }, sharedInstances)],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ sharedInstances }) =>
					local
						.call(localSharing.setCachedSharedLibrary, {
							body: sharedInstances.map(toCachedSummary),
						})
						.pipe(
							Effect.catch((error) =>
								Effect.sync(() => console.warn('Failed to cache shared instance library:', error)),
							),
							Effect.as(sharedInstances),
						),
		),
	)
}

/**
 * Hidden shared instances the account no longer has uninstalled: they were installed or left, so
 * the caller shows each again (`SetInstanceHidden` with `hidden: false`). Run once the library is
 * settled and the hidden ids loaded.
 */
export const staleHiddenSharedIds = (
	hiddenIds: ReadonlyArray<string>,
	uninstalledIds: ReadonlyArray<string>,
) => {
	const uninstalled = new Set(uninstalledIds.map(getUninstalledSharedInstanceId))
	return hiddenIds.filter(
		(instanceId) =>
			instanceId.startsWith(SHARED_INSTANCE_ID_PREFIX) && !uninstalled.has(instanceId),
	)
}
