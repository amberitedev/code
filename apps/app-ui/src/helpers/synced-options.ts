import type {
	GameOptionsSourceCandidate,
	GlobalSyncedOptions,
	SyncedServer,
} from '@amberite/contracts/app'
import { retryQuery, wire } from '@amberite/client-runtime/wire'
import { ApiCallError } from '@amberite/shared/errors'
import { Schema } from 'effect'
import { Query } from 'effect/ui'

import { list_game_options_sync_sources } from './game-options.ts'
import {
	get_command_history,
	get_global_synced_options,
	get_initialized_synced_options,
	list_synced_servers,
} from './instance.ts'
import type { GameInstance } from './types.ts'

// The old `syncedOptionsKeys` are these services; `X.invalidate()` replaces `invalidateQueries`.

/** `globalSyncedOptionsQueryOptions()`. */
export class GetGlobalSyncedOptions extends Query.Service<GetGlobalSyncedOptions>()(
	'synced-options/GetGlobalSyncedOptions',
	{ success: wire<GlobalSyncedOptions>(), error: ApiCallError, staleTime: 0 },
) {
	static readonly layer = this.toLayer(() => retryQuery()(get_global_synced_options()))
}

/** `initializedSyncedOptionsQueryOptions()`. */
export class GetInitializedSyncedOptions extends Query.Service<GetInitializedSyncedOptions>()(
	'synced-options/GetInitializedSyncedOptions',
	{ success: wire<GlobalSyncedOptions>(), error: ApiCallError, staleTime: 0 },
) {
	static readonly layer = this.toLayer(() => retryQuery()(get_initialized_synced_options()))
}

/** `gameOptionsSyncSourcesQueryOptions()`. */
export class ListGameOptionsSyncSources extends Query.Service<ListGameOptionsSyncSources>()(
	'synced-options/ListGameOptionsSyncSources',
	{
		success: wire<ReadonlyArray<GameOptionsSourceCandidate>>(),
		error: ApiCallError,
		staleTime: 0,
	},
) {
	static readonly layer = this.toLayer(() => retryQuery()(list_game_options_sync_sources()))
}

/** `syncedServersQueryOptions()`. */
export class ListSyncedServers extends Query.Service<ListSyncedServers>()(
	'synced-options/ListSyncedServers',
	{ success: wire<ReadonlyArray<SyncedServer>>(), error: ApiCallError, staleTime: 0 },
) {
	static readonly layer = this.toLayer(() => retryQuery()(list_synced_servers()))
}

/** `commandHistoryQueryOptions()`. */
export class GetCommandHistory extends Query.Service<GetCommandHistory>()(
	'synced-options/GetCommandHistory',
	{ success: Schema.String, error: ApiCallError, staleTime: 0 },
) {
	static readonly layer = this.toLayer(() => retryQuery()(get_command_history()))
}

export function canSourceMultiplayerServers(instance: GameInstance): boolean {
	return !['server_project', 'server_project_modpack', 'modrinth_hosting'].includes(
		instance.link?.type ?? '',
	)
}
