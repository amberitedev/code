import type { ModrinthProjectV3, ServerStatus } from '@amberite/contracts/engine'
import { Schema } from 'effect'

import type { GameInstance } from '../../helpers/types.ts'

/**
 * What the instance page layout shares with its tabs, the old `provideInstancePage` value: the
 * layout gives it as `shares.value`, and a tab reads it with `reads: { page: InstancePage }`.
 */
export interface InstancePageContext {
	readonly instanceId: string
	readonly instance: GameInstance
	readonly linkedProject: ModrinthProjectV3 | undefined
	readonly isServerInstance: boolean
	readonly serverAddress: string | null | undefined
	readonly serverStatus: ServerStatus | undefined
	readonly serverStatusLoading: boolean
	readonly sharedInstanceUpdateAvailable: boolean
	readonly offline: boolean
	readonly playing: boolean
	readonly loading: boolean
	readonly stopping: boolean
}

/**
 * The messages a tab sends the layout with `$.send(InstancePage, ...)`, for the old context's
 * functions. The layout adds these fields to its message enum and lists the names in
 * `shares.receives`. Where a tab awaited one (`await refreshInstance()`), it reads the shared
 * value that changes after.
 */
export const instancePageReceives = {
	RequestedRefreshInstance: {},
	RequestedRefreshPlayState: {},
	RequestedRefreshServerStatus: {},
	RequestedPlay: { source: Schema.String },
	RequestedStop: { source: Schema.String },
	RequestedPlayServer: {},
	RequestedOpenSettings: { tab: Schema.optional(Schema.Number) },
	RequestedBrowseContent: { projectType: Schema.optional(Schema.String) },
	RequestedBrowseServers: {},
	RequestedReviewSharedInstanceUpdate: {},
}
