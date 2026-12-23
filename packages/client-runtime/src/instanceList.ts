import type { ListedCore } from '@amberite/contracts/backend'
import type { Server } from '@amberite/contracts/core'
import type { Instance } from '@amberite/contracts/engine'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'

import type { Reach } from './core.ts'
import type { AccessibleShare } from './queries/sharing.ts'

/** A server and the Core that runs it. Not `online`, it shows as last seen. */
export type ServerOnCore = {
	readonly coreId: string
	readonly coreName: string
	readonly online: boolean
	readonly server: Server
}

/** One entry of the instance list. Its `id` is the instance's, the server's or the share's. */
export type ListedInstance =
	| { readonly _tag: 'Local'; readonly id: string; readonly instance: Instance }
	| ({ readonly _tag: 'Server'; readonly id: string } & ServerOnCore)
	/** A share the account can install that this machine does not have: an "Install" card. */
	| { readonly _tag: 'Share'; readonly id: string; readonly share: AccessibleShare }

/** What a query watched at each Core holds. */
type PerCore<A> = ReadonlyArray<{
	readonly args: { readonly coreId: string }
	readonly result: AsyncResult.AsyncResult<A, unknown>
}>

/** How `CoreReachable` last said the Core `coreId` is reached; online until it knows. */
export const reachOf = (watched: PerCore<Reach>, coreId: string): Reach => {
	const result = watched.find((each) => each.args.coreId === coreId)?.result
	return result !== undefined && AsyncResult.isSuccess(result) ? result.value : 'online'
}

/**
 * The servers of every Core in `cores`, from `CoreServers` watched at each. A Core that is off keeps
 * its servers as last seen. With `CoreReachable` watched too, one no longer on the account has none.
 */
export const serversOnCores = (
	cores: ReadonlyArray<Pick<ListedCore, 'id' | 'name'>>,
	servers: PerCore<ReadonlyArray<Server>>,
	reachable: PerCore<Reach> = [],
): ReadonlyArray<ServerOnCore> =>
	cores
		.filter((core) => reachOf(reachable, core.id) !== 'notOnAccount')
		.flatMap((core) => {
			const watched = servers.find((each) => each.args.coreId === core.id)
			const held = watched ? AsyncResult.value(watched.result) : Option.none()
			return Option.getOrElse(held, () => []).map((server) => ({
				coreId: core.id,
				coreName: core.name,
				online:
					watched !== undefined &&
					!AsyncResult.isFailure(watched.result) &&
					reachOf(reachable, core.id) === 'online',
				server,
			}))
		})

/**
 * Every instance the account has, wherever it lives: this machine's, each Core's servers, then the
 * shares it can install and has not installed here. Only a screen sees all three, so each client
 * puts its list together with this; one without an engine, such as the website, has no `local`.
 */
export const instanceList = ({
	local,
	servers,
	shares,
}: {
	readonly local: ReadonlyArray<Instance>
	readonly servers: ReadonlyArray<ServerOnCore>
	readonly shares: ReadonlyArray<AccessibleShare>
}): ReadonlyArray<ListedInstance> => {
	const installed = new Set(local.flatMap((instance) => instance.sharedInstance?.id ?? []))
	return [
		...local.map((instance) => ({ _tag: 'Local' as const, id: instance.id, instance })),
		...servers.map((each) => ({ _tag: 'Server' as const, id: each.server.serverId, ...each })),
		...shares
			.filter((share) => !installed.has(share.id))
			.map((share) => ({ _tag: 'Share' as const, id: share.id, share })),
	]
}
