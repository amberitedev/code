import type { PatchPropertiesFields } from '@amberite/contracts/core'
import type { ApiCallError } from '@amberite/shared/errors'
import { Context, type Effect } from 'effect'

export interface ServerInstanceOption {
	readonly id: string
	readonly name: string
	readonly iconUrl?: string
}

export interface PushInstanceToServerArgs {
	readonly serverId: string
	readonly instanceId: string
	readonly properties?: PatchPropertiesFields
	readonly restart?: boolean
}

/**
 * Lets hosting screens create and update a server from one of the user's instances
 * (`provideInstanceServerSource` / `injectInstanceServerSource`).
 */
export interface InstanceServerSourceProvider {
	readonly listInstances: Effect.Effect<ReadonlyArray<ServerInstanceOption>, ApiCallError>
	readonly pushInstance: (args: PushInstanceToServerArgs) => Effect.Effect<void, ApiCallError>
}

export class InstanceServerSource extends Context.Service<
	InstanceServerSource,
	InstanceServerSourceProvider
>()('ui/InstanceServerSource') {}
