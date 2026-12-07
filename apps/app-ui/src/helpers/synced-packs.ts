import { type SyncedPackType, syncedPacks } from '@amberite/contracts/app'
import type { ContentItem as EngineContentItem } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'
import { retryQuery, wire } from '@amberite/client-runtime/wire'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Schema } from 'effect'
import { Query } from 'effect/ui'

import { isSyncedOptionAvailable } from './instance.ts'
import type { DesyncServerMode } from './worlds.ts'

export type { SyncedPackType }
export type SyncedPackAction = 'enable' | 'disable'

export function isSyncedPackTypeAvailable(projectType: string): boolean {
	return (
		['resourcepack', 'datapack'].includes(projectType) &&
		isSyncedOptionAvailable(projectType === 'resourcepack' ? 'resource_packs' : 'data_packs')
	)
}

/** Every synced pack list: `syncedPackKeys.all`. */
export const SyncedPacksTag = Query.Tag('synced-packs')

/**
 * `syncedPackQueryOptions(type)`. Args are `undefined` (disabled) where the type is not
 * `isSyncedPackTypeAvailable`, as `enabled` was.
 */
export class ListSyncedPacks extends Query.Service<ListSyncedPacks>()(
	'synced-packs/ListSyncedPacks',
	{
		args: { type: Schema.Literals(['resourcepack', 'datapack']) },
		success: wire<ReadonlyArray<EngineContentItem>>(),
		error: ApiCallError,
		staleTime: 0,
		tags: [SyncedPacksTag],
	},
) {
	static readonly layer = this.toLayer(({ type }) => retryQuery()(list_synced_packs(type)))
}

/**
 * The synced packs of a type, as the engine's content items.
 * PORT: packages/ui/src/layouts/shared/content-tab/utils/content-item.ts `toContentItem`, which
 * the old list mapped each item through with `localContentMapping`.
 */
const list_synced_packs = (projectType: SyncedPackType) =>
	Local.use((local) =>
		local.call(syncedPacks.listSyncedPacks, { query: { project_type: projectType } }),
	).pipe(
		// The App's synced pack routes declare their items as JSON values: they are the engine's.
		Effect.map((items) => items as ReadonlyArray<EngineContentItem>),
	)

export const sync_pack = (instanceId: string, projectPath: string) =>
	Local.use((local) =>
		local.call(syncedPacks.syncPack, {
			params: { id: instanceId },
			body: { project_path: projectPath },
		}),
	)

export const desync_pack = (instanceId: string, packId: string, mode: DesyncServerMode) =>
	Local.use((local) =>
		local.call(syncedPacks.desyncPack, {
			params: { id: instanceId, pack_id: packId },
			query: { mode },
		}),
	)

export const set_synced_pack_enabled = (packId: string, enabled: boolean) =>
	Local.use((local) =>
		local.call(syncedPacks.setSyncedPackEnabled, { params: { id: packId }, body: { enabled } }),
	)

export const remove_synced_pack = (packId: string) =>
	Local.use((local) => local.call(syncedPacks.removeSyncedPack, { params: { id: packId } }))
